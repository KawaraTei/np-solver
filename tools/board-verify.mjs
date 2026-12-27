// Re-solve a real river with the browser engine, independently evaluating
// hands, arrival weights, rake, chip rounding and actions in JavaScript.
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { formatRange } from "../viewer/river-cards.js";
import { solveRiver } from "../viewer/river-solver.js";

const [folder, id, flop = "0", turn = "0"] = process.argv.slice(2);
if (!folder || !id) throw Error("node tools/board-verify.mjs <results> a-high [flop branch] [turn branch]");
const unpack = async name => JSON.parse(gunzipSync(await readFile(join(folder,id,name+".json.gz"))));
const parent = await unpack("f-"+flop);
const start = parent.result.continuations[Number(turn)];
const river = await unpack("f-"+flop+"-"+turn);
const {result:r, limits, board, pot, stack} = river;
assert.equal(parent.source,river.source);
assert.equal(parent.key,river.parent);
assert.equal(start.pot,pot);
assert.equal(start.stack,stack);
const [oop,ip] = r.combos.map((ids,s) => {
  const w = start.ranges[s], max = Math.max(...ids.map(i=>w[i]));
  const weights = new Float64Array(w.length);
  for (const k of ids) weights[k] = w[k] / max;
  return formatRange(weights);
});
const js = solveRiver({oop,ip,pot:+pot.toFixed(2),stack:+stack.toFixed(2),board:board.join(" "), rake:limits.rake,cap:limits.cap,
  ...limits.menu,target:0,iterations:r.iterations});
const diff = (x,y) => Math.abs(x-y);
assert.equal(js.nodes.length,r.nodes.length);
let maxRateDelta=0, reachWeighted=0;
for (const [i,node] of r.nodes.entries()) {
  const other = js.nodes[i];
  assert.equal(other.actor,node.actor);
  assert.equal(other.actions.length,node.actions.length);
  for (const [a,action] of node.actions.entries()) {
    const {move,to,next,frequency} = other.actions[a];
    assert.deepEqual([move,to,next],[action.move,action.to,action.next]);
    maxRateDelta = Math.max(maxRateDelta,diff(frequency,action.frequency));
    reachWeighted = Math.max(reachWeighted,
      diff(frequency*other.probability,action.frequency*node.reach));
  }
}
const evDelta=r.ev.map((x,s)=>diff(x,js.status.ev[s]));
console.log({id,flop,turn,pot,iterations:r.iterations,nodes:r.nodes.length,
  evDelta, maxRateDelta, reachWeighted, nativeGap:r.gain[0]+r.gain[1], browserGap:js.status.gap});
// Different summation orders and text rounding can change the DCFR path.
// Compare value and action reach, not the raw mix on vanishing branches.
assert(Math.max(...evDelta) < pot * .001);
assert(reachWeighted < .005);
