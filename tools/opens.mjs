import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { comboCount, expected, firstMix, profileFor, seats } from "../viewer/strategy.js";
import { directReach } from "./fold-response.mjs";

const [mode, config, root, base, out] = process.argv.slice(2);
if (!root || !["prepare","report"].includes(mode))
  throw Error("node tools/opens.mjs prepare <nl50.json> <folder> [workers] | report <nl50.json> <folder> <library> <out.json>");
const cfg = JSON.parse(await readFile(config));
const depth = cfg.focus.stack;
assert(cfg.sizing.direct.stack === depth && depth === 100);
const amounts = [...new Set(cfg.sizing.opens)].sort((a,b) => a-b);
const positions = seats.slice(0,-1);
const tenth = n => Math.round(n * 10 + 1e-10) / 10;
const id = amount => "open-" + Math.round(amount * 10);
function profile(amount) {
  const p = structuredClone(cfg);
  // A one-size comparison for the basic game at each seat. Standard
  // amounts are read from the original library, without recomputation.
  p.stacks = [depth];
  p.seats = cfg.seats.filter(s => cfg.sizing.opens[seats.indexOf(s)] !== amount);
  delete p.threeWay;
  for (const line of p.sizing.direct.lines) {
    const index = seats.indexOf(line.opener);
    const before = line.threeBet;
    line.threeBet = tenth(before * amount / cfg.sizing.opens[index]);
    if (line.fourBet != null) line.fourBet = tenth(line.fourBet * line.threeBet / before);
  }
  p.sizing.opens.fill(amount);
  return p;
}
if (mode === "prepare") {
  await mkdir(root, {recursive:true});
  for (const a of amounts) {
    const p = profile(a);
    if (base) {
      p.workers = +base;
      assert(Number.isInteger(p.workers) && p.workers >= 1 && p.workers <= 16);
    }
    await writeFile(join(root,id(a)+".json"),JSON.stringify(p,null,2)+"\n");
    console.log(id(a), p.seats.join(" "));
  }
  process.exit(0);
}
assert(out && base, "Specify a baseline library and output");
const catalog = async path => JSON.parse(await readFile(join(path,"data","index.json")));
const reference = await catalog(base);
const sum = v => v.reduce((s,x) => s+x,0);
const weights = reference.hands.map(h => comboCount(h)/1326);
const avg = vs => sum(vs.map((v,i) => v * weights[i]));
const settings = index => {
  const p = profileFor(index, depth);
  return [p.rake, p.cap, p.limpRounds, p.chance, p.accuracy];
};
const sizing = p => ({...p.sizing, direct:{...p.sizing.direct, lines:p.sizing.direct.lines.map(l =>
  ({...l, fourBet:l.fourBet ?? null}))}});
assert.deepEqual(reference.sizing, sizing(cfg), "Different sizing in the base library");
assert.equal(reference.hands.length,169);
assert.deepEqual(settings(reference),[cfg.rake,cfg.cap,cfg.limpRounds,
  {...cfg.chance,...Object.fromEntries(Object.entries(cfg.focus).filter(([k]) => !["stack","postflop"].includes(k)))},
  {...cfg.accuracy,postflop:cfg.focus.postflop}]);
const reports = [];
for (const amount of amounts) {
  const alternative = join(root,id(amount));
  const altIndex = await catalog(alternative);
  assert.deepEqual(settings(altIndex),settings(reference), "Different chance, rake or accuracy");
  assert.deepEqual(altIndex.hands,reference.hands);
  assert.deepEqual(altIndex.sizing,sizing(profile(amount)));
  for (const opener of positions) {
    const baseline = amount === cfg.sizing.opens[seats.indexOf(opener)];
    const index = baseline ? reference : altIndex;
    const path = baseline ? base : alternative;
    const entry = index.entries.find(e => e.stack === depth && e.opener === opener && !e.caller && !e.field);
    assert(entry && entry.file === basename(entry.file), "Missing " + amount + "bb " + opener);
    const raw = await readFile(join(path,"data",entry.file));
    assert.equal(createHash("sha256").update(raw).digest("hex"),entry.digest);
    const tree = JSON.parse(raw);
    const open = tree.nodes[0];
    assert(open.id === opener && open.actions.find(a => a.move === "Open").to === amount);
    const details = {};
    for (const n of tree.nodes.filter(n => n === open || n.id === opener + "-" + n.actor)) {
      const raise = n.actions.find(a => ["Open","ThreeBet"].includes(a.move));
      const four = n === open ? null : tree.nodes.find(x => x.id === raise.next).actions.find(a => a.move === "FourBet");
      const all = index.hands.map((_,i) => firstMix(n,i));
      const reach = n === open ? weights.map(() => 1) : directReach(index.hands, tree, n);
      const mass = avg(reach);
      assert(mass > 0 && Math.abs(mass - n.probability) < .00002);
      const reached = vs => avg(vs.map((v,i) => v * reach[i])) / mass;
      const shares = [0,1,2].map(k => reached(all.map(v => v[k])));
      const jam = n.actions.find(a => a.move === "Jam")?.frequency ?? 0;
      assert(Math.abs(shares[2] - raise.frequency - jam) < .00002, "Action frequency differs");
      const handEv = index.hands.map((_,i) => expected(n,i));
      const ev = reached(handEv);
      details[n.actor] = { to: raise.to, four: four?.to, shares, ev,
        call: all.map(v => v[1]), raise: all.map(v => v[2]), handEv };
    }
    assert.equal(Object.keys(details).length, seats.length - seats.indexOf(opener));
    const { gain, rangeDelta, round } = tree.history.at(-1);
    assert.equal(round, opener === "SB" ? cfg.limpRounds : cfg.accuracy.rounds);
    reports.push({ opener, amount, baseline, digest: entry.digest, gain, rangeDelta, details });
  }
}
for (const op of positions) {
  const rows = reports.filter(r => r.opener === op);
  for (const r of rows) {
    const v = r.details[op];
    console.log(op.padEnd(3), r.baseline ? "*" : " ", r.amount.toFixed(1),
      "raise", (100*v.shares[2]).toFixed(2), "limp", (100*v.shares[1]).toFixed(2),
      "EV", v.ev.toFixed(6), "gain",r.gain.toFixed(6),
      "BB", r.details.BB.to, "4bet",r.details.BB.four, "BB call", (100*r.details.BB.shares[1]).toFixed(2));
  }
}
await writeFile(out, JSON.stringify({stack:depth, amounts, reports},
  (_,x) => typeof x === "number" ? +x.toFixed(7) : x)+"\n");
