import { vector } from "./td-cards.js";
import { normalize, total } from "./td-model.js";

export const seats=["BB","BTN"];
export const betSize=r=>r>=2 ? 1 : 2;
export const levels={
  quick: {name:"高速",iterations:36,groups:96,resolution:12},
  normal:{name:"標準",iterations:100,groups:160,resolution:20},
  fine:  {name:"詳細",iterations:250,groups:320,resolution:36}
};
export const defaults={level:"normal",cap:4};
export function options({level=defaults.level,cap=defaults.cap}={}) {
  if (!Object.hasOwn(levels,level) || !Number.isInteger(cap) || cap<2 || cap>4)
    throw Error("計算条件を確認してください");
  return {level,cap,...levels[level]};
}

// Full fixed-limit betting round, both public draw counts, then one more
// betting round. We re-solve at the next observed street with its actual
// incoming distributions. Seats are always 0 = BB (OOP), 1 = BTN (IP).
function build(round,pot,cap,drawFirst) {
  const nodes=[], {n,next,r}=round;
  function node(actor,remaining,base,paid,draw,look) {
    const size=look ? next.n : n;
    const current={actor,r:remaining,pot:base+paid[0]+paid[1],
      offset:base*.5+paid[actor],draw,look,size,actions:[]};
    nodes.push(current);
    return current;
  }
  function draws(base,actor) {
    const current=node(actor,r,base,[0,0],true,false);
    for (let d=0;d<=5;d++) {
      const child=actor===0 ? draws(base,1) : bets(r-1,base,[0,0],0,true,true);
      current.actions.push({code:String(d),child});
    }
    return current;
  }
  function bets(remaining,base,paid,actor,first,look) {
    const current=node(actor,remaining,base,paid,false,look);
    const own=paid[actor], other=paid[1-actor], unit=betSize(remaining);
    const facing=other>own, actions=current.actions;
    if (facing) actions.push({code:"f",loss:base*.5+own});
    const nextPaid=paid.slice();
    nextPaid[actor]=other;
    const matched=base+other*2;
    const child=first ? bets(remaining,base,nextPaid,1-actor,false,look) :
      !look && remaining ? draws(matched,0) : null;
    let payoffs=null;
    if (!child && remaining) {
      payoffs=round.tail.get(matched);
      if (!payoffs) throw Error("後続のポット額を確認してください");
    }
    actions.push({code:facing?"c":"x",cost:other-own,child,prize:matched,payoffs});
    if (other<cap*unit) {
      const to=other+unit, raised=paid.slice();
      raised[actor]=to;
      actions.push({code:other ? "r" : "b",to,cost:to-own,
        child:bets(remaining,base,raised,1-actor,false,look)});
    }
    return current;
  }
  if (drawFirst) draws(pot,0);
  else if (r===3) bets(r,0,[1,.5],1,true,false);
  else bets(r,pot,[0,0],0,true,false);
  for (const t of nodes) {
    const {size,actions,draw,actor}=t, length=size*actions.length;
    t.play=vector(length).fill(1/actions.length);
    t.average=vector(length);
    t.regret=vector(length);
    t.value=vector(length);
    t.result=actions.map((_,i)=>t.value.subarray(i*size,(i+1)*size));
    t.scaled=vector(size);
    t.reply=vector(draw && actor===1 ? next.n : size);
    if (draw) {
      t.post=vector(next.n);
      t.back=vector(next.n);
    }
  }
  return nodes;
}

const TRAIN=0, REPORT=1, BEST=2;
function update(t,own,out,weight,discount) {
  const {play,average,regret,value,size}=t;
  for (let h=0;h<size;h++) {
    const w=weight*own[h];
    let sum=0;
    for (let i=h;i<play.length;i+=size) {
      average[i]+=w*play[i];
      const r=regret[i]+value[i]-out[h];
      regret[i]=r*(r>0 ? discount : .5);
      if (r>0) sum+=regret[i];
    }
    if (sum>0) {
      const inv=1/sum;
      for (let i=h;i<play.length;i+=size) play[i]=Math.max(0,regret[i])*inv;
    } else for (let i=h;i<play.length;i+=size) play[i]=size/play.length;
  }
}
function finish(t) {
  const {average,play,size}=t;
  for (let h=0;h<size;h++) {
    let sum=0;
    for (let i=h;i<play.length;i+=size) sum+=average[i];
    for (let i=h;i<play.length;i+=size) average[i]=sum ? average[i]/sum : play[i];
  }
}

