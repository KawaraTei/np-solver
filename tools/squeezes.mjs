import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { comboCount, firstMix, groupKey, previous, profileFor } from "../viewer/strategy.js";

// Compare two matched re-solves. An open, a direct response and a choice
// facing one caller are all first actions for the player in question.
// Their hand tables can be compared over the same 1,326 combinations.
const [folder, controlFolder, ...args] = process.argv.slice(2);
const out = args.find(s => s.startsWith("--out="))?.slice(6);
assert(folder && controlFolder && args.every(s => s === "--out=" + out),
  "node tools/squeezes.mjs library five-times [--out=library/squeezes.json]");
const depth = 100;
async function read(root) {
  const dir = join(root, "data");
  const index = profileFor(JSON.parse(await readFile(join(dir, "index.json"))), depth);
  const { version, hands, rake, cap, sizing, chance, threeWay } = index;
  assert.equal(hands.length, 169);
  assert.equal(new Set(hands).size, hands.length);
  const entries = index.entries.filter(e => e.stack === depth && (e.field || e.solveOpen));
  async function get(e) {
    assert.equal(basename(e.file), e.file);
    const bytes = await readFile(join(dir, e.file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), e.digest, e.file);
    const tree = JSON.parse(bytes);
    assert.equal(tree.stack, depth);
    assert.equal(tree.nodes[0].id, groupKey(e));
    assert.equal(tree.history.at(-1).round, threeWay.accuracy.rounds);
    return tree;
  }
  const settings = { version, hands, rake, cap, sizing, chance, samples: threeWay.samples, accuracy: threeWay.accuracy };
  return { settings, threeWay, entries, get };
}
const [main, control] = await Promise.all([read(folder), read(controlFolder)]);
assert.deepEqual(main.settings, control.settings, "Change only squeeze pricing for this comparison");
assert.equal(main.threeWay.squeezePlusCallStack, depth);
assert.notEqual(control.threeWay.squeezePlusCallStack, depth);
assert.equal(control.threeWay.squeeze, 5);
const { hands } = main.settings;
const report = [], revisions = {}, baseline = {};
const fmt = p => (100 * p).toFixed(2).padStart(6);
console.log("100bb                    SQ (bb)  | 5x F / C / R         | +call F / C / R      | TV (pp)");
for (const e of main.entries) {
  const key = groupKey(e);
  const other = control.entries.find(x => groupKey(x) === key);
  if (!other) continue;
  const [tree, before] = await Promise.all([main.get(e), control.get(other)]);
  assert.equal(tree.opener, before.opener);
  revisions[key] = e.digest;
  baseline[key] = other.digest;
  for (const node of tree.nodes) {
    if (node.level > 2) continue;
    const path = previous(tree, node.id);
    if (path.some(edge => edge.node.actor === node.actor)) continue;
    const original = before.nodes.find(n => n.id === node.id);
    const shape = n => [n.actor, n.pot, n.paid, n.facing,
      n.actions.map(a => [a.move, a.move === "Squeeze" ? null : a.to])];
    assert(original, node.id);
    assert.deepEqual(shape(original), shape(node), node.id);
    const compared = [original, node];
    const sizes = compared.map(n => n.actions.find(a => a.move === "Squeeze")?.to);
    if (sizes[0] != null) {
      assert(Math.abs(sizes[0] - node.facing * 5) <= .050001);
      const direct = tree.nodes.find(n => n.actor === node.actor && n.level === 2 &&
        n.actions.some(a => a.move === "ThreeBet"));
      const three = direct.actions.find(a => a.move === "ThreeBet");
      assert(Math.abs(sizes[1] - three.to - node.facing) < 1e-7, node.id + " squeeze size");
    }
    const frequencies = [[0,0,0], [0,0,0]];
    const controlMix = [];
    let tv = 0;
    for (const [i, hand] of hands.entries()) {
      const w = comboCount(hand) / 1326;
      const p = compared.map(n => firstMix(n, i));
      controlMix.push(p[0]);
      for (let k = 0; k < 3; ++k) {
        tv += w * Math.abs(p[0][k] - p[1][k]) / 2;
        for (let j = 0; j < 2; ++j) frequencies[j][k] += w * p[j][k];
      }
    }
    const price = sizes[0] == null ? "" : sizes.join("→");
    console.log(node.id.padEnd(24), price.padStart(8), "|",
      frequencies[0].map(fmt).join(" "), "|", frequencies[1].map(fmt).join(" "), "|", fmt(tv));
    report.push({ id: node.id, sizes, frequencies, tv, controlMix });
  }
}
assert(report.length, "No common jointly solved 100bb trees");
if (out) {
  const lines = report.map(row => JSON.stringify(row, (k,v) => typeof v === "number" ? +v.toFixed(6) : v));
  const json = JSON.stringify({ revisions, baseline }, null, 2).slice(0, -2) +
    ',\n  "report": [\n    ' + lines.join(",\n    ") + "\n  ]\n}\n";
  await writeFile(out, json, { flag: "wx" });
}
