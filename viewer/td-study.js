import { category, drawCount, handCount as H, high, madeBand, names, parseHand, rankText, vector } from "./td-cards.js";
import { normalize, TripleDrawModel } from "./td-model.js";
import { forecasts, options, StreetSolver } from "./td-solver.js";

export const examples=[
  {path:"",label:"配札直後",hand:"Ks7h5d3c2s"},
  {path:"rc2",label:"第1ドロー・BBが2枚",hand:"Ks7h5d3c2s"},
  {path:"rc21xbc1",label:"第2ドロー・BBが1枚",hand:"9s7h5d3c2s"},
  {path:"rc21xbc11xx",label:"第3ドロー・両者チェック",hand:"9s7h5d3c2s"},
  {path:"rc21xbc11xx11",label:"最終ベット・両者1枚交換",hand:"8s7h5d3c2s"}
];

function after(range,group,mix) {
  const next=vector(H);
  for (let h=0;h<H;h++) next[h]=range[h]*mix[group[h]];
  return normalize(next);
}

function equity(deck,range,opponent) {
  const win=vector(deck.scores.length), tie=vector(win.length);
  for (let h=0;h<H;h++) tie[deck.order[h]]+=opponent[h];
  let lower=0;
  for (let i=tie.length-1;i>=0;i--) { win[i]=lower; lower+=tie[i]; }
  let wins=0,ties=0;
  for (let h=0;h<H;h++) {
    wins+=win[deck.order[h]]*range[h];
    ties+=tie[deck.order[h]]*range[h];
  }
  return {win,tie,wins,ties};
}

function publicAction({code,cost,to,frequency}) { return {code,cost,to,frequency}; }

// Store only the four streets on the currently selected line. Changes to
// the selected cards, table order or filters do not train another strategy.
export class Study {
  constructor(settings,progress) {
    this.settings=options(settings);
    progress?.({phase:"deck"});
    this.model=new TripleDrawModel();
    this.tables=forecasts(this.model,this.settings,(r,p,max)=>progress?.({phase:"tail",r,p,max}));
    this.cache=[];
  }

  street(r,path,ranges,pot,progress) {
    const saved=this.cache[r];
    if (saved && saved.path===path) return saved;
    progress?.({phase:"solve",r,i:0,count:this.settings.iterations});
    const round=this.model.round(r,ranges,this.settings);
    round.tail=this.tables[r-1];
    const {root,status}=new StreetSolver(round,pot,this.settings)
      .solve(this.settings.iterations,(i,count)=>progress?.({phase:"solve",r,i,count}));
    // The transition kernels are needed only during training.
    delete round.chance;
    delete round.tail;
    this.cache[r]={path,round,root,status};
    return this.cache[r];
  }

  locate(path,progress) {
    if (typeof path!=="string" || !/^[xcbrf0-5]{0,30}$/.test(path))
      throw Error("局面の指定を確認してください");
    if (this.position?.path===path) return this.position;
    const {deck}=this.model, history=[];
    let ranges=[deck.uniform,deck.uniform], pot=1.5, probability=1;
    let street=this.street(3,"",ranges.slice(),pot,progress), node=street.root, end=null, prior;
    for (let i=0;i<path.length;i++) {
      const edge=node?.actions.find(a=>a.code===path[i]);
      if (!edge) throw Error("この計算条件では選べないアクションです");
      const {actor,r,draw}=node, {group,policy}=street.round;
      prior=node;
      history.push({path:path.slice(0,i),r,actor,draw,...publicAction(edge)});
      probability*=edge.frequency;
      ranges[actor]=after(ranges[actor],group,edge.mix);
      pot=node.pot+(edge.cost ?? 0);
      if (draw) {
        const keep=policy.keep.subarray(Number(edge.code)*H);
        ranges[actor]=normalize(deck.advance(ranges[actor],keep));
      }
      if (!edge.child && draw) {
        street=this.street(r-1,path.slice(0,i+1),ranges.slice(),pot,progress);
        node=street.root;
      } else {
        node=edge.child;
        if (!node) end=edge.code==="f" ? "fold" : "show";
      }
    }
    this.position={path,ranges,history,pot,probability,street,node,prior,end};
    return this.position;
  }
}

