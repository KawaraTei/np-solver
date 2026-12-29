import { cards, normalizeCards } from "./river-cards.js";

// Local indices run from 2s to Ac, with the same four suits as river-cards.
export const ranks = "23456789TJQKA";
export const names = Array.from({length:52}, (_,i) => cards[(12-(i>>2))*4+(i&3)]);
export const handTypes = ["ハイカード", "ワンペア", "ツーペア", "スリーカード", "ストレート",
  "フラッシュ", "フルハウス", "フォーカード", "ストレートフラッシュ"];
export const drawCount = Uint8Array.from({length:32}, (_,k) => 5-k.toString(2).replaceAll("0","").length);
export const combinations = [1,47,1081,16215,178365,1533939]; // C(47,d)
export const handCount = 134459;
export const dealCount = 2598960;
export const vector = n => new Float64Array(n);

export function parseHand(text) {
  const input = normalizeCards(text).replace(/[\s,、-]/gu,"").replaceAll("10","T");
  const list = /^[AKQJT2-9]{5}$/i.test(input)
    ? [...input.toUpperCase()].sort((a,b) => ranks.indexOf(a)-ranks.indexOf(b))
      .map((r,i) => ranks.indexOf(r)*4+(i&3))
    : input.match(/../g)?.map(s => names.indexOf(s));
  if (!list || ![5,10].includes(input.length) || list.length !== 5 || list.some(i => i < 0))
    throw Error("5枚入力してください。例 87542 または 8s 7h 5d 4c 2s");
  if (new Set(list).size !== 5) throw Error("同じカードが2枚あります");
  return list.sort((a,b)=>a-b);
}

export function rankText(hand, keep=31) {
  let s="";
  for (let i=4;i>=0;i--) if (keep>>i&1) s+=ranks[hand[i]>>2];
  return s;
}

// Lower is better. A2345 is ace high. Group by multiplicity first, then
// compare every kicker high to low. The suit never breaks a tie.
export function lowScore(hand) {
  const groups = [];
  let suited = true;
  for (const c of hand) {
    if ((c&3)!==(hand[0]&3)) suited=false;
    const rank = (c>>2)+2, g=groups.find(x=>x.rank===rank);
    if (g) g.count++;
    else groups.push({rank,count:1});
  }
  groups.sort((a,b)=>b.count-a.count || b.rank-a.rank);
  const straight = groups.length===5 && groups[0].rank-groups[4].rank===4;
  const max=groups[0].count, second=groups[1].count;
  const type = suited ? straight ? 8 : 5 : straight ? 4 :
    max===4 ? 7 : max===3 ? second===2 ? 6 : 3 : max===2 ? second===2 ? 2 : 1 : 0;
  let code = type;
  for (let i=0;i<5;i++) code = code*16+(groups[i]?.rank ?? 0);
  return code;
}
export const category = score => score>>>20;
export const high = score => (score>>>16)&15;
export const madeBand = (type,rank) => type ? 4 : Math.min(rank-7,3);
export const madeBands = ["7ハイ","8ハイ","9ハイ","T〜Aハイ","ペアなど"];
export const shapeBands = ["パット","1枚","2枚","3枚","4枚以上"];
export function madeName(score) {
  return category(score) ? handTypes[category(score)] : ranks[high(score)-2]+"ハイ";
}

// A suit is a 13-bit rank mask. Sorting four masks gives a permutation-
// invariant key, exactly representable using 52 bits of a JS number.
function key(a,b,c,d) {
  let t;
  if (a<b) { t=a; a=b; b=t; }
  if (c<d) { t=c; c=d; d=t; }
  if (a<c) { t=a; a=c; c=t; }
  if (b<d) { t=b; b=d; d=t; }
  if (b<c) { t=b; b=c; c=t; }
  return ((a*8192+b)*8192+c)*8192+d;
}
function multiplicity(a,b,c,d) {
  if (a===d) return 1;
  if (a===c || b===d) return 4;
  if (a===b && c===d) return 6;
  return a===b || b===c || c===d ? 12 : 24;
}

