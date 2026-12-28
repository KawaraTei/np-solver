import {blocks,cards,clashes,combos,strength} from "./river-cards.js";
import {RiverChance} from "./river-solver.js";
import {matchup} from "./board-study.js";

export const strongThreshold=.8;
export const tailFraction=.1;
const empty=()=>new Float64Array(combos.length);

// Horizontal distance is compatible joint mass. Integrate just the part of
// the boundary holding in the upper tail, even when one hand exceeds 10%.
export function distribution(rows) {
  rows.sort((a,b)=>a.equity-b.equity || a.combo.id-b.combo.id);
  const total=rows.reduce((sum,r)=>sum+r.weight,0);
  if (!(total>0)) throw Error("両者に配れる手札がありません。");
  let mean=0,top=0,strong=0,end=0;
  for (const r of rows) {
    r.weight/=total;
    r.start=end;
    r.end=end+=r.weight;
    mean+=r.equity*r.weight;
    top+=r.equity*Math.max(0,r.end-Math.max(r.start,1-tailFraction));
    if (r.equity>=strongThreshold-1e-12) strong+=r.weight;
  }
  rows.at(-1).end=1;
  return {rows,mean,top:Math.min(1,top/tailFraction),strong:Math.min(1,strong)};
}

export function atPercentile(seat,fraction) {
  return seat.rows.find(r=>r.end>fraction) || seat.rows.at(-1);
}

export function handEquity(seat,name) {
  const rows=seat.rows.filter(r=>r.combo.hand===name || r.combo.name===name);
  if (!rows.length) return null;
  const weight=rows.reduce((sum,r)=>sum+r.weight,0);
  return {weight,rows,equity:rows.reduce((sum,r)=>sum+r.weight*r.equity,0)/weight};
}

// A packed flop lookup already averages the 990 runouts for each compatible
// pair of hands. At a new turn use the sorted river sweep on all 48 cards,
// of which exactly 44 remain after fixing two hands. No future bets enter.
export function rangeEquity(board,ranges,counts) {
  const indices=board.map(c=>cards.indexOf(c));
  if (indices.includes(-1) || new Set(indices).size!==board.length || board.length<3 || board.length>5)
    throw Error("ボードのカードを確認してください。");
  const live=combos.filter(c=>!blocks(c,indices) && (ranges[0][c.id]>0 || ranges[1][c.id]>0));
  const mass=[empty(),empty()],wins=[empty(),empty()];
  if (counts && board.length<5) {
    const difference=matchup(indices,counts,0);
    const [left,right]=ranges.map(w=>live.filter(c=>w[c.id]>0));
    for (const a of left) for (const b of right) {
      if (clashes(a,b)) continue;
      const v=.5*(1+difference(a,b));
      const x=ranges[0][a.id],y=ranges[1][b.id];
      mass[0][a.id]+=y; wins[0][a.id]+=v*y;
      mass[1][b.id]+=x; wins[1][b.id]+=(1-v)*x;
    }
  } else {
    if (board.length===3) throw Error("フロップの勝率表がありません。");
    const rivers=board.length===5?[null]:cards.map((_,i)=>i).filter(i=>!indices.includes(i));
    for (const card of rivers) {
      const final=card==null?indices:[...indices,card];
      const hands=[];
      for (const c of live) {
        if (c.a===card || c.b===card) continue;
        hands.push({id:c.id,a:c.a,b:c.b,score:strength(final,c)});
      }
      hands.sort((a,b)=>a.score-b.score);
      const chance=new RiverChance(hands);
      const m=new Float64Array(hands.length),w=new Float64Array(hands.length);
      for (const s of [0,1]) {
        chance.evaluate(Float64Array.from(hands,h=>ranges[1-s][h.id]),m,w);
        for (let i=0;i<hands.length;i++) {
          mass[s][hands[i].id]+=m[i]; wins[s][hands[i].id]+=w[i];
        }
      }
    }
  }
  const draws=board.length===4 && !counts?44:1;
  let joint=0;
  const seats=ranges.map((weights,s)=>{
    const rows=[];
    for (const c of live) {
      const m=mass[s][c.id],weight=weights[c.id]*m/draws;
      if (!(weight>0)) continue;
      if (!s) joint+=weight;
      rows.push({combo:c,equity:Math.min(1,Math.max(0,wins[s][c.id]/m)),weight});
    }
    return distribution(rows);
  });
  if (!(Math.abs(seats[0].mean+seats[1].mean-1)<1e-7))
    throw Error("両者の勝率が一致しません。");
  return {seats,joint};
}
