import {cards} from "./river-cards.js";

export const types = {
  over:"オーバーカード", brick:"ブリック", flush:"フラッシュ完成",
  straight:"ストレート完成", pair:"ボードペア", draw:"新しいFD", high:"最高位より下のT〜K"
};
const high = "AKQJT98765432";
const runs = Array.from({length:10},(_,i)=>[...(high+"A").slice(i,i+5)]);
const missing = board => runs.map(sequence=>sequence.filter(rank=>!board.some(c=>c[0]===rank)))
  .filter(needs=>needs.length<=2);

// A new straight must be possible for a holding which did not have one.
// E.g. 765 + 2 also fits 23456, but 43 was already a straight on 765.
export function cardTypes(board,card) {
  if (![3,4].includes(board.length) || new Set([...board,card]).size!==board.length+1 ||
      ![...board,card].every(c=>cards.includes(c))) throw Error("ボードと次のカードを確認してください。");
  const rank=card[0], names=board.map(c=>c[0]);
  const suited=board.filter(c=>c[1]===card[1]).length;
  const count=names.filter(r=>r===rank).length;
  const prior=missing(board);
  const fresh=missing([...board,card]).filter(needs=>
    !prior.some(before=>before.every(r=>needs.includes(r))));
  const flags=[];
  if (names.every(r=>high.indexOf(rank)<high.indexOf(r))) flags.push("over");
  else if (!count && "KQJT".includes(rank)) flags.push("high");
  if (suited>=2) flags.push("flush");
  if (fresh.length) flags.push("straight");
  if (count) flags.push("pair");
  if (suited===1 && board.length===3) flags.push("draw");
  if (!flags.length) flags.push("brick");
  const notes=[];
  if (suited>=2) notes.push("同じスートが"+(suited+1)+"枚");
  if (fresh.length) {
    const need=Math.min(...fresh.map(s=>s.length));
    const ranks=[...new Set(fresh.filter(s=>s.length===need).map(s=>s.join("")))];
    notes.push(need?"手札の"+ranks.join("・")+"でストレート":"ボードでストレート");
  }
  if (count) notes.push(count===1?rank+"のペア":count===2?rank+"のスリーカード":rank+"のフォーカード");
  return {flags,notes};
}

// Use probability of the actual board card, not a uniform count of the
// available names. No fold, call or check after this card weights the draw.
export function weighted(rows,value) {
  let sum=0, mass=0;
  for (const item of rows) {
    const v=value(item);
    if (v==null) continue;
    sum+=v*item.chance;
    mass+=item.chance;
  }
  return mass>0?sum/mass:null;
}

// A representative is a real card. Prefer a single change, then minimize
// distance to the group's equity, lead and barrel rates (one point each).
export function representatives(rows) {
  return Object.keys(types).flatMap(key=>{
    const members=rows.filter(row=>row.flags.includes(key));
    if (!members.length) return [];
    const stats=[r=>r.eq,r=>r.lead,r=>r.bet];
    const center=stats.map(stat=>weighted(members,stat));
    const score=r=>stats.reduce((sum,fn,i)=>sum+Math.abs(fn(r)-center[i]),0);
    const least=Math.min(...members.map(r=>r.flags.length));
    const choice=members.filter(r=>r.flags.length===least).sort((a,b)=>score(a)-score(b))[0];
    return [{key,members,choice,center,chance:members.reduce((p,r)=>p+r.chance,0)}];
  });
}
