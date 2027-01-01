// Portable study figure. Reuse the viewer's hand order, action colors and formatting.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { classes } from "../viewer/river-cards.js";
import { comboCount, ev, moves, pct } from "../viewer/strategy.js";

const out = resolve(process.argv[2] ?? "artifacts/raised-preflop.html");
const read = name => readFile(new URL(name, import.meta.url), "utf8");
const data = JSON.parse(await read("../benchmarks/raised-preflop-nl50-100.json"));
assert.deepEqual(data.hands, classes);
assert.equal(data.settings.stack, 100);
const actions = ["Fold", "Call", "ThreeBet"].map(k => moves[k]);
const profiles = {};
for (const [key, p] of Object.entries(data.profiles)) {
  const hands = classes.map((_, i) => {
    const mix = p.mix.map(m => m[i]);
    assert.ok(Math.abs(mix.reduce((s, x) => s + x) - 1) < 1e-6);
    return { mix, percent: mix.map(pct), values: [0, p.call[i], p.raise13[i]].map(ev) };
  });
  profiles[key] = { hands, rates: p.bb, score: p.scores?.[0] };
}
const theme = await read("../viewer/theme.css");
const block = (start, end) => {
  const from = theme.indexOf(start), to = theme.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return theme.slice(from, to);
};
const input = { actions, profiles, classes, counts: classes.map(comboCount),
  settings: data.settings, fractions: data.fractions, inputs: data.inputs };
const readMark = await read("../viewer/mark.svg");
const page = (await read("./raised_matrix.html"))
  .replace("/*viewer*/", () => block("* {", "svg {") + block("#grid {", ".cell small"))
  .replace("<!--mark-->", () => readMark)
  .replace("/*study*/", () => JSON.stringify(input).replaceAll("<", "\\u003c"));
await mkdir(dirname(out), {recursive: true});
await writeFile(out, page);
console.log(out);
