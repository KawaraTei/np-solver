import { DrawDeck, category, high, drawCount, combinations, handCount as H, showdown, vector } from "./td-cards.js";

export function total(a) {
  let sum=0;
  for (let i=0;i<a.length;i++) sum+=a[i];
  return sum;
}
export function normalize(a) {
  const sum=total(a);
  if (!(sum>0)) throw Error("この経路に該当する手札がありません");
  for (let i=0;i<a.length;i++) a[i]/=sum;
  return a;
}
export function aggregate(range,group,n) {
  const out=vector(n);
  for (let i=0;i<range.length;i++) out[group[i]]+=range[i];
  return out;
}

// Project to a showdown distribution under a fixed draw policy. A card
// discarded in a previous round is forgotten. The current five never are.
function project(deck,policy,range,r) {
  while (r>0) range=deck.advance(range,policy[r--].best);
  return range;
}

// A common reference for comparing holds. Start against random five cards,
// let the opponent draw three times, then update against that distribution.
// These passes choose *which* cards to keep at each count, not how many.
function reference(deck) {
  const policy=[];
  let range=deck.uniform;
  for (let pass=0;pass<3;pass++) {
    const value=showdown(deck,range);
    policy[0]={value};
    for (let r=1;r<=3;r++) policy[r]=deck.optimize(policy[r-1].value);
    if (pass<2) range=project(deck,policy,deck.uniform,3);
  }
  const base=[,,,deck.uniform];
  for (let r=3;r>0;r--) base[r-1]=deck.advance(base[r],policy[r].best);
  return {policy,base};
}

// Separate made sevens and eights, then subdivide by competing holds.
// Grow a deterministic variance tree. A tempting second choice matters
// more than the exact value of an obviously losing draw.
function handGroups(deck,policy,ranges,limit) {
  const {best,power,value}=policy, rows=[];
  const weights=vector(H);
  for (let h=0;h<H;h++) {
    const made=deck.order[h];
    const key=made<18 ? made : 18+drawCount[best[h]];
    (rows[key]??=[]).push(h);
    weights[h]=ranges[0][h]+ranges[1][h]+.02*deck.uniform[h];
  }
  function feature(h,d) {
    return d===6 ? value[h] : Math.max(value[h]-.15,power[d*H+h]);
  }
  function block(hands) {
    let w=0;
    const sx=vector(7), ss=vector(7);
    for (const h of hands) {
      const p=weights[h];
      w+=p;
      for (let d=0;d<7;d++) {
        const x=feature(h,d);
        sx[d]+=x*p;
        ss[d]+=x*x*p;
      }
    }
    let spread=0, axis=-1, at=0;
    for (let d=0;d<7;d++) {
      const variance=(ss[d]-sx[d]*sx[d]/w)*(d===6?2:1)/Math.sqrt(w);
      if (variance>spread) { spread=variance; axis=d; at=sx[d]/w; }
    }
    return {hands,spread,axis,at};
  }
  const blocks=rows.filter(Boolean).map(block);
  while (blocks.length<limit) {
    let next=0;
    for (let i=1;i<blocks.length;i++) if (blocks[i].spread>blocks[next].spread) next=i;
    const {hands,spread,axis,at}=blocks[next];
    if (spread<1e-12) break;
    const a=[], b=[];
    for (const h of hands) (feature(h,axis)<at ? a : b).push(h);
    if (!a.length || !b.length) { blocks[next].spread=0; continue; }
    blocks[next]=block(a);
    blocks.push(block(b));
  }
  const group=new Uint16Array(H);
  blocks.forEach(({hands},i)=>{ for (const h of hands) group[h]=i; });
  return {group,n:blocks.length};
}

// In the lookahead betting round only, merge similar showdown prospects.
// At a showdown they are ordered, so there is no pairwise matrix to visit.
function nextGroups(deck,policy,r,resolution) {
  const {value,best}=policy[r], key=new Uint16Array(H);
  for (let h=0;h<H;h++) {
    if (deck.order[h]<(r ? 4 : 18)) key[h]=deck.order[h];
    else {
      const draw=r ? Math.min(2,drawCount[best[h]]) : 0;
      key[h]=18+draw*(resolution+1)+Math.floor((1-value[h])*resolution);
    }
  }
  const ids=new Map(Array.from(Uint16Array.from(new Set(key)).sort(),(v,i)=>[v,i]));
  const n=ids.size, group=Uint16Array.from(key,k=>ids.get(k));
  return {n,group};
}

