import { decodeRows, label, players, rareReach } from "./board-data.js";
import { cards } from "./river-cards.js";
import { analyze, features, overlap } from "./board-study.js";

export const experiments=[
  {route:"horizon",file:"horizonFile",profiles:"profilesFile",hands:"holdingsFile"},
  {route:"cb",file:"cbFile",profiles:"cbProfilesFile",hands:"cbHoldingsFile"}
];

// Each CB has its own BB response range. Link every action to the CB
// it belongs to, even when several raises share the same label.
export function actions(street) {
  const root=street.nodes[0];
  const btn=root.actions[0].next;
  const result=[];
  function describe(id,i,slot) {
    const node=street.nodes[id], a=node.actions[i];
    const title=label(a,node,true);
    return {id,i,slot,title,name:players[node.actor]+" "+(a.move==="Bet"?"CB":"")+title,to:a.to};
  }
  for (const [i,bet] of street.nodes[btn].actions.entries()) {
    if (bet.move!=="Bet") continue;
    const slot=result.length;
    result.push(describe(btn,i,slot));
    for (const [j] of street.nodes[bet.next].actions.entries()) result.push(describe(bet.next,j,slot));
  }
  return result;
}

const sum=(items,fn)=>items.reduce((s,x)=>s+fn(x),0);
const byHand=rows=>new Map(rows.map(r=>[r.combo.id,r]));
const arms=stage=>[stage.turn,stage.river];
export const improvement=s=>sum(s.gain,x=>x)/s.pot;
export const rates=(stage,{id,i})=>arms(stage).map(s=>s.nodes[id].actions[i].frequency);

// Compare policies at BTN's first decision, whose hand weights do not
// depend on the CB menu. Embed unavailable sizes at frequency zero.
// Total variation is the least probability that must move. Changes in
// check probability measure how much must cross the check/bet boundary.
export function cbChange(left,right) {
  const policies=[left,right].map(s=>s.nodes[s.nodes[0].actions[0].next]);
  const names=policies.map(n=>n.actions.map(a=>label(a,n,true)));
  if (names.some(a=>a[0]!=="Check" || new Set(a).size!==a.length) ||
      left.board.join("")!==right.board.join("") || left.ranges[1]!==right.ranges[1])
    throw Error("CB比較の条件が一致しません。");
  const labels=[...new Set(names.flat())];
  const rows=[left,right].map((street,i)=>{
    const indices=labels.map(l=>names[i].indexOf(l));
    return byHand(decodeRows(street,policies[i]).map(r=>({...r,
      mix:indices.map(j=>r.mix[j]??0),ev:indices.map(j=>r.ev[j]??null)})));
  });
  const hands=[];
  let toCheck=0,toBet=0,resized=0;
  for (const a of rows[0].values()) {
    const b=rows[1].get(a.combo.id);
    if (!b || a.weight!==b.weight) throw Error("CB比較の手札が一致しません。");
    const change=b.mix.map((v,i)=>v-a.mix[i]);
    const add=sum(change.slice(1),v=>Math.max(v,0));
    const cut=sum(change.slice(1),v=>Math.max(-v,0));
    const offset=Math.min(add,cut);
    resized+=a.weight*offset;
    toCheck+=a.weight*Math.max(change[0],0);
    toBet+=a.weight*Math.max(-change[0],0);
    hands.push({combo:a.combo,weight:a.weight,mix:[a.mix,b.mix],ev:[a.ev,b.ev],change,offset});
  }
  if (hands.length!==rows[1].size) throw Error("CB比較の手札数が一致しません。");
  const rate=policies.map((n,i)=>labels.map(l=>n.actions[names[i].indexOf(l)]?.frequency??0));
  return {labels,rate,hands,toCheck,toBet,resized,total:toCheck+toBet+resized};
}