function groupKey(deck,round,h,mode,d) {
  if (mode==="made" || mode==="keep" && !d) return deck.order[h];
  const k=mode==="keep" ? round.policy.keep[d*H+h] : round.policy.best[h];
  return rankText(deck.hand(h),k);
}

function groupRow(key,n) {
  return {key,share:0,weight:0,mix:vector(n),ev:0,top:-1,bestWeight:-1};
}

// The distribution of holds conditions on observing the chosen count.
// The mix within a row uses all eligible hands before that decision.
// Keeping these denominators separate avoids counting one mixed hand twice.
export class RangeView {
  constructor(study,position,{mode,d,seat=0}={}) {
    const {street,node,ranges,end}=position;
    const {round}=street, {deck}=study.model;
    this.model=study.model;
    this.position=position;
    this.deck=deck;
    this.actor=node?.actor ?? (seat===1?1:0);
    this.range=ranges[this.actor];
    this.mode=mode==="made" || !round.r || end ? "made" : node.draw ? "keep" : "shape";
    this.autoDraw=d==null;
    this.d=Number.isInteger(d) && d>=0 && d<=5 ? d : 1;
    this.actions=node?.actions ?? [];
    if (end==="show" || !round.r && !end) this.equity=equity(deck,this.range,ranges[1-this.actor]);
  }

  key(h) {
    return groupKey(this.deck,this.position.street.round,h,this.mode,this.d);
  }
  weight(h) {
    const g=this.position.street.round.group[h];
    return this.range[h]*(this.mode==="keep" ? this.actions[this.d].mix[g] : 1);
  }

  rows() {
    const {actions,deck,range,equity,mode,d}=this;
    const {street,node}=this.position, {group}=street.round;
    const groups=new Map(), count=actions.length;
    const denominator=mode==="keep" ? actions[d].frequency : 1;
    const payoff=node?.draw && actions.map((a,i)=>mode!=="keep" || i===d ?
      this.model.drawPayoff(street.round,i,a.continuation) : null);
    for (let h=0;h<H;h++) {
      if (!range[h]) continue;
      const key=this.key(h), g=group[h], w=this.weight(h);
      let row=groups.get(key);
      if (!row) {
        row=groupRow(key,count);
        if (typeof key==="number") {
          const score=deck.score[h];
          row.type=category(score);
          row.high=high(score);
          row.label=rankText(deck.hand(h));
        } else {
          row.label=key;
          row.draw=5-key.length;
        }
        groups.set(key,row);
      }
      row.weight+=range[h];
      row.share+=w;
      if (w>row.bestWeight) { row.top=h; row.bestWeight=w; }
      for (let i=0;i<count;i++) {
        const p=range[h]*actions[i].mix[g];
        row.mix[i]+=p;
        if (mode!=="keep" || i===d) row.ev+=p*(payoff ? payoff[i](h) : actions[i].ev[g]);
      }
      if (!count && equity) row.ev+=w*(equity.win[g]+.5*equity.tie[g]);
    }
    const list=[];
    for (const row of groups.values()) {
      if (!row.share) continue;
      row.ev/=row.share;
      row.share/=denominator;
      row.mix=Array.from(row.mix,p=>p/row.weight);
      delete row.bestWeight;
      list.push(row);
    }
    list.sort((a,b)=>b.share-a.share);
    return list;
  }

  // One entry per rank pattern and made hand type. Show the most weighted
  // physical representative, not a suit invented from the rank label.
  variants(key) {
    const {deck,range}=this, rows=new Map();
    for (let h=0;h<H;h++) {
      if (!range[h] || this.key(h)!==key) continue;
      const w=this.weight(h);
      if (!w) continue;
      const id=deck.order[h];
      let entry=rows.get(id);
      if (!entry) {
        entry={id,h,weight:0,top:0,label:rankText(deck.hand(h)),type:category(deck.score[h])};
        rows.set(id,entry);
      }
      entry.weight+=w;
      if (w>entry.top) { entry.top=w; entry.h=h; }
    }
    return [...rows.values()].sort((a,b)=>b.weight-a.weight);
  }

