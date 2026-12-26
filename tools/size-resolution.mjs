import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { alternateSeed, contrastBets, sizingConfig } from "./size-config.mjs";

const [output,...files] = process.argv.slice(2);
if (!files.length) throw Error("node tools/size-resolution.mjs <output.json|-> <CO sizes reports...>");
const plan = JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
const { defenders } = plan.searches[0];
const base = await sizingConfig(1);
const fine = await sizingConfig(1,true);
const seeds = [base.chance.seed, alternateSeed];
const levels = ["screen","iterations","private","fine"];
const samples = new Map();
let common;
for (const path of files) {
  const {context,results} = JSON.parse(await readFile(path));
  const { chance, accuracy, ...shared } = context;
  common ??= shared;
  assert.deepEqual(shared,common,"Same opening, stack, rake and tree required");
  assert(shared.source === plan.opening && shared.stack === plan.stack && shared.algorithm === "direct-sizes-2");
  assert(shared.rake === base.rake && shared.cap === base.cap);
  const {seed, flops, publicFlops, ...board} = chance;
  assert(seeds.includes(seed));
  assert.deepEqual(board,{samples:base.chance.samples,turns:base.focus.turns});
  const level = publicFlops ? "fine" : flops === fine.chance.flops ? "private" :
    accuracy.rounds === fine.accuracy.rounds ? "iterations" : "screen";
  const cfg = level === "screen" ? base : fine;
  assert.equal(flops,["private","fine"].includes(level) ? fine.chance.flops : base.chance.flops);
  assert.equal(publicFlops, level === "fine" ? fine.focus.publicFlops : undefined);
  assert.deepEqual(accuracy,{...cfg.accuracy,postflop:cfg.focus.postflop});
  const key = seed + "/" + level;
  assert(!samples.has(key),"Duplicate "+key);
  const rows = {};
  for (const seat of defenders) {
    const match = results.filter(r => r.defender === seat && r.flat && !r.swapPosition);
    assert.equal(match.length,1);
    const points = contrastBets.map(three => {
      const hits = match[0].fixed.filter(p => p.three === three && p.four === 2*three);
      assert.equal(hits.length,1,"Missing matched totals for "+key+" "+seat);
      const {four,defenderEv,openerEv,rake,defenderSpread,openerSpread,initial,reply,afterFour} = hits[0];
      assert(Math.abs(defenderEv+openerEv+rake-shared.open-1.5) < 1e-6);
      return {three,four,defenderEv,openerEv,rake,defenderSpread,openerSpread,initial,reply,afterFour};
    });
    const difference = points[1].defenderEv - points[0].defenderEv;
    rows[seat] = {points,difference};
  }
  samples.set(key,{level,chance,accuracy,rows});
}
const ordered = [];
for (const seed of seeds) {
  const stages = levels.map(level => samples.get(seed+"/"+level));
  if (output !== "-") assert(stages.every(Boolean),"Four matched levels required for "+seed);
  for (const d of defenders) {
    const gaps = stages.map(stage => stage?.rows[d].difference);
    console.log(seed,d,"7.5 -> 11.5 (mbb)",...gaps.map(v => v == null ? "-" : (1000*v).toFixed(3)));
  }
  ordered.push(...stages);
}
if (output !== "-") await writeFile(output,JSON.stringify({common,samples:ordered},
  (_,v) => typeof v === "number" ? +v.toFixed(8) : v)+"\n");