// Change only BTN's first mix. The value of every action, including all
// later play by both players, always comes from the river-betting solve.
export function firstAction({turn,river},changes=cbChange(turn,river)) {
  const games=[turn,river];
  const menus=games.map(g=>g.nodes[g.nodes[0].actions[0].next].actions);
  if (games.some(g=>g.nodes[0].actions[0].move!=="Check" || g.nodes[0].actions[0].frequency!==1) ||
      turn.stack!==river.stack || turn.pot!==river.pot || turn.ranges[0]!==river.ranges[0] ||
      changes.labels.length!==4 || menus.some(m=>m.length!==4 || m.some((a,i)=>
        a.move!==(i?"Bet":"Check") || a.to!==menus[0][i].to || a.pct!==menus[0][i].pct)))
    throw Error("同じ3サイズを使った先読み比較を確認してください。");
  const rows=changes.hands.map(h=>{
    const values=h.ev[1];
    const best=Math.max(...values);
    const [swapped,native]=h.mix.map(m=>sum(m.map((p,i)=>p*values[i]),v=>v));
    // Relative to the best action for this hand, positive terms measure
    // moving *into* inferior actions when we revert to the shorter policy.
    const terms=h.change.map((v,i)=>-v*(best-values[i]));
    const positive=terms.map(v=>Math.max(0,v));
    const rare=weights=>sum(positive.map((v,i)=>weights[i]<rareReach?v:0),v=>v);
    return {...h,native,swapped,gap:native-swapped,best,terms,
      gross:sum(positive,v=>v),rareHand:rare(h.mix[1]),rareAction:rare(changes.rate[1])};
  });
  const average=key=>sum(rows,r=>r.weight*r[key]);
  return {rows,native:average("native"),swapped:average("swapped"),gap:average("gap"),
    gross:average("gross"),rareHand:average("rareHand"),rareAction:average("rareAction"),
    gain:average("best")-average("native")};
}

// In the ordinary tree BB can lead. Its checks change which BTN hands
// reach the decision through card removal. Separate that small reweighting
// from changes in BTN play. Only the last two columns isolate the horizon.
export function cbConditions(normal,{turn,river}) {
  const games=[normal,turn,river];
  const checks=games.map(s=>s.nodes[0].actions.find(a=>a.move==="Check"));
  const nodes=games.map((s,i)=>s.nodes[checks[i]?.next]);
  if (nodes.some(n=>n?.actor!==1 || n.actions[0].move!=="Check") ||
      games.some(s=>s.board.join("")!==normal.board.join("") || s.pot!==normal.pot || s.stack!==normal.stack ||
        s.ranges.some((r,i)=>r!==normal.ranges[i])) ||
      checks.slice(1).some(a=>a.frequency!==1)) throw Error("通常表と先読み比較の条件を確認してください。");
  const rows=nodes.slice(0,2).map((n,i)=>byHand(decodeRows(games[i],n)));
  if (rows[0].size!==rows[1].size) throw Error("通常表と先読み比較で手札の数が異なります。");
  const column=(name,indices,total=false)=>{
    const rate=nodes.map((n,i)=>total?1-n.actions[0].frequency:n.actions[indices[i]]?.frequency??null);
    let play=0,reach=0;
    for (const a of rows[0].values()) {
      const b=rows[1].get(a.combo.id);
      if (!b) throw Error("通常表と先読み比較で手札が異なります。");
      const x=total?1-a.mix[0]:a.mix[indices[0]]??0;
      const y=total?1-b.mix[0]:b.mix[indices[1]]??0;
      play+=(a.weight+b.weight)*(y-x)/2;
      reach+=(x+y)*(b.weight-a.weight)/2;
    }
    return {name,rate,play,reach};
  };
  const parts=nodes[0].actions.slice(1).map((a,j)=>{
    const indices=nodes.map(n=>n.actions.findIndex(x=>x.move===a.move && x.to===a.to));
    if (indices[0]!==j+1 || (a.move!=="Jam" && indices.includes(-1)))
      throw Error("通常表と先読み比較でCB額が一致しません。");
    return column(label(a,nodes[0],true),indices);
  });
  return {check:checks[0].frequency,iterations:games.map(s=>s.iterations),
    total:column("CB計",null,true),parts};
}