// All internal payoffs are zero-sum, centered on half the matched pot.
// Add the actor's sunk chips and half of the starting pot only at report time.
function terminal(out,offset,opp,edge,hero) {
  const n=opp.length;
  if (edge.payoffs) {
    const matrix=edge.payoffs[hero];
    for (let i=0,k=0;i<n;i++) {
      let v=0;
      for (let j=0;j<n;j++) v+=matrix[k++]*opp[j];
      out[offset+i]=v;
    }
  } else {
    let ahead=total(opp)*.5;
    for (let h=0;h<n;h++) {
      out[offset+h]=edge.prize*(ahead-.5*opp[h]);
      ahead-=opp[h];
    }
  }
}

function forward(t,from,to) {
  to.fill(0);
  const m=to.length;
  for (let i=0;i<from.length;i++) {
    const w=from[i];
    if (w) for (let j=0,k=i*m;j<m;j++) to[j]+=w*t[k++];
  }
}
function backward(t,from,to,offset,n) {
  for (let i=0,k=0;i<n;i++) {
    let v=0;
    for (let j=0;j<from.length;j++) v+=from[j]*t[k++];
    to[offset+i]=v;
  }
}

function report(t,own,mass) {
  const {size,average,value,actions,offset}=t, sum=total(own);
  for (let a=0;a<actions.length;a++) {
    const edge=actions[a];
    edge.mix=average.subarray(a*size,(a+1)*size);
    edge.ev=value.subarray(a*size,(a+1)*size);
    let freq=0;
    for (let h=0;h<size;h++) {
      freq+=own[h]*edge.mix[h];
      edge.ev[h]=edge.code==="f" || !mass ? 0 : offset+edge.ev[h]/mass;
    }
    edge.frequency=sum ? freq/sum : 0;
  }
}

// Alternating discounted CFR. Own reach weights only the average strategy.
// Even when a player never takes a particular action, the return of that
// action has to travel back through the same chance kernel.
export class StreetSolver {
  constructor(round,pot,settings,drawFirst=false) {
    this.round=round;
    this.nodes=build(round,pot,settings.cap,drawFirst);
    this.root=this.nodes[0];
    this.out=vector(round.n);
    this.iteration=0;
  }

  visit(t,hero,own,opp,out,mode) {
    const {actor,actions,scaled,size,draw}=t;
    const strategy=mode===TRAIN ? t.play : t.average;
    if (actor===hero) {
      const mass=total(opp), value=t.value;
      out.fill(mode===BEST ? -Infinity : 0);
      for (let a=0;a<actions.length;a++) {
        const edge=actions[a], off=a*size;
        if (edge.child) {
          for (let i=0;i<size;i++) scaled[i]=own[i]*strategy[off+i];
          if (draw) {
            const chance=this.round.chance[actor][a];
            forward(chance,scaled,t.post);
            this.visit(edge.child,hero,t.post,opp,t.back,mode);
            backward(chance,t.back,value,off,size);
            if (mode===REPORT) edge.continuation=t.back.map(v=>mass ? t.offset+v/mass : 0);
          } else this.visit(edge.child,hero,scaled,opp,t.result[a],mode);
        } else if (edge.code==="f") value.fill(-mass*edge.loss,off,off+size);
        else terminal(value,off,opp,edge,hero);
        if (mode===BEST) {
          for (let i=0;i<size;i++) out[i]=Math.max(out[i],value[off+i]);
        } else {
          for (let i=0;i<size;i++) out[i]+=value[off+i]*strategy[off+i];
        }
      }
      if (mode===TRAIN) update(t,own,out,this.weight,this.discount);
      if (mode===REPORT && !t.look) report(t,own,mass);
    } else {
      out.fill(0);
      for (let a=0;a<actions.length;a++) {
        const edge=actions[a], off=a*size;
        for (let i=0;i<size;i++) scaled[i]=opp[i]*strategy[off+i];
        if (edge.child) {
          if (draw) forward(this.round.chance[actor][a],scaled,t.post);
          this.visit(edge.child,hero,own,draw ? t.post : scaled,t.reply,mode);
        } else if (edge.code==="f") t.reply.fill(total(scaled)*edge.loss);
        else terminal(t.reply,0,scaled,edge,hero);
        for (let h=0;h<out.length;h++) out[h]+=t.reply[h];
      }
    }
  }

