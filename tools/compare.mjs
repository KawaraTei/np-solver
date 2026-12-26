import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { active, comboCount, groupKey, rare, reaches } from "../viewer/strategy.js";

// Compare raw solver outputs. Keep a changed distribution separate from its cost
// when evaluated with the other run's action values and all later actions fixed.
const [leftPath, rightPath, stackArg, ...ids] = process.argv.slice(2);
const depth = Number(stackArg);
if (!leftPath || !rightPath || !Number.isInteger(depth) || !ids.length) {
  console.error("node tools/compare.mjs <library A> <library B> <stack> <decision id> ...");
  process.exit(2);
}

async function read(folder) {
  const data = join(folder, "data");
  const index = JSON.parse(await readFile(join(data, "index.json")));
  const groups = new Map();
  for (const id of ids) {
    const key = id.split("-")[0];
    if (groups.has(key)) continue;
    const entry = index.entries.find(e => e.stack === depth && groupKey(e) === key);
    assert(entry, folder + " に該当の計算なし " + depth + "/" + key);
    assert.equal(basename(entry.file), entry.file);
    const bytes = await readFile(join(data, entry.file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.digest);
    const tree = JSON.parse(bytes);
    assert.equal(tree.stack, depth);
    assert.equal(tree.nodes[0].id, key);
    groups.set(key, tree);
  }
  return { index, get: id => groups.get(id.split("-")[0]).nodes.find(n => n.id === id) };
}

const [left, right] = await Promise.all([read(leftPath), read(rightPath)]);
const hands = left.index.hands;
assert.deepEqual(hands, right.index.hands);
assert.equal(hands.length, 169);
for (const key of ["version", "rake", "cap", "sizing"])
  assert.deepEqual(left.index[key], right.index[key], "条件が異なります " + key);
const percent = x => (100 * x).toFixed(2) + "%";
for (const id of ids) {
  const a = left.get(id), b = right.get(id);
  assert(a && b, "両方に必要な局面 " + id);
  const shape = n => [n.actor, n.pot, n.paid, n.facing, n.actions.map(x => [x.move, x.to])];
  assert.deepEqual(shape(a), shape(b), id + " の選択肢または金額が異なります");
  const rows = [];
  for (const [i, hand] of hands.entries()) {
    if (!active(a, i) || !active(b, i)) continue;
    const weight = comboCount(hand) * Math.min(a.own[i], b.own[i]);
    let tv = 0, diffA = 0, diffB = 0;
    // The saved frequencies are rounded independently to five decimal places.
    const massA = a.actions.reduce((v, x) => v + x.mix[i], 0);
    const massB = b.actions.reduce((v, x) => v + x.mix[i], 0);
    for (const [j, x] of a.actions.entries()) {
      const y = b.actions[j];
      const change = x.mix[i] / massA - y.mix[i] / massB;
      tv += Math.abs(change) * .5;
      diffA += change * x.ev[i];
      diffB -= change * y.ev[i];
    }
    rows.push({ hand, weight, tv, loss: Math.max(0, diffA, diffB), i });
  }
  console.log("\n" + depth + "bb " + id + " (" + a.actor + ")  " + (rare(a) || rare(b) ? "低到達率  " : "") +
    "到達 " + reaches(a) + " → " + reaches(b));
  console.log(a.actions.map((x, j) => x.move + " " + percent(x.frequency) + " → " + percent(b.actions[j].frequency)).join("  "));
  if (!rows.length) { console.log("共通レンジなし"); continue; }
  const total = rows.reduce((v, r) => v + r.weight, 0);
  function mean(key) { return rows.reduce((v, r) => v + r.weight * r[key], 0) / total; }
  console.log("共通 " + rows.length + "分類  平均TV " + percent(mean("tv")) + "  方策交換時の平均損失 " + mean("loss").toFixed(5) + "bb");
  const detail = (n, i) => n.actions.filter(x => x.mix[i] >= .005)
    .map(x => x.move + " " + Math.round(100 * x.mix[i]) + "%").join("/");
  for (const r of rows.filter(r => r.tv >= .005).sort((x, y) => y.loss - x.loss || y.tv - x.tv).slice(0, 4))
    console.log("  " + r.hand.padEnd(3) + "  " + detail(a, r.i) + " → " + detail(b, r.i) +
      "  TV " + percent(r.tv) + "  損失 " + r.loss.toFixed(4) + "bb");
}