function view(street,{id,i},counts) {
  const node=street.nodes[id], action=node.actions[i];
  if (counts && action.next!=null) return analyze(street,node,i,counts);
  const board=street.board.map(c=>cards.indexOf(c));
  const rows=decodeRows(street,node).map(r=>({...r,...features(board,r.combo),
    frequency:r.mix[i],chosen:r.weight*r.mix[i]}));
  return {action,rows,total:sum(rows,r=>r.chosen)};
}

// w = probability of holding the hand at the node, p = chance of
// choosing the action with it. The CB range can change BB's conditional
// weights. Split Δ(wp) symmetrically into the two contributions.
function compare(a,b) {
  const right=byHand(b.rows);
  if (right.size!==a.rows.length) throw Error("比較する手札の数が異なります。");
  const pairs=a.rows.map(x=>{
    const y=right.get(x.combo.id);
    if (!y) throw Error("比較する手札が異なります。");
    const weight=(x.weight+y.weight)/2, change=y.frequency-x.frequency;
    return {combo:x.combo,rows:[x,y],weight,change,play:weight*change,
      reach:(x.frequency+y.frequency)*(y.weight-x.weight)/2};
  });
  return {views:[a,b],pairs:pairs.sort((x,y)=>Math.abs(y.play)-Math.abs(x.play)),
    rate:[a.action.frequency,b.action.frequency],overlap:overlap(a,b),
    play:sum(pairs,p=>p.play),reach:sum(pairs,p=>p.reach),movement:sum(pairs,p=>Math.abs(p.play))};
}

export function selection(stage,action,counts,previous) {
  const views=arms(stage).map(s=>view(s,action,counts));
  const result=compare(...views);
  if (previous) {
    const old=arms(previous).map(s=>view(s,action));
    const earlier=byHand(compare(...old).pairs);
    for (const p of result.pairs) p.before=earlier.get(p.combo.id).rows.map(r=>r.frequency);
    result.drift=views.map((current,i)=>{
      const d=compare(old[i],current);
      return {rate:d.rate[1]-d.rate[0],movement:d.movement,overlap:d.overlap};
    });
  }
  return result;
}

export function split(pairs,axis) {
  const groups=new Map();
  for (const p of pairs) {
    const name=axis==="hand"?p.combo.hand:p.rows[0][axis];
    if (!groups.has(name)) groups.set(name,{name,pairs:[]});
    groups.get(name).pairs.push(p);
  }
  return [...groups.values()].map(g=>{
    const weight=[0,1].map(i=>sum(g.pairs,p=>p.rows[i].weight));
    const chosen=[0,1].map(i=>sum(g.pairs,p=>p.rows[i].chosen));
    return {...g,weight,chosen,rate:chosen.map((x,i)=>x/weight[i]),
      play:sum(g.pairs,p=>p.play),movement:sum(g.pairs,p=>Math.abs(p.play))};
  }).sort((a,b)=>b.movement-a.movement || b.weight[0]-a.weight[0]);
}

export function advantage(row,i) {
  return row.ev[i]-Math.max(...row.ev.filter((_,j)=>j!==i));
}

export function direction(rate,before,small) {
  if (small) return "small";
  if (!before) return "pending";
  const delta=rate[1]-rate[0];
  const drift=sum(rate.map((r,i)=>Math.abs(r-before[i])),v=>v);
  return Math.abs(delta)<.01 || Math.abs(delta)<=drift?"close":delta>0?"up":"down";
}

