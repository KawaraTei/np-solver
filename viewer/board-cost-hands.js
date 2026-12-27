import { cards, combos } from "./river-cards.js";
import { features } from "./board-study.js";

// Every column uses the same legal deals after the BB check. Column zero
// is the competing menu, followed by one game for each fixed size.
export function costHands(board,rows,index) {
  const flop=board.map(c=>cards.indexOf(c));
  const fixed=index+1;
  return rows.map(([id,weight,ev,prior,cb,split])=>{
    const combo=combos[id], {made,draw}=features(flop,combo);
    const loss=ev[0]-ev[fixed], before=prior[0]-prior[fixed];
    return {combo,made,draw,weight,loss,before,part:weight*loss,ev,prior,cb,split};
  });
}

export function costGroups(hands,key) {
  const buckets=new Map();
  for (const h of hands) {
    if (!buckets.has(h[key])) buckets.set(h[key],[]);
    buckets.get(h[key]).push(h);
  }
  return [...buckets].map(([name,items])=>{
    const sum=f=>items.reduce((s,h)=>s+f(h),0);
    const weight=sum(h=>h.weight), part=sum(h=>h.part);
    const before=sum(h=>h.before*h.weight)/weight;
    const cb=items[0].cb.map((_,i)=>sum(h=>h.cb[i]*h.weight)/weight);
    return {name,items,weight,loss:part/weight,before,part,cb};
  }).sort((a,b)=>b.part-a.part);
}
