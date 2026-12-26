import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createHash } from "node:crypto";
import { groupKey, profileFor, comboCount } from "../viewer/strategy.js";
import { byClass, clashes } from "../viewer/river-cards.js";
import { defense, benchmark, compareToCall } from "../viewer/defense.js";
import { responseToThreeBet, threeBetReplies } from "./fold-response.mjs";

const [folder = "library", depth = "100", id = "BTN-BB", ...selection] = process.argv.slice(2);
const data = join(folder, "data");
const cfg = profileFor(JSON.parse(await readFile(join(data, "index.json"))), Number(depth));
const entry = cfg.entries.find(e => e.stack === Number(depth) && groupKey(e) === id.split("-")[0]);
assert(entry && basename(entry.file) === entry.file, "Missing solution");
const bytes = await readFile(join(data, entry.file));
assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.digest);
const tree = JSON.parse(bytes);
const n = tree.nodes.find(node => node.id === id);
const split = selection.includes("--split");
const response = n && responseToThreeBet(cfg.hands, tree, n, split);
assert(response, "Use a direct BB decision against an open with a non-all-in 3-bet");
n.foldAfterRaise = response.fold;
const report = defense(cfg.hands, n);
const ref = benchmark(cfg, tree, n);
const fmt = (p, digits = 2) => p == null ? "—" : (100 * p).toFixed(digits) + "%";
const bb = x => x == null ? "—" : x.toFixed(3);
const pct = x => fmt(x, 1).padStart(6);
const four = response.reply.actions.find(a => a.move === "FourBet");
console.log(tree.stack + "bb", id, "open", n.facing, "3bet", report.raise.to, "4bet", four?.to ?? "—",
  "rake", fmt(cfg.rake), "cap", cfg.cap, "flop", cfg.chance.flops, "public", cfg.chance.publicFlops ?? 1,
  cfg.chance.flopSignal ?? "High",
  "turn", cfg.chance.turns ?? "—", "strength", cfg.chance.strengthDraws > 1 ? "best of " + cfg.chance.strengthDraws : "uniform",
  "river", cfg.chance.riverSignal ?? "—", "grouping", cfg.chance.rangeGrouping ?? "Table");
console.log("Action     reach   / 1,326    combos    reference   delta (pp)");
for (const a of report.actions) {
  const refValue = ref?.shares[a.move];
  console.log(a.move.padEnd(9), fmt(a.frequency).padStart(7), fmt(a.share).padStart(8),
    a.combos.toFixed(2).padStart(9), fmt(refValue).padStart(11),
    refValue == null ? "" : ((a.share - refValue) * 100).toFixed(2).padStart(10));
}
if (ref) console.log(ref.name, ref.url, ref.sizesMatch ? "13 / 27bb" : "Different sizes, reference is 13 / 27bb");
console.log("3-bet combos losing when opener continues:", report.dependentCombos.toFixed(2),
  "of", report.raise.combos.toFixed(2));
const top = report.dependent.filter(r => r.rate >= .01).sort((a, b) => b.combos - a.combos);
console.log("  Hand   Fold   Call  3-bet    Jam  CallEV   3bEV  OppFold  EV|continue (bb)");
const a = move => n.actions.find(o => o.move === move);
const labels = selection.filter(s => s !== "--split");
const list = labels.length ? labels : ["99", "A5s", "A6o", "K8o", "Q2s", "T9o", "43s", ...top.slice(0, 5).map(r => r.hand)];
for (const name of new Set(list)) {
  const i = cfg.hands.indexOf(name);
  assert(i >= 0, "Unknown hand " + name);
  const row = report.rows[i];
  console.log(name.padStart(6), ...["Fold", "Call", "ThreeBet", "Jam"].map(move => pct(a(move).mix[i])),
    bb(a("Call").ev[i]).padStart(7), bb(row.ev).padStart(6), fmt(row.p).padStart(8), bb(row.continued).padStart(9));
}