  run(hero,mode) {
    const {reach}=this.round;
    this.visit(this.root,hero,reach[hero],reach[1-hero],this.out,mode);
    let ev=0;
    for (let i=0;i<this.out.length;i++) ev+=this.out[i]*reach[hero][i];
    return ev;
  }

  train(count,progress) {
    for (let i=1;i<=count;i++) {
      this.iteration=i;
      this.weight=i*i;
      const power=i*Math.sqrt(i);
      this.discount=power/(1+power);
      this.run(0,TRAIN);
      this.run(1,TRAIN);
      if (i%10===0) progress?.(i,count);
    }
    for (const t of this.nodes) finish(t);
  }

  solve(count,progress) {
    this.train(count,progress);
    const best=[this.run(0,BEST),this.run(1,BEST)];
    const ev=[this.run(0,REPORT),this.run(1,REPORT)];
    const gain=best.map((x,i)=>Math.max(0,x-ev[i]));
    // Only the active street is exposed. The next betting round will be
    // solved again with finer groups after the user chooses both draws.
    const prune=t=>{
      const {actor,pot,r,draw,actions}=t;
      return {actor,pot,r,draw,actions:actions.map(({child,prize,payoffs,...edge})=>
        ({...edge,child:child && !child.look ? prune(child) : null,prize}))};
    };
    return {root:prune(this.root),status:{iterations:count,ev,best,gain,gap:total(gain),
      groups:this.round.n,nextGroups:this.round.next?.n}};
  }
}

// Payoff of a solved betting round for one pair of arriving groups.
// The BB and BTN values are negatives, but their strategy and position
// differ. Preserve both axes all the way back through the private draws.
function pairValue(node,bb,btn) {
  const {average,actions,actor,size}=node;
  let v=0;
  for (let a=0;a<actions.length;a++) {
    const edge=actions[a], p=average[a*size+(actor ? btn : bb)];
    if (!p) continue;
    if (edge.child) v+=p*pairValue(edge.child,bb,btn);
    else if (edge.code==="f") v+=p*(actor ? edge.loss : -edge.loss);
    else if (edge.payoffs) v+=p*edge.payoffs[0][bb*size+btn];
    else v+=p*.5*edge.prize*Math.sign(btn-bb);
  }
  return v;
}

function drawValues(game) {
  const {root,round}=game, {n,chance}=round, m=round.next.n;
  const value=vector(n*n), post=vector(m*m), temp=vector(n*m);
  for (let d=0;d<6;d++) {
    const reply=root.actions[d].child;
    for (let e=0;e<6;e++) {
      const bets=reply.actions[e].child;
      for (let x=0;x<m;x++) for (let y=0;y<m;y++)
        post[x*m+y]=pairValue(bets,x,y);
      // T_BB · value · transpose(T_BTN), conditional on observed counts.
      for (let i=0;i<n;i++) for (let y=0;y<m;y++) {
        let v=0;
        for (let x=0;x<m;x++) v+=chance[0][d][i*m+x]*post[x*m+y];
        temp[i*m+y]=v*root.average[d*n+i];
      }
      for (let i=0;i<n;i++) for (let j=0;j<n;j++) {
        let v=0;
        for (let y=0;y<m;y++) v+=temp[i*m+y]*chance[1][e][j*m+y];
        value[i*n+j]+=v*reply.average[e*n+j];
      }
    }
  }
  const opposite=vector(n*n);
  for (let i=0;i<n;i++) for (let j=0;j<n;j++) opposite[j*n+i]=-value[i*n+j];
  return [value,opposite];
}

// Solve the distant rounds once on common, draw-only reference ranges.
// Index by the actual pot after matching the last bet. Every reachable pot
// is even, with one small-bet cap on each of the first two rounds and a
// big-bet cap on the third. No interpolation or forced checks at the horizon.
export function forecasts(model,settings,progress) {
  const tables=[null,new Map(),new Map()];
  for (let r=1;r<=2;r++) {
    const ref=normalize(model.base[r].map((x,h)=>x+.001*model.deck.uniform[h]));
    const round=model.round(r,[ref,ref],settings,true);
    round.tail=tables[r-1];
    const max=(r===1 ? 8 : 4)*settings.cap;
    for (let p=2;p<=max;p+=2) {
      const game=new StreetSolver(round,p,settings,true);
      game.train(Math.ceil(settings.iterations*.4));
      tables[r].set(p,drawValues(game));
      progress?.(r,p,max);
    }
  }
  return tables;
}
