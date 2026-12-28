import { cards } from "./river-cards.js";

// Suit names are arbitrary, but the SAME permutation must work on every
// street. Try all 24, including both mappings of a pair, preferring to keep
// idle suits unchanged. Compare the flop unordered, turn and river in order.
const suits = [...new Set(cards.map(c=>c[1]))];
function permutations(xs) {
  if (!xs.length) return [[]];
  return xs.flatMap(x=>permutations(xs.filter(y=>y!==x)).map(t=>[x,...t]));
}
const maps = permutations(suits).map(p=>Object.fromEntries(suits.map((s,i)=>[s,p[i]])))
  .sort((a,b)=>suits.filter(s=>s===b[s]).length-suits.filter(s=>s===a[s]).length);

export function mapCards(names, map) {
  return names.map(c=>c[0]+map[c[1]]);
}

function commonBoard(source, target) {
  let length=0, map;
  for (const candidate of maps) {
    const xs=mapCards(source,candidate);
    if (!xs.slice(0,3).every(c=>target.slice(0,3).includes(c))) continue;
    let n=3;
    while (n<xs.length && xs[n]===target[n]) n++;
    if (n>length) { length=n; map=candidate; }
    if (n===xs.length) break;
  }
  return {length,map};
}

function texture(board) {
  const flop=board.slice(0,3).sort((a,b)=>cards.indexOf(a)-cards.indexOf(b));
  const ranks=flop.map(c=>14-Math.floor(cards.indexOf(c)/4));
  const [a,b,c]=ranks;
  const pair=a===c?"トリップス":a===b?"上のペア":b===c?"下のペア":"";
  const count=new Set(flop.map(c=>c[1])).size;
  const color=["","モノトーン","ツートーン","レインボー"][count];
  const singleton=count===2 ? flop.findIndex(x=>flop.every(y=>x===y||x[1]!==y[1])) : null;
  // Number of distinct five-rank straights already possible with two hole cards.
  let straights=0;
  if (!pair) for (let top=5;top<=14;top++) {
    if (ranks.every(r=>(r===14 && top===5) || (r<=top && r>top-5))) straights++;
  }
  return {pair,color,ranks,singleton,straights};
}

// Heuristic for browsing only. A one-pair board or a monotone board should
// keep its defining property even when none of the ranks are in the book.
function distance(a,b) {
  const paired=!!a.pair!==!!b.pair;
  const mono=(a.color==="モノトーン")!==(b.color==="モノトーン");
  const shape=paired?60:a.pair!==b.pair?12:0;
  const flush=mono?40:a.color!==b.color?6:!a.pair && a.singleton!==b.singleton?1:0;
  const ranks=a.ranks.reduce((s,x,i)=>s+Math.abs(x-b.ranks[i])*(i?1:2),0);
  const aceHigh=(a.ranks[0]===14)!==(b.ranks[0]===14)?4:0;
  const straight=2*Math.abs(a.straights-b.straights)+(!!a.straights!==!!b.straights?1:0);
  return shape+flush+ranks+aceHigh+straight;
}

function differences(a,b) {
  const parts=[];
  if (a.pair!==b.pair) parts.push((a.pair||"ペアなし")+" → "+(b.pair||"ペアなし"));
  if (a.color!==b.color) parts.push(a.color+" → "+b.color);
  else if (!a.pair && !b.pair && a.singleton!==b.singleton) parts.push("同じスートの位置が違う");
  else parts.push(a.color+"が共通");
  if (!!a.straights!==!!b.straights) parts.push(b.straights?"表でのみストレート可能":"履歴でのみストレート可能");
  return parts;
}

export function closestBoards(boards, source) {
  const a=texture(source);
  return boards.map(example=>{
    const b=texture(example.cards);
    const {length,map}=commonBoard(source,example.cards);
    const same=length>0 && source.slice(0,length).every(c=>map[c[1]]===c[1]);
    return {example,length,map,same,score:distance(a,b),differences:differences(a,b)};
  }).sort((x,y)=>y.length-x.length || Number(y.same)-Number(x.same) || x.score-y.score);
}