if (split) {
  // Weight the opener's reply separately for every BB class. An opponent
  // fold wins the existing pot. A re-raise reaches another BB decision,
  // whose displayed EV is relative to folding *there*, after investing more.
  const cost = report.raise.to - n.paid;
  const branches = response.branches;
  const replies = threeBetReplies(tree, n, response);
  const call = branches.find(b => b.action.move === "Call");
  assert(call);
  const wins = await readFile(new URL("../src/NpSolver.Core/Data/hu.win", import.meta.url));
  const count = cfg.hands.length;
  assert.equal(wins.length, 4 * count * count);
  const postPot = n.pot + cost + report.raise.to - n.facing;
  const net = postPot - Math.min(cfg.cap, postPot * cfg.rake);
  const combos = response.reply.own.map((w, i) => w * comboCount(cfg.hands[i]));
  const sum = xs => xs.reduce((a,b) => a + b, 0);
  const reach = response.reach.map((v,i) => v * comboCount(cfg.hands[i]) * report.raise.mix[i]);
  console.log("Opener reply    own range   reached   amount");
  for (const { action: a, probability: p } of branches) {
    const freq = sum(p.map((v,i) => v * reach[i])) / sum(reach);
    assert(Math.abs(freq - a.frequency) < .0002, "Opener reply probability");
    const own = sum(combos.map((v,i) => v * a.mix[i])) / sum(combos);
    console.log(a.move.padEnd(14), fmt(own).padStart(10), fmt(a.frequency).padStart(9), a.to);
  }
  console.log("Contributions from BB decision (probability x EV in bb), call EV via residual");
  console.log("Hand   " + branches.map(b => b.action.move.padStart(14)).join(" ") +
    "  EV|called  HU checkdown  difference");
  for (const name of new Set(list)) {
    const h = cfg.hands.indexOf(name);
    const parts = replies.map(r => r.contribution[h]);
    const residual = parts[branches.indexOf(call)];
    assert(Math.abs(sum(parts) - report.raise.ev[h]) < 1e-6, name + " reply sum");
    const meaningful = call.probability[h] >= .005;
    const ev = meaningful ? residual / call.probability[h] : null;
    // Independent check-through baseline with the same conditioned range,
    // integrating the board over just the two live hands.
    const hand = byClass.get(name)[0];
    const opponent = call.opponent[h];
    const equity = sum(opponent.map((p, v) => {
      const legal = byClass.get(cfg.hands[v]).filter(c => !clashes(c,hand)).length;
      const deals = comboCount(name) * legal * 1712304;
      const diff = wins.readInt32LE(4 * (h*count + v)) - wins.readInt32LE(4 * (v*count + h));
      return p * .5 * (1 + diff / deals);
    })) / sum(opponent);
    const check = meaningful ? equity * net - cost : null;
    console.log(name.padEnd(7) + branches.map((b, k) =>
      (fmt(b.probability[h], 1) + "/" + bb(parts[k])).padStart(14)).join(" "),
      bb(ev).padStart(10), bb(check).padStart(13), bb(meaningful ? ev - check : null).padStart(11));
  }
  console.log("Equal EV with BB flat (fixed continuation EV or fixed reply probabilities)");
  console.log("Hand    3b - flat   OppFold  EqualFold   delta pp   Required EV change if called");
  for (const name of new Set(list)) {
    const h = cfg.hands.indexOf(name);
    const row = report.rows[h];
    const { delta, equalFold } = compareToCall(n, row);
    const diff = equalFold == null ? "—" : ((equalFold - row.p) * 100).toFixed(3);
    const shift = call.probability[h] >= .005 ? -delta / call.probability[h] : null;
    if (equalFold != null)
      assert(Math.abs(equalFold * n.pot + (1 - equalFold) * row.continued - a("Call").ev[h]) < 1e-8);
    console.log(name.padEnd(7), bb(delta).padStart(9), fmt(row.p).padStart(9),
      fmt(equalFold).padStart(10), diff.padStart(10), bb(shift).padStart(11));
  }
}
