import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { seats, responders } from "../viewer/strategy.js";
import { checkGrid, rankedSamples, sharedChoices } from "./raise-grid.mjs";

const [input,output] = process.argv.slice(2);
if (!input) throw Error("node tools/seat-sizes.mjs <raises.json> [output.json]");
const {stack,reports} = JSON.parse(await readFile(input));
const grid = JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
const factors = grid.searches[0].fourFactors;
assert.equal(stack,grid.stack);
const openers = seats.slice(0,-1);
assert.equal(new Set(reports.map(r=>r.opener)).size,reports.length);
const tenth = n => Math.round(10*n + 1e-10)/10;
const mbb = n => (n*1000).toFixed(2);

function replyOptions(samples,open,three) {
  const rows = samples.map(g=>g.fixed.filter(p=>p.three===three));
  const best = rows.map(list=>Math.max(...list.map(p=>p.openerEv)));
  const totals = rows[0].map(({four},i)=>({rule:four,amount:four,
    losses:rows.map((list,k)=>best[k]-list[i].openerEv)}));
  const relative = ["min",...factors].map(rule=>{
    const amount = tenth(rule==="min" ? 2*three-open : rule*three);
    const option = totals.find(x=>x.amount===amount);
    assert(option,"Missing fixed 4-bet at "+open+" / "+three+" / "+amount);
    return {...option,rule};
  });
  return {totals,relative};
}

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
      const raises = rankedSamples(...samples).map(({three,losses})=>({rule:three,amount:three,losses}));
      spots.push({opener,defender,raises,standard,...replyOptions(samples,r.open,standard.three)});
    }
  }
  if (output) assert.equal(spots.length,15);
  assert(seeds.size <= 1);
  const results = [];
  function add(seat,action,group) {
    const third = action==="3bet";
    const rivals = group.map(s=>third?s.opener:s.defender);
    // The unrestricted response also includes the non-grid published sizes.
    const all = group.map(s=>third?s.raises:s.totals);
    const choices = sharedChoices(action==="4bet-rule" ? group.map(s=>s.relative) : all,all);
    const best = choices[0];
    const info = best ? [best.rule,best.amounts.join("/"),mbb(best.worst),mbb(Math.max(...best.excess))] : ["no common total"];
    console.log(kind,seat,action,rivals.join("/"),"|",...info);
    results.push({seat,action,rivals,...(!third && {facing:group.map(s=>s.standard.three)}),choices});
  }
  for (const seat of seats) {
    const three = spots.filter(s=>s.defender===seat);
    if (three.length) add(seat,"3bet",three);
    if (seat==="BB" && three.length>1) add(seat,"3bet",three.filter(s=>s.opener!=="SB"));
    const four = spots.filter(s=>s.opener===seat);
    if (four.length) {
      add(seat,"4bet",four);
      add(seat,"4bet-rule",four);
    }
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
