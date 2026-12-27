import assert from "node:assert/strict";
import { analyze, groups } from "../viewer/board-study.js";
import { decodeRows, label } from "../viewer/board-data.js";

const sum=(items,select)=>items.reduce((s,r)=>s+select(r),0);
export const roundJson=data=>JSON.stringify(data,(_,v)=>typeof v==="number"?+v.toFixed(7):v)+"\n";
export const mix=node=>Object.fromEntries(node.actions.map(a=>[label(a,node,true),a.frequency]));
export function selected(street,node,names) {
  return Object.fromEntries(decodeRows(street,node).filter(r=>names.includes(r.combo.name))
    .map(r=>[r.combo.name,Object.fromEntries(node.actions.map((a,i)=>[label(a,node,true),r.mix[i]]))]));
}

export function study(street,node,i,counts) {
  const view=analyze(street,node,i,counts);
  const child=street.nodes[view.action.next];
  const rate=view.total, response=child.actions[0].frequency;
  assert(Math.abs(rate-view.action.frequency)<.00015);
  // The weighted prediction after removing the bettor's two cards must
  // recover the next player's actual fold frequency.
  const predicted=sum(view.rows,r=>r.chosen*r.fold);
  assert(Math.abs(predicted-rate*response)<.00015);
  const portion=fn=>rate?sum(view.rows,r=>fn(r)?r.chosen:0)/rate:null;
  const axis=k=>groups(view,k).filter(g=>g.share>=.0001).map(g=>[g.name,g.rate,g.share]);
  const example=r=>({hand:r.combo.name,made:r.made,tags:r.tags,frequency:r.frequency,
    share:r.chosen/rate,equity:r.equity,fold:r.fold,delta:r.delta,ev:r.ev[i]});
  const best=test=>view.rows.filter(r=>test(r) && r.chosen>0).slice(0,3).map(example);
  const summary={
    to:view.action.to,rate,fold:response,low:portion(r=>r.low),
    lowPositive:portion(r=>r.low && r.delta>0),lowNegative:portion(r=>r.low && r.delta<0),
    high:portion(r=>r.equity>=.75),made:axis("made"),
    ...(street.board.length===5?{}:{draw:axis("draw")}),
    lowExamples:best(r=>r.low),otherExamples:best(r=>!r.low && r.equity!=null),
  };
  return {summary,view};
}

// Intersection of two normalized distributions over the actual two-card
// combinations. This describes composition, independently of action volume.
export function overlap(a,b,lowOnly=false) {
  const distribution=v=>{
    const rows=v.rows.filter(r=>!lowOnly || r.low);
    const total=sum(rows,r=>r.chosen);
    if (!total) return null;
    return new Map(rows.map(r=>[r.combo.id,r.chosen/total]));
  };
  const x=distribution(a), y=distribution(b);
  if (!x || !y) return null;
  return sum([...x],([id,value])=>Math.min(value,y.get(id)??0));
}
