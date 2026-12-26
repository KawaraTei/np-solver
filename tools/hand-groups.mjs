import assert from "node:assert/strict";
import { comboCount } from "../viewer/strategy.js";

// Compare F/C/R on the original 1,326 combinations. Keep the two
// action-specific Dice scores separate from overall agreement on folds.
export function rangeOverlap(hands,reference,prediction,spot) {
  assert(reference && hands.length===169 && Object.keys(reference).length===hands.length,"Missing reference "+spot);
  const sum = xs => xs.reduce((s,x)=>s+x,0);
  const observed = [0,0,0], model = [0,0,0], shared = [0,0,0];
  const rows = hands.map((h,i)=>{
    const q = reference[h], v = prediction(i);
    for (const mix of [q,v]) assert(mix?.length===3 && mix.every(p=>Number.isFinite(p) && p>=0 && p<=1) &&
      Math.abs(sum(mix)-1) < .0001,"Invalid range "+spot+" "+h);
    const w = comboCount(h)/1326;
    let diff = 0;
    for (let k=0; k<3; ++k) {
      observed[k] += w*q[k];
      model[k] += w*v[k];
      shared[k] += w*Math.min(q[k],v[k]);
      diff += w*Math.abs(v[k]-q[k])/2;
    }
    return {h,v,q,diff};
  });
  const dice = keys => {
    const mass = sum(keys.map(k=>observed[k]+model[k]));
    return mass>1e-8 ? 2*sum(keys.map(k=>shared[k]))/mass : null;
  };
  const overlap = sum(shared);
  assert(Math.abs(1-overlap-sum(rows.map(r=>r.diff))) < .0001);
  return {observed,model,rows,scores:[overlap,dice([1,2]),dice([1]),dice([2])]};
}

// Fixed, disjoint groups for examining the composition of a range. Do
// not use the solver's action or the reference to decide group membership.
export function handGroups(rows) {
  const groups = {
    "22–66": /^(22|33|44|55|66)$/,
    "77–JJ": /^(77|88|99|TT|JJ)$/,
    "QQ+ / AK": /^(AA|KK|QQ|AK[so])$/,
    "A2s–A5s": /^A[2-5]s$/,
    "A2o–A8o": /^A[2-8]o$/,
    "54s–T9s": /^(54|65|76|87|98|T9)s$/,
    "54o–T9o": /^(54|65|76|87|98|T9)o$/,
    "KQ,KJ,KT,QJ,QT,JT (o)": /^(K[QJT]|Q[JT]|JT)o$/
  };
  const byName = new Map([...Object.keys(groups), "other"].map(name => [name, []]));
  for (const row of rows) {
    const matches = Object.keys(groups).filter(name => groups[name].test(row.h));
    assert(matches.length <= 1, "Overlapping groups");
    byName.get(matches[0] ?? "other").push(row);
  }
  return byName;
}
