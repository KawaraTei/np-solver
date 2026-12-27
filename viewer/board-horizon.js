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
    return {id,i,slot,name:players[node.actor]+" "+(a.move==="Bet"?"CB":"")+label(a,node,true),to:a.to};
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

// Count each example once. Absence of a draw is distinct from choosing
// the action with zero probability when the draw is available.
export function across(profiles,index,axis,name) {
  const tally={up:0,down:0,close:0,small:0,missing:0,pending:0};
  const rows=profiles.map(p=>{
    const move=p.moves[index];
    const g=axis?move[axis][name]:move.all;
    let status;
    if (!g) status="missing";
    else if (Math.min(...g.weight)<.01 || Math.min(...move.all.rate,...p.moves[move.slot].all.rate)<rareReach)
      status="small";
    else if (!g.before) status="pending";
    else {
      const delta=g.rate[1]-g.rate[0];
      const drift=sum(g.rate.map((x,i)=>Math.abs(x-g.before[i])),x=>x);
      status=Math.abs(delta)<.01 || Math.abs(delta)<=drift?"close":delta>0?"up":"down";
    }
    tally[status]++;
    return {id:p.id,status,group:g};
  });
  return {tally,rows};
}
