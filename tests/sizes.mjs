import assert from "node:assert/strict";
import { rankPairs, compareSamples } from "../tools/raise-grid.mjs";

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
console.log("Sizing sensitivity checks passed.");