// S[K] initially contains the sum over all 5-card completions including
// K. Subtract supersets containing ANY discarded card, in 5 butterfly passes.
function excludeDiscards(s) {
  for (let bit=1;bit<32;bit*=2)
    for (let base=0;base<32;base+=2*bit)
      for (let k=base;k<base+bit;k++) s[k]-=s[k+bit];
}

// Each bit in a 4 x 4 mask forbids one assignment of an opponent suit
// to a physical suit. Count all permutations avoiding the forbidden bits.
// Even when suits coincide in an orbit, all its hands occur equally often.
const suitPermutations=[];
for (let a=0;a<4;a++) for (let b=0;b<4;b++) if (b!==a)
  for (let c=0;c<4;c++) if (c!==a && c!==b) {
    const d=6-a-b-c;
    suitPermutations.push((1<<a)|(16<<b)|(256<<c)|(4096<<d));
  }
const survival=new Float64Array(65536).fill(-1);
function compatible(banned) {
  if (survival[banned]<0) {
    let count=0;
    for (const mask of suitPermutations) if (!(mask&banned)) count++;
    survival[banned]=count/suitPermutations.length;
  }
  return survival[banned];
}

export class DrawDeck {
  constructor() {
    const partial=new Map(), weights=[];
    this.index=new Map();
    this.cards=new Uint8Array(handCount*5);
    this.weight=new Uint8Array(handCount);
    this.score=new Uint32Array(handCount);
    const suit=[0,0,0,0], hand=[];
    const visit = (first) => {
      const [a,b,c,d]=suit;
      if (a>=b && b>=c && c>=d) {
        const id=key(a,b,c,d), count=multiplicity(a,b,c,d);
        if (hand.length===5) {
          const h=this.index.size;
          this.index.set(id,h);
          this.cards.set(hand,h*5);
          this.weight[h]=count;
          this.score[h]=lowScore(hand);
        } else {
          partial.set(id,partial.size);
          weights.push(count);
        }
      }
      if (hand.length===5) return;
      for (let i=first;i<52;i++) {
        suit[i&3] |= 1<<(i>>2);
        hand.push(i);
        visit(i+1);
        hand.pop();
        suit[i&3] ^= 1<<(i>>2);
      }
    };
    visit(0);
    if (this.index.size!==handCount || partial.size>65536) throw Error("手札の集計に失敗しました");
    this.partialWeight=Uint8Array.from(weights);
    this.uniform=Float64Array.from(this.weight,w=>w/dealCount);
    this.scores=Uint32Array.from(new Set(this.score)).sort();
    const order=new Map(Array.from(this.scores,(v,i)=>[v,i]));
    this.order=Uint16Array.from(this.score,s=>order.get(s));
    // All proper subsets fit in 16 bits. Build a subset from its predecessor
    // by adding its least significant card, without allocating a new hand.
    this.sub=new Uint16Array(handCount*31);
    const suits=new Uint16Array(32*4);
    for (let h=0;h<handCount;h++) {
      for (let k=1;k<31;k++) {
        const j=4*(k&(k-1)), off=k*4;
        const card=this.cards[h*5+31-Math.clz32(k&-k)];
        for (let i=0;i<4;i++) suits[off+i]=suits[j+i];
        suits[off+(card&3)] |= 1<<(card>>2);
        this.sub[h*31+k]=partial.get(key(suits[off],suits[off+1],suits[off+2],suits[off+3]));
      }
    }
  }

  hand(h) { return this.cards.subarray(h*5,h*5+5); }

  // Preserve the user's suit names when presenting a canonical keep mask.
  identify(hand) {
    const bits=[0,0,0,0];
    for (const card of hand) bits[card&3]|=1<<(card>>2);
    const h=this.index.get(key(...bits));
    if (h==null) throw Error("手札を確認してください");
    const suits=[0,1,2,3].sort((a,b)=>bits[b]-bits[a]);
    return {h, hand:Array.from(this.hand(h), c=>(c&~3)+suits[c&3])};
  }

