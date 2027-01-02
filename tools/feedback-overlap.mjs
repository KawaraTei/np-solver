// Optional external validation. Do not copy individual chart rows into
// the exported summaries or use them when building continuation prices.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {classes} from "../viewer/river-cards.js";
import {comboCount,firstMix} from "../viewer/strategy.js";
import {actionTotals,rangeOverlap} from "./hand-groups.mjs";
import baseline from "../benchmarks/nl50-100.json" with {type:"json"};

const [root,observations,batch="models",...focus]=process.argv.slice(2);
if(!root || !observations) throw Error("node tools/feedback-overlap.mjs <folder> <measured charts.json>");
const {source,spots}=JSON.parse(await readFile(observations));
const {profiles,source:digest}=JSON.parse(await readFile(join(root,"pf",batch+".scores.json")));
const ref=JSON.parse(await readFile(join(root,"pf","reference.json")));
const longer=["control-long","repriced-long"].includes(batch);
if(longer) {
  const plan=JSON.parse(await readFile(join(root,batch+".json")));
  assert(plan.doubleIterations && plan.source===digest);
}
assert(focus.every(h=>classes.includes(h)) && new Set(focus).size===focus.length);
const compareRaises=["cross-turn","cross-river","first","policy","second"].includes(batch);
const responses=compareRaises ? JSON.parse(await readFile(join(root,"pf",batch+".responses.json"))) : null;
assert.deepEqual(source,baseline.source);
assert.equal(digest,baseline.revisions["BTN.SB.BB.joint"]);
assert.equal(digest,ref.source);
assert.deepEqual(ref.hands,classes);
if(compareRaises) {
  assert.equal(responses.source,digest);
  assert.deepEqual(responses.hands,classes);
}
const comparison={};
for(const spot of ["BTN","BTN-SB","BTN-BB"]) {
  const current=baseline.report.find(r=>r.spot===spot);
  comparison[spot]={};
  for(const [key,p] of Object.entries(profiles)){
    const node=p.nodes.find(n=>n.id===current.id);
    const {observed,model,scores,rows}=rangeOverlap(classes,spots[spot],i=>firstMix(node,i),spot);
    // The repeated baseline also runs twice as long. Only its external
    // observations should match the original 1,500-iteration report.
    if(key==="base") for(const [group,values] of Object.entries(longer ? {observed} : {observed,model,scores}))
      values.forEach((v,i)=>assert(Math.abs(v-current[group][i])<.000001,spot+" "+group));
    comparison[spot][key]={model,scores};
    if(spot==="BTN-BB") {
      if(focus.length) {
        comparison[spot][key].focusErrorCombos=1326*rows.filter(r=>focus.includes(r.h))
          .reduce((total,row)=>total+row.diff,0);
      }
      // The group is determined by the original solve, before using the
      // external chart. Each error is a fraction of all 1,326 combos.
      const error=[0,0];
      for(const [i,row] of rows.entries()) error[ref.reference.reach[0][i]>0?0:1]+=row.diff;
      assert(Math.abs(error[0]+error[1]+scores[0]-1)<.0001);
      comparison[spot][key].errorByReach=error;
      // Keep opposite mistakes on different hands separate. Extra calls
      // on one hand do not make up for missed calls on another hand.
      const totals=sign=>model.map((_,i)=>actionTotals(rows,i,sign).combos/1326);
      const excess=totals(1),shortfall=totals(-1);
      assert(Math.abs(excess.reduce((a,b)=>a+b)+scores[0]-1)<.0001);
      for(const [j,x] of excess.entries())
        assert(Math.abs(x-shortfall[j]-(model[j]-observed[j]))<1e-8);
      Object.assign(comparison[spot][key],{excess,shortfall});
      if(compareRaises) {
        // Grade disagreement only after the strategy is frozen. For a rare
        // 3-bet use the optimal BB reply to a 4-bet against this same BTN.
        assert.deepEqual(node.actions.map(a=>a.move),["Fold","Call","ThreeBet","Jam"]);
        const best=responses.replies[key].bestRaise;
        const mismatch={near:0,raiseBetter:0,otherBetter:0};
        for(const [i,{h,v,q}] of rows.entries()) {
          const [fold,call,raise,jam]=node.actions.map(a=>a.ev[i]);
          assert(Number.isFinite(best[i]) && best[i]>=raise-1e-5);
          const margin=Math.max(best[i],jam)-Math.max(fold,call);
          const bucket=Math.abs(margin)<=.05?"near":margin>0?"raiseBetter":"otherBetter";
          mismatch[bucket]+=Math.abs(v[2]-q[2])*comboCount(h);
        }
        assert(Math.abs(Object.values(mismatch).reduce((s,n)=>s+n,0)-1326*(excess[2]+shortfall[2]))<1e-6);
        comparison[spot][key].raiseMismatchCombos=mismatch;
      }
      if(batch==="river-repeat" || compareRaises) {
        // Contributions in units of the entire deck, so that differences
        // add up across all three parts of the hand matrix.
        const byShape={};
        for(const [shape,n] of [["pair",6],["suited",4],["offsuit",12]]) {
          const group=rows.filter(row=>comboCount(row.h)===n);
          byShape[shape]={
            error:group.reduce((total,row)=>total+row.diff,0),
            extraCalls:actionTotals(group,1,1).combos/1326,
            missedCalls:actionTotals(group,1,-1).combos/1326,
            extraRaises:actionTotals(group,2,1).combos/1326,
            missedRaises:actionTotals(group,2,-1).combos/1326
          };
        }
        for(const [name,total] of [["error",1-scores[0]],["extraCalls",excess[1]],["missedCalls",shortfall[1]],
          ["extraRaises",excess[2]],["missedRaises",shortfall[2]]])
          assert(Math.abs(Object.values(byShape).reduce((a,g)=>a+g[name],0)-total)<1e-6);
        comparison[spot][key].byShape=byShape;
      }
    }
    if(!key.startsWith("fit"))
      console.log(spot,key,scores.map(v=>v==null?"-":(100*v).toFixed(2)).join(" "));
  }
}
await writeFile(join(root,batch+".overlap.json"),JSON.stringify({source,digest,comparison,...(focus.length?{focus}:{})}));
