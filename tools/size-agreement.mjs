// Compare after choosing the sizes by EV. Never rank by agreement.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { comboCount, comparisonSpots, Library } from "../viewer/strategy.js";
import { probabilities } from "../viewer/raise-hands.js";
import { checkGrid, rankedSamples, gridDigest } from "./raise-grid.mjs";
import { actionTotals, handGroups, rangeOverlap } from "./hand-groups.mjs";
import { loadOpening } from "./size-config.mjs";

const [library,observations,amounts,out] = process.argv.slice(2);
if (!amounts) throw Error("node tools/size-agreement.mjs library observations.json raises.json [output.json]");
const read = async path => JSON.parse(await readFile(path));
const dir = join(library,"data");
const catalog = await read(join(dir,"index.json"));
const lib = new Library(catalog);
const {hands} = catalog;
const grid = await read(amounts);
const {stack,reports} = grid;
const {source,spots} = await read(observations);
assert(source.stack===stack && stack===100 && catalog.rake===source.rake && catalog.cap===source.cap);
assert(new Set(hands).size===169 && new Set(reports.map(r=>r.opener)).size===reports.length);
for (const report of reports) {
  const {standard} = await loadOpening(lib,dir,{...report,stack});
  assert.deepEqual(report.standard,standard,"Different standard sizes for "+report.opener);
}

function mix(p) {
  assert(p.hands?.[0].length===hands.length,"Rebuild the size report with --hands");
  return p.hands[0].map(cell=>{
    const probs = probabilities(cell);
    assert(probs,"A defender must be able to act with each hand");
    const [fold,call,raise,jam] = probs;
    const mass = fold+call+raise+jam;
    assert(Math.abs(mass-1)<.0001);
    return [fold/mass,call/mass,(raise+jam)/mass];
  });
}

const sum = xs => xs.reduce((a,b)=>a+b,0);
function measure(point,spot,base) {
  const v = mix(point);
  const {model,scores,rows} = rangeOverlap(hands,spots[spot],i=>v[i],spot);
  const change = sum(rows.map(({h,v},i)=>comboCount(h)*sum(v.map((p,k)=>Math.abs(p-base[i][k])))))/(2*1326);
  // Publish group aggregates from the computed strategy only.
  const groups = Object.fromEntries([...handGroups(rows)].map(([key,list])=>{
    const n = sum(list.map(r=>comboCount(r.h)));
    return [key,[1,2].map(k=>sum(list.map(r=>r.v[k]*comboCount(r.h)))/n)];
  }));
  const [extraFold,extraCall,missingRaise]=[1,1,-1].map((sign,i)=>actionTotals(rows,i,sign).combos);
  const gaps={extraFold,extraCall,missingRaise};
  for (const v of Object.values(gaps)) assert(v>=0 && v<=1326*(1-scores[0]+.0001));
  return {three:point.three,four:point.four,model,scores,change,groups,gaps};
}

const cases = [];
const pct = n => n==null ? "—" : (n*100).toFixed(1);
console.log("Overlap, call Dice, raise Dice (%) for standard, new 4B, both. Last column is change from the standard (TV).");
const decisions = comparisonSpots.filter(s=>s.includes("-"));
for (const spot of decisions) {
  const [opener,defender] = spot.split("-");
  const study = reports.find(r=>r.opener===opener);
  if (!out && !study) continue;
  assert(study,"Missing size study for "+spot);
  const base = study.standard[defender];
  for (const {kind,chance,groups,alternate} of study.models) {
    if (!out && !alternate) continue;
    assert(alternate && Number.isInteger(alternate.seed) && alternate.seed!==chance.seed &&
      chance.seed===catalog.chance.seed,"Missing paired sample for "+spot+" "+kind);
    assert(!cases.some(c=>c.spot===spot && c.kind===kind));
    const grids = [groups,alternate.groups].map(g=>checkGrid(g[defender],study.open,base));
    const ranking = rankedSamples(...grids);
    const reply = ranking.find(r=>r.three===base.three);
    const samples = grids.map(({fixed,baseline},i)=>{
      const solve = pair=>fixed.find(p=>p.three===pair.three && p.four===pair.four);
      const original = mix(fixed[baseline]);
      const [standard,answer,both] = [fixed[baseline],solve(reply),solve(ranking[0])].map(p=>measure(p,spot,original));
      assert(standard.change===0 && answer.three===standard.three);
      const seed = i ? alternate.seed : chance.seed;
      const show = v=>[0,2,3].map(j=>pct(v.scores[j])).join("/");
      console.log(spot,kind,seed,show(standard),show(answer),show(both),pct(both.change));
      return {seed,standard,answer,both};
    });
    cases.push({spot,kind,digest:study.digest,open:study.open,samples});
  }
  if (out) {
    const kinds = opener==="SB" ? ["direct"] : ["direct","field"];
    for (const kind of kinds)
      assert(cases.some(c=>c.spot===spot && c.kind===kind),"Missing paired study for "+spot+" "+kind);
  }
}
assert(cases.length>0);
if (out) await writeFile(out,JSON.stringify({source,grid:gridDigest(grid),cases},
  (_,v)=>typeof v==="number"?+v.toFixed(7):v)+"\n");