  // Exact removal for a single inspected hand against the opponent's
  // marginal range. This diagnostic never changes the trained strategies.
  unblocked(hand) {
    const conflict=new Uint16Array(52);
    for (const card of hand)
      for (let s=0;s<4;s++) conflict[(card&~3)+s]|=1<<(4*s+(card&3));
    const out=vector(handCount);
    for (let h=0,i=0;h<handCount;h++) {
      let banned=0;
      for (let j=0;j<5;j++) banned|=conflict[this.cards[i++]];
      out[h]=compatible(banned);
    }
    return out;
  }

  // Sum over all completions of each *physical* subset. An orbit may
  // contain the same smaller orbit multiple times, e.g. a pair of deuces.
  sums(values) {
    const s=vector(this.partialWeight.length), {sub,weight}=this;
    for (let h=0,off=0;h<handCount;h++,off+=31) {
      const v=values[h]*weight[h];
      if (v) for (let k=0;k<31;k++) s[sub[off+k]]+=v;
    }
    for (let i=0;i<s.length;i++) s[i]/=this.partialWeight[i];
    return s;
  }

  expectation(h,sums,pat,out=vector(32)) {
    for (let k=0;k<31;k++) out[k]=sums[this.sub[h*31+k]];
    out[31]=pat;
    excludeDiscards(out);
    for (let k=0;k<31;k++) out[k]/=combinations[drawCount[k]];
    return out;
  }

  // Draw-only dynamic program. Retain a separate best keep for each
  // publicly observable count, including pat and drawing all five.
  optimize(values) {
    const sums=this.sums(values), ev=vector(32);
    const keep=new Uint8Array(6*handCount), best=new Uint8Array(handCount);
    const power=vector(handCount*6), value=vector(handCount);
    power.fill(-Infinity);
    for (let h=0;h<handCount;h++) {
      this.expectation(h,sums,values[h],ev);
      let top=31;
      for (let k=0;k<32;k++) {
        const index=drawCount[k]*handCount+h;
        if (ev[k]>power[index]+1e-12) { power[index]=ev[k]; keep[index]=k; }
        if (ev[k]>ev[top]+1e-12) top=k;
      }
      best[h]=top;
      value[h]=ev[top];
    }
    return {keep,best,power,value};
  }

  // Transpose of expectation(): advance a range through one prescribed
  // keep per hand. Never put a card discarded on THIS draw back in the deck.
  advance(range,keep) {
    const {sub,weight,partialWeight}=this;
    const sums=vector(partialWeight.length), result=vector(handCount);
    for (let h=0;h<handCount;h++) {
      if (!range[h]) continue;
      const k=keep[h], d=drawCount[k], v=range[h]/combinations[d];
      result[h]=d&1 ? -v : v;
      for (let j=k;j<31;j=(j+1)|k)
        sums[sub[h*31+j]]+=((d-drawCount[j])&1) ? -v : v;
    }
    for (let i=0;i<sums.length;i++) sums[i]/=partialWeight[i];
    for (let h=0,off=0;h<handCount;h++,off+=31) {
      let v=0;
      for (let k=0;k<31;k++) v+=sums[sub[off+k]];
      result[h]=Math.max(0,result[h]+v*weight[h]);
    }
    return result;
  }
}

// Equity against an independent range, allowing half a pot for ties.
export function showdown(deck,range) {
  const mass=vector(deck.scores.length);
  for (let h=0;h<handCount;h++) mass[deck.order[h]]+=range[h];
  let worse=0;
  for (let i=mass.length-1;i>=0;i--) {
    const tied=mass[i];
    mass[i]=worse+.5*tied;
    worse+=tied;
  }
  return Float64Array.from(deck.order,i=>mass[i]);
}