  // A snapshot of the opponent now. In position, the BB has already
  // exchanged cards. Do not use the BTN's as yet unchosen draw count.
  blockers(h) {
    const {deck,position,actor}=this;
    const range=position.ranges[1-actor];
    const remaining=position.street.round.r-(position.node?.draw && actor===1 ? 1 : 0);
    const best=this.model.policy[remaining].best;
    const available=deck.unblocked(deck.hand(h));
    const before=vector(5), after=vector(5), shape=vector(5), shapeAfter=vector(5);
    let mass=0, equity=0;
    for (let j=0;j<H;j++) {
      const p=range[j], w=p*available[j], score=deck.score[j];
      const band=madeBand(category(score),high(score));
      before[band]+=p;
      after[band]+=w;
      mass+=w;
      if (best) {
        const d=Math.min(4,drawCount[best[j]]);
        shape[d]+=p;
        shapeAfter[d]+=w;
      }
      if (this.equity) equity+=w*(score>deck.score[h] ? 1 : score===deck.score[h] ? .5 : 0);
    }
    if (!mass) return {mass};
    const data={mass,remaining,before,after:normalize(after)};
    if (best) Object.assign(data,{shape,shapeAfter:normalize(shapeAfter)});
    if (this.equity) data.equity=equity/mass;
    return data;
  }

  detail(input) {
    const {deck,actions,range,position,equity}=this;
    const {round}=position.street;
    if (typeof input!=="string" && (!Number.isInteger(input) || input<0 || input>=H))
      throw Error("手札を確認してください");
    const {h,hand}=typeof input==="string" ? deck.identify(parseHand(input)) :
      {h:input,hand:Array.from(deck.hand(input))};
    const g=round.group[h], order=deck.order[h];
    const mix=actions.map(e=>e.mix[g]), ev=actions.map(e=>e.ev[g]);
    const selected={h,order,key:this.key(h),cards:hand.map(c=>names[c]),score:deck.score[h],
      share:range[h],weight:this.weight(h),mix,ev,ratio:range[h]/deck.uniform[h],
      blockers:this.blockers(h)};
    if (equity) Object.assign(selected,{win:equity.win[order],tie:equity.tie[order]});
    if (position.node?.draw) {
      selected.holds=this.model.holds(round,h,actions.map(a=>a.continuation));
      if (this.actor===1) {
        // The BTN knows the BB's count but cannot see the cards drawn.
        // Compare the same five, without filtering by a later BTN action.
        selected.vs=position.prior.actions.map(edge=>{
          const replies=edge.child.actions;
          const holds=this.model.holds(round,h,replies.map(a=>a.continuation));
          return {frequency:edge.frequency,mix:replies.map(a=>a.mix[g]),
            range:replies.map(a=>a.frequency),ev:holds.map(x=>x.ev)};
        });
      }
    } else if (round.r) {
      selected.keep=round.policy.best[h];
      selected.low=this.model.low.map(({flags,sums})=>deck.expectation(h,sums,flags[h])[selected.keep]);
    }
    return selected;
  }

  report(input) {
    const {path,pot,node,history,probability,end,street}=this.position;
    if (this.mode==="keep" && this.autoDraw && input!=null) {
      const h=typeof input==="string" ? this.deck.identify(parseHand(input)).h : input;
      const g=street.round.group[h];
      const mix=this.actions.map(a=>a.mix[g]);
      this.d=mix.indexOf(Math.max(...mix));
    }
    const rows=end==="fold" ? [] : this.rows();
    const result={rows,path,pot,history,probability,end,actor:this.actor,mode:this.mode,d:this.d,
      r:street.round.r,draw:!!node?.draw,actions:this.actions.map(publicAction),status:street.status};
    if (this.equity) Object.assign(result,{wins:this.equity.wins,ties:this.equity.ties});
    if (rows.length) result.detail=this.detail(input ?? rows[0].top);
    return result;
  }
}
