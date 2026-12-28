// Compare the two menus on the same solved games. Score the old and new
// choices against the *expanded* menu: the old maximum loss has a different
// benchmark and can be smaller even after a useful amount has been added.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkGrid, rankedSamples } from "./raise-grid.mjs";
import { searchWindows } from "./size-config.mjs";

const [folder,input,output] = process.argv.slice(2);
const partial=output==="--partial";
if (!input) throw Error("node tools/size-spacing.mjs <plans-folder> <raises.json> [output.json|--partial]");
const {stack,reports} = JSON.parse(await readFile(input));
const pair = p => p.three+"→"+p.four;
const mbb = v => (1000*v).toFixed(2);
const tenth = n => Math.round(n*10 + 1e-10)/10;
const checked = new Set();
const rows = [];
console.log("spot model | options | original vs refined | max loss on refined menu (mbb) | best by sample | centre | -0.5 / +0.5 vs centre (mbb by sample)");
for (const op of Object.keys(searchWindows)) {
  const report = reports.find(r=>r.opener===op);
  if (!report && partial) continue;
  assert(report,"Missing "+op);
  const {models,standard,open} = report;
  const direct = models.find(m=>m.kind==="direct");
  for (const model of models) {
    const {kind,alternate} = model;
    assert(alternate && alternate.seed!==model.chance.seed);
    const base = op==="CO" && kind==="fine" ? "fine" : kind.startsWith("field") ? "field" : "direct";
    const plan = JSON.parse(await readFile(join(folder,op+"-extra-"+base+".json")));
    assert(plan.stack===stack && plan.opening===report.source);
    for (const {defenders,threeBets,fourFactors,addMinimum} of plan.searches) {
      assert(defenders.length===1 && addMinimum);
      const [seat]=defenders;
      const both = [model,alternate].map(m=>checkGrid(m.groups[seat],open,standard[seat]));
      for (const three of threeBets) {
        const fours = [tenth(2*three-open),...fourFactors.map(f=>tenth(three*f))];
        assert.deepEqual(both[0].fixed.filter(p=>p.three===three).map(p=>p.four),fours,
          "Missing or mixed 4-bet menu for "+op+"-"+seat+" "+kind+" "+three);
      }
      const old = both.map(g=>checkGrid(g.fixed.filter(p=>!threeBets.includes(p.three)),open,standard[seat]));
      const [before] = rankedSamples(...old);
      const centre = searchWindows[op][seat];
      if (kind===centre.kind) {
        assert.equal(before.three,centre.three,"Original selection differs for "+op+"-"+seat);
        checked.add(op+"-"+seat);
      }
      const full = rankedSamples(...both);
      const [after] = full;
      const same = full.find(p=>p.three===before.three);
      assert.equal(same.four,before.four);
      assert(after.defenderLoss<=same.defenderLoss);
      // CO's finer heads-up study also tested larger 3-bets. Re-rank on
      // exactly the short study's pairs, retaining its specific 4-bets.
      let matched;
      if (kind==="fine") {
        assert(direct && direct.alternate);
        const common = both.map((g,i)=>{
          const ref = i ? direct.alternate : direct;
          assert.equal(i ? alternate.seed : model.chance.seed,i ? ref.seed : ref.chance.seed);
          const menu = ref.groups[seat].map(pair);
          const keys = new Set(menu);
          const subset = g.fixed.filter(p=>keys.has(pair(p)));
          assert.deepEqual(subset.map(pair),menu,"Missing matched amounts for "+op+"-"+seat);
          return checkGrid(subset,open,standard[seat]);
        });
        const [selected] = rankedSamples(...common);
        matched = {pairs:common[0].fixed.length,selected};
        console.log(op+"-"+seat,"fine on direct menu",matched.pairs,pair(selected),
          "max loss (mbb)",mbb(selected.defenderLoss));
      }
      const samples = both.map((g,i)=>{
        const choices = new Map(g.picks.map(j=>[g.fixed[j].three,g.fixed[j]]));
        for (let t=centre.min;t<=centre.max;t+=0.5) assert(choices.has(t),"Missing "+op+"-"+seat+" "+t);
        const adjacent = [-0.5,0,0.5].map(offset=>{
          const p=choices.get(centre.three+offset);
          return {three:p.three,four:p.four,delta:p.defenderEv-choices.get(centre.three).defenderEv,
            spread:p.defenderSpread};
        });
        const best = g.fixed[g.selected];
        const selected = g.fixed.find(p=>p.three===after.three && p.four===after.four);
        const original = g.fixed[g.baseline];
        return {seed:i?alternate.seed:model.chance.seed,adjacent,best:[best.three,best.four],
          // The selected 4-bet may differ from the optimal reply for this seed.
          // Use the actual pair for the comparison with the standard pair.
          vsStandard:{defender:selected.defenderEv-original.defenderEv,opener:selected.openerEv-original.openerEv}};
      });
      const margins=samples.map(s=>[0,2].map(i=>mbb(s.adjacent[i].delta)).join("/"));
      rows.push({opener:op,defender:seat,open,kind,primary:model===models[0],source:report.source,
        standard:standard[seat],centre,oldCount:old[0].picks.length,newCount:full.length,
        previous:same,selected:after,matched,samples});
      console.log(op+"-"+seat,kind,"|",old[0].picks.length+"→"+full.length,"|",pair(before),pair(after),
        "|",mbb(same.defenderLoss),mbb(after.defenderLoss),"|",both.map(g=>pair(g.fixed[g.selected])).join("/"),
        "|",centre.three,"|",...margins);
    }
  }
}
if (!partial) {
  assert.equal(checked.size,15,"Every seat pair requires a matched estimate");
  const primary=rows.filter(r=>r.primary);
  assert(primary.length===15 && new Set(primary.map(r=>r.opener+"-"+r.defender)).size===15);
  if (output) await writeFile(output,JSON.stringify({stack,rows},(_,v)=>typeof v==="number"?+v.toFixed(8):v)+"\n");
}