// All the CB actions are taken at the same BTN node, so the frequencies
// within a category can be added directly. The replies cannot be pooled
// this way because they are conditioned on different betting ranges.
export function cbProfile(profile,axis,name) {
  const bets=profile.moves.flatMap((m,i)=>m.slot===i?[{i,g:axis?m[axis][name]:m.all}]:[]);
  if (!bets[0]?.g) return null;
  const total=key=>[0,1].map(j=>Math.min(1,sum(bets,b=>b.g[key][j])));
  const thin=Math.min(...bets[0].g.weight)<.01;
  function column(rate,before) {
    // This view has a fixed denominator, including the hands that check.
    // A size increasing from near zero is informative here. Its old
    // conditional hand distribution and BB's replies can still be rare.
    return {rate,delta:rate[1]-rate[0],status:direction(rate,before,thin)};
  }
  const all=column(total("rate"),bets[0].g.before && total("before"));
  const parts=bets.map(({i,g})=>({...column(g.rate,g.before),i}));
  const largest=parts.reduce((a,b)=>Math.abs(b.delta)>Math.abs(a.delta)?b:a);
  return {all,parts,thin,largest:largest.i};
}

// Each part's mass is P(this CB and this subset of BB hands). Keep the
// two solves separate, including when the dominant CB changes completely.
function poolResponses(parts,key="rate",massKey="mass") {
  const arms=[0,1];
  const mass=arms.map(j=>sum(parts,p=>p[massKey][j]));
  const joint=arms.map(j=>sum(parts,p=>p[massKey][j]*p[key][j]));
  const rate=arms.map(j=>mass[j]?joint[j]/mass[j]:null);
  return {mass,joint,rate};
}

// Resolve only the displayed combos from this board. The node contains
// BB's posterior range including card removal, not the starting range.
export function handReplies(stage,names) {
  const options=actions(stage.turn), stages=arms(stage);
  const stakes=options.flatMap((o,slot)=>{
    if (slot!==o.slot) return [];
    const branches=stages.map(s=>{
      const bet=s.nodes[o.id].actions[o.i], node=s.nodes[bet.next];
      return {bet,hands:new Map(decodeRows(s,node).map(r=>[r.combo.name,r]))};
    });
    const raises=options.flatMap((a,index)=>a.slot===slot && index!==slot &&
      stage.turn.nodes[a.id].actions[a.i].move==="Raise"?[{...a,index}]:[]);
    return [{slot,branches,raises,title:o.title}];
  });
  return names.map(name=>{
    let combo;
    const parts=stakes.map(({slot,branches,raises,title})=>{
      const rows=branches.map(b=>b.hands.get(name));
      if (rows.some(r=>!r)) throw Error("このBBの手札は比較できません。");
      combo=rows[0].combo;
      const mass=branches.map(({bet},j)=>bet.frequency*rows[j].weight);
      const rate=rows.map(r=>sum(raises,a=>r.mix[a.i]));
      const moves=raises.map(a=>({index:a.index,title:a.title,rate:rows.map(r=>r.mix[a.i])}));
      return {slot,title,mass,rate,moves,frequency:branches.map(b=>b.bet.frequency)};
    });
    const all=poolResponses(parts);
    if (Math.min(...all.mass)<=0) throw Error("この手札でCBを受けた記録がありません。");
    for (const p of parts) {
      p.share=p.mass.map((m,j)=>m/all.mass[j]);
      p.rare=p.share.map((share,j)=>Math.min(p.frequency[j],share)<rareReach);
    }
    const moves=parts[0].moves.map(({title},i)=>({title,
      rate:poolResponses(parts.map(p=>({mass:p.mass,rate:p.moves[i].rate}))).rate}));
    return {combo,all,parts,moves};
  });
}

