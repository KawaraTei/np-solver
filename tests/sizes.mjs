import assert from "node:assert/strict";
import { rankPairs, compareSamples, rankedSamples, sharedChoices } from "../tools/raise-grid.mjs";
import { fourBetAt } from "../viewer/sizes.js";
import { probabilities } from "../viewer/raise-hands.js";

// Same six cells, deliberately different score origins across samples.
// One chooses 7.5, the other 11.5. The smallest worst gap is at 9.5.
function sample(defender, opener) {
  const fixed = defender.map((defenderEv,i) => {
    const three = 7.5 + Math.floor(i/2)*2;
    return {three,four:2*three+(i%2)*2,defenderEv,openerEv:opener[i]};
  });
  return {fixed,...rankPairs(fixed)};
}
const a = sample([100,90,98,96,70,69],[110,109,120,117,112,108]);
const b = sample([569,570,596,597,600,590],[9,10,8,10,10,9]);
assert.equal(a.selected,0);
assert.equal(b.selected,4);
const got = compareSamples(a,b);
assert.deepEqual(got,{three:9.5, four:19, defenderLoss:3, openerLoss:2,
  losses:[2,0,3,0], alternate:[11.5,23]});
const reversed = compareSamples(b,a);
assert.deepEqual([reversed.three,reversed.four,reversed.defenderLoss],[9.5,19,3]);
assert.throws(() => compareSamples(a,{...b,fixed:b.fixed.slice(1)}),/Matched/);
const single = {...a,baseline:3};
const group = {...single,ranked:rankedSamples(a,b),second:{...b,baseline:3}};
assert.deepEqual(fourBetAt(group,9.5),{three:9.5,four:19,maxLoss:2,
  samples:[{best:19,loss:0,delta:3},{best:21,loss:2,delta:-2}]});
assert.equal(fourBetAt(group,11.5).four,23);
assert.equal(fourBetAt(single,11.5).samples[0].delta,null);
assert.equal(fourBetAt(single,11.5,[11.5,25]).samples[0].delta,4);
assert.throws(()=>fourBetAt(single,11.5,[11.5,27]),/Missing reference/);
assert.equal(fourBetAt(group,10),undefined);
const menu = rows => rows.map(([rule,...losses])=>({rule,amount:rule,losses}));
const left = menu([[7,0,1],[9,3,4],[11,7,5]]);
const right = menu([[9,3,2],[11,0,1]]);
const shared = sharedChoices([left,right]);
assert.deepEqual(shared.map(x=>x.rule),[9,11]);
assert.deepEqual(shared[0].bySpot,[4,3]);
assert.deepEqual(shared[0].excess,[3,2]);
assert.deepEqual(sharedChoices([left.slice(1),right],[left,right])[0].excess,[3,2]);
assert.deepEqual(sharedChoices([left,menu([[10,1,0]])]),[]);
assert.equal(probabilities(-1),null);
assert.deepEqual(probabilities(2),[0,0,1,0]);
assert.deepEqual(probabilities([0,18055,81944,1]),[0,.18055,.81944,.00001]);
console.log("Sizing sensitivity checks passed.");
