import {cards,symbol} from "./river-cards.js";

export const types = {
  over:"オーバーカード", brick:"ブリック", flush:"フラッシュ完成",
  straight:"ストレート完成", pair:"ボードペア", draw:"新しいFD", high:"その他のT〜K"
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
  const notes=[],straightRanks=[];
  if (suited>=2) notes.push("同じスートが"+(suited+1)+"枚");
  if (fresh.length) {
    const need=Math.min(...fresh.map(s=>s.length));
    const ranks=[...new Set(fresh.filter(s=>s.length===need).map(s=>
      s.slice().sort((a,b)=>high.indexOf(a)-high.indexOf(b)).join("")))];
    if (need) straightRanks.push(...ranks);
    notes.push(need?"手札の"+ranks.join("・")+"でストレート":"ボードでストレート");
  }
  if (count) notes.push(count===1?rank+"のペア":count===2?rank+"のスリーカード":rank+"のフォーカード");
  return {flags,notes,straightRanks};
}

// Use the exact same hole-card predicates in both columns, even when
// comparing the turn to the prior in which that card was still available.
function relatedFilters(board,row) {
  const rank=row.card[0],suit=row.card[1];
  const labels=new Map();
  function rankRule(name) {
    labels.set(name.length===1?name+"持ち":name,(a,b)=>name.length===1?
      a[0]===name || b[0]===name:a[0]+b[0]===name || b[0]+a[0]===name);
  }
  // On a five-card straight, compare holdings that can beat the board
  // by one rank or two. The last run is the wheel, below 65432.
  const run=runs.findIndex(sequence=>sequence.every(r=>board.some(c=>c[0]===r)));
  if (run>0) {
    rankRule(runs[run-1][0]);
    if (run>1) rankRule(runs[run-2].slice(0,2).join(""));
  } else {
    rankRule(rank);
    if (!row.straightRanks.length && board.filter(c=>c[0]===rank).length<=2) rankRule(rank+rank);
  }
  for (const name of row.straightRanks) rankRule(name);
  if (row.flags.includes("flush")||row.flags.includes("draw")) {
    const named=symbol(row.card).slice(1);
    const same=board.filter(c=>c[1]===suit);
    const highest=cards.find(c=>c[1]===suit && !board.includes(c));
    if (same.length===5) {
      const last=Math.max(...same.map(c=>cards.indexOf(c)));
      const beats=c=>c[1]===suit && cards.indexOf(c)<last;
      labels.set(symbol(cards[last])+"より高い"+named,(a,b)=>beats(a)||beats(b));
    } else if (same.length===4) {
      labels.set(named+"が1枚以上",(a,b)=>a[1]===suit || b[1]===suit);
    } else {
      labels.set(named+"が2枚",(a,b)=>a[1]===suit && b[1]===suit);
    }
    labels.set(symbol(highest)+"持ち",(a,b)=>a===highest || b===highest);
  }
  return labels;
}

export function relatedHands(board,row,seats) {
  return [...relatedFilters(board,row)].map(([name,match])=>[name,...seats.map(seat=>
    Math.min(1,seat.rows.reduce((sum,{combo:c,weight})=>
      sum+(match(cards[c.a],cards[c.b])?weight:0),0)))]);
}

// The current board identifies the hand group. Only the turn decision
// determines its weights, even when the group was chosen on the river.
export function relatedActions(board,row,decision) {
  const actionCount=decision[0].mix.length;
  const groups=new Map();
  for (const [name,match] of relatedFilters(board,row)) {
    const totals=new Array(actionCount).fill(0);
    let share=0;
    for (const {combo,weight,mix} of decision) {
      if (!match(cards[combo.a],cards[combo.b])) continue;
      share+=weight;
      mix.forEach((p,i)=>{totals[i]+=weight*p;});
    }
    if (share>0) groups.set(name,{share,mix:totals.map(v=>Math.min(1,v/share))});
  }
  return groups;
}

// Use probability of the actual board card, not a uniform count of the
// available names. No fold, call or check after this card weights the draw.
export function weighted(rows,value,reach=()=>1) {
  let sum=0, mass=0;
  for (const item of rows) {
    const v=value(item);
    if (v==null) continue;
    const weight=item.chance*reach(item);
    sum+=v*weight;
    mass+=weight;
  }
  return mass>0?sum/mass:null;
}

export function averages(rows) {
  return [weighted(rows,r=>r.eq),weighted(rows,r=>r.lead),weighted(rows,r=>r.bet,r=>1-r.lead)];
}

// Use the same physical river on both paths. Prefer a single change, then
// minimize distance to each path's equity, lead and barrel rates equally.
export function representatives(rows) {
  return Object.keys(types).flatMap(key=>{
    const members=rows.filter(row=>row.flags.includes(key));
    if (!members.length) return [];
    const center=averages(members);
    const other=members[0].other && averages(members.map(m=>m.other));
    const distance=(r,a)=>Math.abs(r.eq-a[0])+Math.abs(r.lead-a[1])+Math.abs(r.bet-a[2]);
    const score=r=>distance(r,center)+(other?distance(r.other,other):0);
    const least=Math.min(...members.map(r=>r.flags.length));
    const choice=members.filter(r=>r.flags.length===least).sort((a,b)=>score(a)-score(b))[0];
    return [{key,members,choice,center,other,chance:members.reduce((p,r)=>p+r.chance,0)}];
  });
}
