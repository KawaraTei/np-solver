import { decodeRows, label, players } from "./board-data.js";
import { cards } from "./river-cards.js";
import { analyze, features, overlap } from "./board-study.js";

// Derive the five decisions from the restricted tree, never from a
// similarly named percentage in the ordinary, larger strategy.
export function actions(street) {
  const root=street.nodes[0];
  const btn=root.actions[0].next;
  const bet=street.nodes[btn].actions.findIndex(a=>a.move==="Bet");
  const bb=street.nodes[btn].actions[bet].next;
  function describe(id,i) {
    const node=street.nodes[id], a=node.actions[i];
    return {id,i,name:players[node.actor]+" "+(a.move==="Bet"?"CB":"")+label(a,node,true),to:a.to};
  }
  return [describe(btn,bet),...street.nodes[bb].actions.map((_,i)=>describe(bb,i))];
}

const sum=(items,fn)=>items.reduce((s,x)=>s+fn(x),0);
const byHand=rows=>new Map(rows.map(r=>[r.combo.id,r]));
const arms=stage=>[stage.turn,stage.river];
export const improvement=s=>sum(s.gain,x=>x)/s.pot;
export const rates=(stage,{id,i})=>arms(stage).map(s=>s.nodes[id].actions[i].frequency);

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