// For each partial hand, store the histogram of its completions in the
// next abstraction. Shared by both seats and all bets in this round.
function histograms(deck,next) {
  const {n,group}=next, {partialWeight,weight,sub}=deck;
  const out=vector(n*partialWeight.length);
  for (let h=0,off=0;h<H;h++,off+=31)
    for (let k=0;k<31;k++) out[sub[off+k]*n+group[h]]+=weight[h];
  for (let i=0;i<partialWeight.length;i++)
    for (let j=i*n;j<(i+1)*n;j++) out[j]/=partialWeight[i];
  return out;
}

// Chance from the current groups to the next groups. Accumulate the
// inclusion/exclusion coefficients before multiplying by the histograms.
// The two players can have different distributions within the same group.
function transitions(deck,policy,current,next,hist,range,reach) {
  const {group,n}=current, m=next.n, {sub}=deck;
  const matrix=Array.from({length:6},()=>vector(n*m));
  const order=Array.from({length:n},()=>[]);
  for (let h=0;h<H;h++) if (range[h]) order[group[h]].push(h);
  const coef=vector(deck.partialWeight.length), used=[];
  const marked=new Uint8Array(coef.length);
  for (let b=0;b<n;b++) {
    const start=b*m;
    for (let d=0;d<=5;d++) {
      const t=matrix[d];
      for (const h of order[b]) {
        const k=policy.keep[d*H+h], w=range[h]/reach[b]/combinations[d];
        t[start+next.group[h]]+=d&1 ? -w : w;
        for (let j=k;j<31;j=(j+1)|k) {
          const idx=sub[h*31+j];
          if (!marked[idx]) { used.push(idx); marked[idx]=1; }
          coef[idx]+=((d-drawCount[j])&1) ? -w : w;
        }
      }
      for (const i of used) {
        const w=coef[i], offset=i*m;
        for (let j=0;j<m;j++) t[start+j]+=w*hist[offset+j];
        coef[i]=marked[i]=0;
      }
      used.length=0;
      for (let j=start;j<start+m;j++) if (t[j]<0) t[j]=0;
    }
  }
  return matrix;
}

export class TripleDrawModel {
  constructor() {
    this.deck=new DrawDeck();
    const {policy,base}=reference(this.deck);
    this.policy=policy;
    this.base=base;
    this.coarse=new Map();
    this.low=[7,8,9].map(rank=>{
      const flags=Uint8Array.from(this.deck.score,s=>!category(s) && high(s)<=rank);
      return {flags,sums:this.deck.sums(flags)};
    });
  }

  // Rebuild after each observed pair of draws. Retain complete suit orbits
  // along the selected path instead of replacing them with bucket averages.
  groups(r,resolution) {
    const key=r+"/"+resolution;
    if (!this.coarse.has(key))
      this.coarse.set(key,nextGroups(this.deck,this.policy,r,resolution));
    return this.coarse.get(key);
  }

  round(r,ranges,settings,compact=false) {
    const deck=this.deck, policy=this.policy[r];
    const current=compact ? this.groups(r,settings.resolution) :
      r ? handGroups(deck,policy,ranges,settings.groups) : {group:deck.order,n:deck.scores.length};
    const reach=ranges.map(a=>aggregate(a,current.group,current.n));
    const result={...current,r,reach,policy};
    if (r) {
      const next=this.groups(r-1,settings.resolution);
      const hist=histograms(deck,next);
      const chance=[transitions(deck,policy,current,next,hist,ranges[0],reach[0])];
      chance.push(ranges[0]===ranges[1] ? chance[0] :
        transitions(deck,policy,current,next,hist,ranges[1],reach[1]));
      Object.assign(result,{next,hist,chance});
    }
    return result;
  }

  // Evaluate every possible keep for the selected five cards against
  // the same continuation as the group strategy, without bucketing them.
  holds(round,h,continuation) {
    const {hist,next,policy}=round;
    const hits=this.low.map(({flags,sums})=>this.deck.expectation(h,sums,flags[h]));
    const ev=vector(32);
    for (let k=0;k<32;k++) {
      const d=drawCount[k], v=continuation[d];
      let sum=d&1 ? -v[next.group[h]] : v[next.group[h]];
      for (let j=k;j<31;j=(j+1)|k) {
        const off=this.deck.sub[h*31+j]*next.n;
        let x=0;
        for (let i=0;i<next.n;i++) x+=hist[off+i]*v[i];
        sum+=((d-drawCount[j])&1) ? -x : x;
      }
      ev[k]=sum/combinations[d];
    }
    return Array.from(ev,(v,k)=>({k,d:drawCount[k],ev:v,
      used:policy.keep[drawCount[k]*H+h]===k, low:hits.map(a=>a[k])}));
  }
}
