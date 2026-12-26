// Independent check of the opener facing a direct BB 3-bet. Read observed
// frequencies only in this report. Neither solver nor viewer imports it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Library, comboCount, directId, seats } from "../viewer/strategy.js";
import { byClass, clashes } from "../viewer/river-cards.js";
import { responseToThreeBet } from "./fold-response.mjs";

const [folder, file, ...args] = process.argv.slice(2);
if (!file) throw Error("node tools/replies.mjs library observations.json [--basic] [A7o 65s T9o]");
const data = join(folder, "data");
const index = JSON.parse(await readFile(join(data, "index.json")));
const { hands } = index;
const lib = new Library(index);
const { source, spots, replies } = JSON.parse(await readFile(file));
const stack = source.stack;
assert(stack === 100 && source.rake === index.rake && source.cap === index.cap);
assert.equal(hands.length, 169);
assert.equal(new Set(hands).size, 169);
const selected = args.filter(a => a !== "--basic");
assert(selected.every(h => hands.includes(h)));
const sum = v => v.reduce((s, x) => s + x, 0);
const dot = (a, b) => sum(a.map((x,i) => x * b[i]));
const fmt = p => (p * 100).toFixed(2).padStart(6);
const rates = v => v.map(fmt).join(" ");
const moves = ["Fold","Call","FourBet","Jam"];
function valid(v, n, empty = false) {
  assert(v?.length === n && v.every(p => Number.isFinite(p) && p >= 0 && p <= 1));
  const total = sum(v);
  assert((empty && !total) || Math.abs(total - 1) < .0001);
  return v.map(p => total ? p / total : 0);
}
function distribution(weights, rows) {
  const n = sum(weights);
  assert(n > 0);
  return moves.map((_, k) => dot(weights, rows.map(row => row[k])) / n);
}
function conditional(hand, open, rows) {
  // Same simplifying assumption on both sides: condition only on this BB
  // holding and the opener's raise. No SB or other fold is observed here.
  const hero = byClass.get(hand)[0];
  const weights = hands.map((h, i) => byClass.get(h).filter(v => !clashes(v, hero)).length * open[i]);
  return distribution(weights, rows);
}

let count = 0;
console.log("Opener facing BB. Fold / call / non-all-in 4-bet / jam (%)");
for (const op of seats.slice(0,-1)) {
  const id = (!args.includes("--basic") && directId(lib, op, "BB", stack)) || op + "-BB";
  const entry = lib.entries.get(stack + "/" + id.split("-")[0]);
  if (!entry) continue;
  assert.equal(basename(entry.file), entry.file);
  const raw = await readFile(join(data,entry.file));
  assert.equal(createHash("sha256").update(raw).digest("hex"), entry.digest);
  const tree = JSON.parse(raw);
  const bb = tree.nodes.find(n => n.id === id);
  const ref = replies[op];
  assert(tree.opener === op && tree.stack === stack && ref?.open === bb.facing &&
    ref.threeBet === bb.actions.find(a => a.move === "ThreeBet").to, "Size mismatch at " + id);
  const { reply, fold } = responseToThreeBet(hands,tree,bb);
  const model = moves.map(m => reply.actions.find(a => a.move === m));
  assert(reply.actor === op && model.every(Boolean) && reply.actions.length === moves.length);
  const own = tree.nodes[0].actions.find(a => a.move === "Open").mix;
  const obs = hands.map(h => valid(spots[op][h], 3)[2]);
  const p = hands.map((h,i) => valid(model.map(a => a.mix[i]), 4));
  const q = hands.map((h,i) => valid(ref.mix[h], 4, !obs[i]));
  const left = hands.map((h,i) => comboCount(h) * own[i]);
  const right = hands.map((h,i) => comboCount(h) * obs[i]);
  const common = left.map((x,i) => Math.min(x, right[i]));
  const overlap = moves.map((_, k) => dot(common, p.map((v,i) => Math.min(v[k], q[i][k]))));
  const avg = distribution(left,p);
  const refAvg = distribution(right,q);
  const shared = 2 * sum(common) / (sum(left) + sum(right));
  console.log(id, "open", ref.open, "3bet", ref.threeBet, "4bet", model[2].to);
  console.log("  own observed", rates(refAvg), "model", rates(avg), "model reached", rates(model.map(a => a.frequency)));
  console.log("  open Dice", fmt(shared), "reply overlap on common opens", fmt(sum(overlap)/sum(common)),
    "incl. open differences", fmt(shared * sum(overlap)/sum(common)));
  for (const h of selected) {
    const r = conditional(h, obs, q);
    const m = conditional(h, own, p);
    console.log(" ", h, "observed", rates(r), "model", rates(m), "model F with prior folds", fmt(fold[hands.indexOf(h)]),
      "F effect vs own (pp)", fmt(r[0] - refAvg[0]), fmt(m[0] - avg[0]));
  }
  ++count;
}
assert(count, "No matching games");
