import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { directId, groupKey, Library, responders } from "../viewer/strategy.js";
import { checkGrid, compareSamples } from "./raise-grid.mjs";

const [library,out,...inputs] = process.argv.slice(2);
if (!inputs.length) throw Error("node tools/raises.mjs <library> <output.json> <sizes-report.json> [...] [--fine=<sizes-report.json>]");
const dir = join(library,"data");
const lib = new Library(JSON.parse(await readFile(join(dir,"index.json"))));
const reports = new Map();

async function loadSource(context) {
  const { stack, opener, source, digest, open } = context;
  assert.equal(source,directId(lib,opener));
  const entry = lib.data.entries.find(e => e.stack === stack && groupKey(e) === source);
  assert(entry && entry.digest === digest && basename(entry.file) === entry.file, "Opening range differs");
  const raw = await readFile(join(dir,entry.file));
  assert.equal(createHash("sha256").update(raw).digest("hex"),digest);
  const tree = JSON.parse(raw);
  const nodes = new Map(tree.nodes.map(n => [n.id,n]));
  assert.equal(nodes.get(source).actions.find(a => a.move === "Open").to, open);
  const standard = {};
  // Follow the real tree. A cold 4-bet by a later blind is not the
  // opener's ordinary 4-bet, even when both are the same size.
  for (const d of responders(opener)) {
    const first = nodes.get(directId(lib,opener,d));
    const three = first.actions.find(a => a.move === "ThreeBet");
    let n = nodes.get(three.next);
    while (n.actor !== opener) n = nodes.get(n.actions.find(a => a.move === "Fold").next);
    standard[d] = {three:three.to, four:n.actions.find(a => a.move === "FourBet").to};
  }
  return { opener,source,digest,open,standard,models:[] };
}

for (const path of inputs) {
  const fine = path.startsWith("--fine=");
  const {context:c, results} = JSON.parse(await readFile(fine ? path.slice(7) : path));
  const { opener, open, source, digest, chance, accuracy, rake, cap } = c;
  assert.equal(c.stack,100);
  assert.equal(c.algorithm,c.field ? "field-sizes-1" : "direct-sizes-2");
  assert.equal(rake,lib.data.rake);
  assert.equal(cap,lib.data.cap);
  if (c.field) {
    const {sbIsolation, direct, ...sizing} = lib.data.sizing;
    const lines = direct?.lines.filter(l => l.opener === opener) ?? [];
    if (direct?.stack === c.stack && lines.length) sizing.direct = {stack:c.stack,lines};
    assert.deepEqual(c.sizing,sizing);
    const config = lib.data.threeWay;
    assert.equal(c.squeeze, config.squeezePlusCallStack === c.stack ? null : config.squeeze);
  }
  if (!reports.has(opener)) reports.set(opener,await loadSource(c));
  const report = reports.get(opener);
  assert.deepEqual([open,source,digest],[report.open,report.source,report.digest]);
  if (fine) assert(!c.field,"The higher resolution control is heads-up");
  const kind = c.field ? "field" : fine ? "fine" : "direct";
  assert(!report.models.some(m => m.kind === kind && m.chance.seed === chance.seed),
    "Duplicate sample for "+opener+" "+kind);
  const groups = {};
  for (const d of responders(opener)) {
    const rows = results.filter(g => g.defender === d && g.flat && !g.swapPosition);
    assert.equal(rows.length,1,"Missing or duplicate "+opener+" vs "+d);
    const {fixed} = rows[0];
    const {selected,picks,robust,baseline} = checkGrid(fixed,open,report.standard[d]);
    groups[d] = fixed;
    const best = fixed[selected];
    const runner = picks.filter(i => i !== selected).map(i => fixed[i]).sort((a,b) => b.defenderEv-a.defenderEv)[0];
    const second = fixed.filter(p => p.three === best.three && p !== best).sort((a,b) => b.openerEv-a.openerEv)[0];
    const pair = p => p.three+"/"+p.four;
    const delta = v => (1000*v).toFixed(2);
    console.log(opener,d,kind,pair(best),"next",pair(runner),delta(best.defenderEv-runner.defenderEv),
      "4B next",second.four,delta(best.openerEv-second.openerEv),"base",pair(fixed[baseline]),
      delta(best.defenderEv-fixed[baseline].defenderEv),"floor",fixed[robust].three);
  }
  report.models.push({kind,chance,accuracy,groups,...(c.field ? {samples:c.samples} : {})});
}
const rows = [...reports.values()];
for (const r of rows) {
  const samples = Map.groupBy(r.models,m => m.kind);
  r.models = [];
  for (const list of samples.values()) {
    assert(list.length <= 2, "At most one paired sample");
    const first = list.find(m => m.chance.seed === lib.data.chance.seed) ?? list[0];
    r.models.push(first);
    if (list.length === 1) continue;
    const second = list.find(m => m !== first);
    assert.equal(first.chance.seed,lib.data.chance.seed);
    assert.deepEqual({...second.chance,seed:first.chance.seed},first.chance);
    assert.deepEqual(second.accuracy,first.accuracy);
    assert.equal(second.samples,first.samples);
    for (const d of responders(r.opener)) {
      const inspect = m => checkGrid(m.groups[d],r.open,r.standard[d]);
      const pick = compareSamples(inspect(first),inspect(second));
      console.log(r.opener,d,first.kind,"paired",pick.three,pick.four,"max gaps (mbb)",
        (pick.defenderLoss*1000).toFixed(2),(pick.openerLoss*1000).toFixed(2));
    }
    first.alternate = {seed:second.chance.seed,groups:second.groups};
  }
  const order = ["field","direct","fine"];
  r.models.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const {field,direct,fine} = Object.fromEntries(r.models.map(m => [m.kind,m]));
  if (fine) {
    assert(direct && fine.chance.seed === direct.chance.seed && fine.chance.turns === direct.chance.turns);
    assert(fine.chance.flops > direct.chance.flops && fine.chance.publicFlops > (direct.chance.publicFlops ?? 1));
    assert(fine.accuracy.postflop > direct.accuracy.postflop && fine.accuracy.rounds > direct.accuracy.rounds);
    if (fine.alternate) assert.equal(fine.alternate.seed,direct.alternate?.seed);
  }
  if (!field || !direct) continue;
  assert.deepEqual(field.chance,direct.chance,"Keep the deal sample identical");
  if (field.alternate && direct.alternate) assert.equal(field.alternate.seed,direct.alternate.seed);
  assert.equal(field.accuracy.headsUp,direct.accuracy.postflop);
  assert.equal(field.accuracy.rounds,direct.accuracy.rounds);
  for (const d of responders(r.opener)) {
    const grid = m => m.groups[d].map(p => [p.three,p.four]);
    assert.deepEqual(grid(field),grid(direct),"Keep both size menus identical for "+d);
  }
}
await writeFile(out,JSON.stringify({stack:100,reports:rows})+"\n");
