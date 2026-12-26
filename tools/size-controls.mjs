import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const [action, root, out] = process.argv.slice(2);
const defenders = ["BTN","SB","BB"];
const threeBets = [7.5,11.5];
const files = ["nl50","free"];
if (!["prepare", "report"].includes(action) || !root)
  throw Error("node tools/size-controls.mjs <prepare|report> <folder> [output.json]");
if (action === "prepare") {
  await mkdir(root,{recursive:true});
  const cfg = JSON.parse(await readFile(new URL("../config/nl50.json", import.meta.url)));
  cfg.workers = 3;
  cfg.chance.flops = 8;
  cfg.accuracy.rounds = 7;
  cfg.accuracy.preflop = 750;
  cfg.focus = {stack:100,turns:3,postflop:180};
  Object.assign(cfg.threeWay.accuracy, { rounds:7, warmup:240, preflop:950, sampleSteps:120, batch:384, draws:1024 });
  await writeFile(join(root,"solver.json"),JSON.stringify(cfg,null,2)+"\n");
  for (const name of files) {
    const searches = [];
    for (const flat of [true,false])
    for (const swapPosition of [false,true])
      searches.push({defenders, threeBets, fourFactors:[2], flat, swapPosition});
    const plan = {stack:100, opening:"CO.field", noRake:name === "free", searches};
    await writeFile(join(root,name+".json"),JSON.stringify(plan,null,2)+"\n");
  }
  process.exit(0);
}
const reports = await Promise.all(files.map(async name => JSON.parse(await readFile(join(root,name+"-results.json")))));
const { rake, cap, ...reference } = reports[0].context;
assert.equal(rake,.05);
assert.equal(cap,4);
assert(reference.source === "CO.field" && reference.stack === 100 && reference.open === 2.3 && !reference.field);
const rows = [];
const fmt = x => x.toFixed(5).padStart(9);
console.log("Seat order flat   NL50 EVΔ    no rakeΔ     effect   NL50 rakeΔ     CO EVΔ");
for (const defender of defenders)
for (const swapPosition of [false,true])
for (const flat of [true,false]) {
  const pair = reports.map(({context,results},i) => {
    const {rake:r,cap:c,...rest} = context;
    assert.deepEqual(rest,reference);
    assert.equal(r, i ? 0 : rake);
    assert.equal(c, i ? 0 : cap);
    const matches = results.filter(v => v.defender === defender && v.swapPosition === swapPosition && v.flat === flat);
    assert.equal(matches.length,1);
    const points = threeBets.map(t => matches[0].fixed.find(p => p.three === t && p.four === 2*t));
    for (const p of points) {
      assert(p && Math.abs(p.defenderEv + p.openerEv + p.rake - 3.8) < 1e-6);
      if (i) assert(Math.abs(p.rake) < 1e-6);
      if (!flat) assert.equal(p.initial[1],0);
    }
    const diff = k => points[1][k] - points[0][k];
    return {points, delta:diff("defenderEv"), opener:diff("openerEv"), paid:diff("rake")};
  });
  const [nl50,free] = pair;
  const effect = nl50.delta - free.delta;
  const ip = (defender === "BTN") !== swapPosition;
  const row = {defender,swapPosition,ip,flat,nl50,free,effect};
  rows.push(row);
  console.log(defender.padEnd(4), ip ? "IP " : "OOP", flat ? "yes " : "no  ",
    ...[nl50.delta,free.delta,effect,nl50.paid,nl50.opener].map(fmt));
}
if (out) await writeFile(out,JSON.stringify({reference,rake,cap,threeBets,rows},
  (_,n) => typeof n === "number" ? +n.toFixed(8) : n)+"\n");
