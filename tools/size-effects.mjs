import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { checkGrid, rankPairs, rankedSamples, sharedChoices } from "./raise-grid.mjs";
import { contrastBets } from "./size-config.mjs";

const [input, output] = process.argv.slice(2);
if (!input) throw Error("node tools/size-effects.mjs <raises.json> [output.json]");
const { stack, reports } = JSON.parse(await readFile(input));
const plan = JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
assert.equal(stack,plan.stack);
const { threeBets, fourFactors, defenders } = plan.searches[0];
const openers = ["UTG","HJ","CO"];
const tenth = n => Math.round(n * 10 + 1e-10) / 10;

// The same restrictions apply to *every* seat, including the blinds.
// Ignore position-specific examples but require all common cells.
function restrict(rows,open,standard) {
  const checked = checkGrid(rows,open,standard);
  const fixed = [];
  for (const three of threeBets) {
    const fours = [tenth(2 * three - open),...fourFactors.map(k => tenth(three * k))];
    for (const four of new Set(fours)) {
      const p = checked.fixed.find(r => r.three === three && r.four === four);
      assert(p,"Missing common size "+three+"/"+four);
      fixed.push(p);
    }
  }
  return {fixed,...rankPairs(fixed)};
}

function contrast(g) {
  function difference(rule) {
    const point = t => {
      const p = rule === "fixed" ? g.fixed.find(x => x.three === t && x.four === 2*t)
        : g.picks.map(i => g.fixed[i]).find(x => x.three === t);
      assert(p);
      return p;
    };
    const [small,large] = contrastBets.map(point);
    return {difference:large.defenderEv-small.defenderEv, four:[small.four,large.four],
      last3:[small.defenderSpread,large.defenderSpread]};
  }
  return {twice:difference("fixed"),preferred:difference("preferred")};
}

const cases = [];
for (const opener of openers) {
  const source = reports.find(r => r.opener === opener);
  if (!source && !output) continue;
  assert(source,"Missing "+opener);
  const { open, standard, models } = source;
  if (output) assert.deepEqual(models.filter(m=>m.kind !== "fine").map(m=>m.kind).sort(),["direct","field"]);
  const seeds = new Set();
  for (const {kind,chance,groups,alternate} of models) {
    if (!alternate && !output) continue;
    assert(alternate && alternate.seed !== chance.seed,"Two samples required for "+opener+" "+kind);
    seeds.add([chance.seed,alternate.seed].join("/"));
    const seats = {};
    for (const d of defenders) {
      const a = restrict(groups[d],open,standard[d]);
      const b = restrict(alternate.groups[d],open,standard[d]);
      const choices = rankedSamples(a,b);
      seats[d] = { standard:standard[d], choices, samples:[contrast(a),contrast(b)] };
    }

    // One amount for all three responders, still allowing the opener
    // a different 4-bet vs each seat. Regret is always within a seat.
    // Break ties by the sum of the three seat-wise worst cases.
    const menus = defenders.map(d => seats[d].choices.map(({three,defenderLoss}) =>
      ({rule:three,amount:three,losses:[defenderLoss]})));
    const named = list => Object.fromEntries(defenders.map((d,i)=>[d,list[i]]));
    const common = sharedChoices(menus).map(({rule,worst,sum,bySpot,excess}) =>
      ({three:rule,worst,sum,bySeat:named(bySpot),excess:named(excess)}));
    assert.equal(common.length,threeBets.length);
    const result = {opener,open,kind,seeds:[chance.seed,alternate.seed],seats,common};
    cases.push(result);
    console.log(opener,kind,"same 3B",common[0].three,"worst gap (mbb)",(1000*common[0].worst).toFixed(2));
    for (const [seat,{choices,samples}] of Object.entries(seats)) {
      const pair = choices[0];
      const change = k => samples.map(s => (1000*s[k].difference).toFixed(2)).join("/");
      console.log(seat,pair.three,pair.four,contrastBets.join(" -> ")+" (mbb)",change("twice"),change("preferred"));
    }
  }
  assert(seeds.size <= 1,"Unmatched samples for "+opener);
}
if (output) {
  assert.equal(cases.filter(c => c.kind !== "fine").length,openers.length*2);
  await writeFile(output,JSON.stringify({stack,threeBets,fourFactors,includeMinimum:true,cases},
    (_,v) => typeof v === "number" ? +v.toFixed(8) : v)+"\n");
}
