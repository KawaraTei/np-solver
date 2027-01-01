// Portable study figure. Reuse the viewer's hand order, action colors and formatting.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { classes } from "../viewer/river-cards.js";
import { comboCount, ev, moves, pct } from "../viewer/strategy.js";

const history = process.argv[2] === "--cycle";
const out = resolve(history ? process.argv[3] ?? "artifacts/raised-cycle.html" :
  process.argv[2] ?? "artifacts/raised-preflop.html");
const read = name => readFile(new URL(name, import.meta.url), "utf8");
const data = JSON.parse(await read("../benchmarks/raised-preflop-nl50-100.json"));
assert.deepEqual(data.hands, classes);
assert.equal(data.settings.stack, 100);
const actions = ["Fold", "Call", "ThreeBet"].map(k => moves[k]);
function prepare(p) {
  const hands = classes.map((_, i) => {
    const mix = p.mix.map(m => m[i]);
    assert.ok(Math.abs(mix.reduce((s, x) => s + x) - 1) < 1e-6);
    return { mix, percent: mix.map(pct), values: [0, p.call[i], p.raise13[i]].map(ev) };
  });
  return { hands, rates: p.bb, score: p.scores?.[0] };
}
const profiles = {};
let cycle;
if (history) {
  const series = JSON.parse(await readFile(process.argv[4] ??
    new URL("../benchmarks/raised-cycle-nl50-100.json", import.meta.url), "utf8"));
  assert.deepEqual(series.hands, classes);
  assert.equal(series.source, data.source);
  assert.deepEqual(series.rounds[0].before.mix, data.profiles.updated.mix);
  const convert = p => prepare({...p, bb: p.rates.BB.slice(0, 3), scores: p.scores?.[2]});
  profiles.start = convert(series.rounds[0].before);
  for (const [i, row] of series.rounds.entries()) {
    assert.equal(row.index, i + 1);
    for (const k of ["next", "full"]) {
      const item = convert(row[k]);
      item.change = row.tv[k].BB;
      profiles[k + row.index] = item;
    }
  }
  cycle = { count:series.rounds.length, fraction:series.fraction, flops:series.flops,
    open:series.rounds[0].before.rates.BTN[1], chart:series.chart };
} else {
  for (const [key, p] of Object.entries(data.profiles)) profiles[key] = prepare(p);
}
const theme = await read("../viewer/theme.css");
const block = (start, end) => {
  const from = theme.indexOf(start), to = theme.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return theme.slice(from, to);
};
const input = { actions, profiles, cycle, classes, counts: classes.map(comboCount),
  settings: data.settings, fractions: data.fractions, inputs: data.inputs };
const readMark = await read("../viewer/mark.svg");
const page = (await read("./raised_matrix.html"))
  .replace("/*viewer*/", () => block("* {", "svg {") + block("#grid {", ".cell small"))
  .replace("<!--mark-->", () => readMark)
  .replace("/*study*/", () => JSON.stringify(input).replaceAll("<", "\\u003c"));
await mkdir(dirname(out), {recursive: true});
await writeFile(out, page);
console.log(out);