// P(BB move | a CB, category). Each stake is faced by a different BB
// range. Its mass is P(BTN bets this amount) * P(category | amount).
// Offset zero pools the two raises within a response node only.
export function replyProfile(profile,offset=0,axis,name) {
  const arms=[0,1], {moves}=profile;
  const slots=moves.flatMap((m,i)=>m.slot===i?[i]:[]);
  const mean=([a,b])=>(a+b)/2;
  const diff=([a,b])=>b-a;
  const prior=!!moves[0].all.before;
  const parts=[];
  for (const slot of slots) {
    const bet=moves[slot].all;
    const replies=moves.flatMap((m,i)=>m.slot===slot && i!==slot &&
      (offset?i===slot+offset:m.move==="Raise")?[i]:[]);
    if (!replies.length) throw Error("BBの応答を確認してください。");
    const groups=replies.map(i=>axis?moves[i][axis][name]:moves[i].all);
    if (!groups[0]) return null;
    const {weight,beforeWeight}=groups[0];
    const mass=arms.map(j=>bet.rate[j]*weight[j]);
    const beforeMass=prior && arms.map(j=>bet.before[j]*beforeWeight[j]);
    const total=key=>arms.map(j=>Math.min(1,sum(groups,g=>g[key][j])));
    const rate=total("rate"), before=prior && total("before");
    const play=sum(groups,g=>g.play), reach=sum(groups,g=>g.reach);
    const thin=Math.min(...mass)<rareReach || Math.min(...weight)<.01;
    parts.push({slot,replies,mass,beforeMass,rate,before,delta:diff(rate),play,reach,
      status:direction(rate,before,thin)});
  }
  const {mass,joint,rate}=poolResponses(parts);
  if (Math.min(...mass)<=0) return null;
  const old=prior && poolResponses(parts,"before","beforeMass");
  const before=old && Math.min(...old.mass)>0?old.rate:null;
  const thin=arms.some(j=>mass[j]<.01*sum(slots,i=>moves[i].all.rate[j]) || mass[j]<rareReach);
  const all={rate,before,mass,joint,delta:diff(rate),status:direction(rate,before,thin)};
  // Symmetric product rule. Splitting each amount's contribution this
  // way adds back to the overall rate change, including near-zero bets.
  for (const p of parts) {
    const share=arms.map(j=>p.mass[j]/mass[j]);
    p.contribution={mix:diff(share)*mean(p.rate),reach:mean(share)*p.reach,play:mean(share)*p.play};
    p.share=share;
  }
  all.contribution=Object.fromEntries(["mix","reach","play"].map(k=>[k,sum(parts,p=>p.contribution[k])]));
  // The solver's node rate is stored independently of its quantized
  // private-hand rows. Don't count a rounding residual as card removal.
  all.rounding=all.delta-sum(Object.values(all.contribution),x=>x);
  return {all,parts};
}

// Equal weight per eligible board. Include small changes in the median,
// but never replace unavailable hands or unmeasured changes with zero.
export function trend(profiles,select) {
  const result={up:[],down:[],close:[],small:[],pending:[],missing:[]};
  const deltas=[];
  for (const p of profiles) {
    const column=select(p), status=column?.status??"missing";
    result[status].push(p.id);
    if (status==="up" || status==="down" || status==="close") deltas.push(column.delta);
  }
  deltas.sort((a,b)=>a-b);
  const n=deltas.length;
  result.median=n?(deltas[(n-1)>>1]+deltas[n>>1])/2:null;
  result.count=n;
  return result;
}

// Count each example once. Absence of a draw is distinct from choosing
// the action with zero probability when the draw is available.
export function across(profiles,index,axis,name) {
  const tally={up:0,down:0,close:0,small:0,missing:0,pending:0};
  const rows=profiles.map(p=>{
    const move=p.moves[index];
    const g=axis?move[axis][name]:move.all;
    const status=g?direction(g.rate,g.before,Math.min(...g.weight)<.01 ||
      Math.min(...move.all.rate,...p.moves[move.slot].all.rate)<rareReach):"missing";
    tally[status]++;
    return {id:p.id,status,group:g};
  });
  return {tally,rows};
}
