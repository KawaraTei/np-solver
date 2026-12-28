import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { seats, responders } from "../viewer/strategy.js";
import { checkGrid, rankedSamples } from "./raise-grid.mjs";
import { seatOptions, seatStack } from "./seat-options.mjs";

const [input,output] = process.argv.slice(2);
if (!input) throw Error("node tools/seat-sizes.mjs <raises.json> [output.json]");
const {stack,reports} = JSON.parse(await readFile(input));
assert.equal(stack,seatStack);
const openers = seats.slice(0,-1);
assert.equal(new Set(reports.map(r=>r.opener)).size,reports.length);
const mbb = n => (n*1000).toFixed(2);

function study(kind) {
  const spots = [], seeds = new Set();
  for (const opener of openers) {
    const r = reports.find(x=>x.opener===opener);
    // No third player remains after an SB open.
    const model = r?.models.find(m=>m.kind===(opener==="SB" ? "direct" : kind));
    if (!output && !model?.alternate) continue;
    assert(model?.alternate,"Missing paired "+opener+" "+kind);
    seeds.add([model.chance.seed,model.alternate.seed].join("/"));
    assert.notEqual(model.chance.seed,model.alternate.seed);
    for (const defender of responders(opener)) {
      const standard = r.standard[defender];
      const samples = [model,model.alternate].map(m=>checkGrid(m.groups[defender],r.open,standard));
      spots.push({opener,defender,open:r.open,three:standard.three,samples,ranked:rankedSamples(...samples)});
    }
  }
  if (output) assert.equal(spots.length,15);
  assert(seeds.size <= 1);
  const results = seatOptions(spots);
  for (const {seat,action,rivals,choices} of results) {
    const best = choices[0];
    const info = best ? [best.rule,best.amounts.join("/"),mbb(best.worst),mbb(Math.max(...best.excess))] : ["no common total"];
    console.log(kind,seat,action,rivals.join("/"),"|",...info);
  }
  return {kind,seeds:[...seeds][0]?.split("/").map(Number),results};
}
if (!output) console.log("Preview includes only spots with both deal samples.");
console.log("model seat rule vs | choice totals worst(mbb) extra(mbb)");
const models = ["direct","field"].map(study);
if (output) {
  assert.deepEqual(models[0].seeds,models[1].seeds);
  await writeFile(output,JSON.stringify({stack,models},
    (_,v)=>typeof v==="number"? +v.toFixed(8):v)+"\n");
}
