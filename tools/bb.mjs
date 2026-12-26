import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createHash } from "node:crypto";
import { groupKey, profileFor } from "../viewer/strategy.js";
import { defense, benchmark } from "../viewer/defense.js";
import { responseToThreeBet } from "./fold-response.mjs";

const [folder = "library", depth = "100", id = "BTN-BB", ...selection] = process.argv.slice(2);
const data = join(folder, "data");
const cfg = profileFor(JSON.parse(await readFile(join(data, "index.json"))), Number(depth));
const entry = cfg.entries.find(e => e.stack === Number(depth) && groupKey(e) === id.split("-")[0]);
assert(entry && basename(entry.file) === entry.file, "Missing solution");
const bytes = await readFile(join(data, entry.file));
assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.digest);
const tree = JSON.parse(bytes);
const n = tree.nodes.find(node => node.id === id);
const response = n && responseToThreeBet(cfg.hands, tree, n);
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
  "turn", cfg.chance.turns ?? "—");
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
const list = selection.length ? selection : ["99", "A5s", "A6o", "K8o", "Q2s", "T9o", "43s", ...top.slice(0, 5).map(r => r.hand)];
for (const name of new Set(list)) {
  const i = cfg.hands.indexOf(name);
  assert(i >= 0, "Unknown hand " + name);
  const row = report.rows[i];
  console.log(name.padStart(6), ...["Fold", "Call", "ThreeBet", "Jam"].map(move => pct(a(move).mix[i])),
    bb(a("Call").ev[i]).padStart(7), bb(row.ev).padStart(6), fmt(row.p).padStart(8), bb(row.continued).padStart(9));
}
