import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { comboCount, groupKey, comparisonSpots, directId, firstMix, firstAction as bin, Library } from "../viewer/strategy.js";
import { continuationReader } from "./continuation.mjs";

const [folder, file, ...args] = process.argv.slice(2);
if (!file) throw new Error("node tools/ranges.mjs library observations.json [--basic] [--actions] [--groups] [--ev] [--out=report.json] [--detail=BTN-BB]");
const data = join(folder, "data");
const catalog = JSON.parse(await readFile(join(data, "index.json")));
const library = new Library(catalog);
const { hands } = catalog;
const { source, spots: ref } = JSON.parse(await readFile(file));
assert(source?.name && source.name.length < 100 && /^https:\/\//.test(source.url), "Specify a source and HTTPS link");
assert(source.stack === 100 && source.rake === catalog.rake && source.cap === catalog.cap);
assert.equal(hands.length, 169);
assert.equal(new Set(hands).size, 169);
assert.equal(catalog.rake, .05);
assert.equal(catalog.cap, 4);
const trees = new Map();
for (const entry of catalog.entries.filter(e => e.stack === 100)) {
  assert.equal(basename(entry.file), entry.file);
  const raw = await readFile(join(data, entry.file));
  assert.equal(createHash("sha256").update(raw).digest("hex"), entry.digest);
  const tree = JSON.parse(raw);
  assert.equal(tree.stack, 100);
  assert.equal(tree.opener, entry.opener);
  trees.set(groupKey(entry), tree);
}
const spots = comparisonSpots;
const basic = args.includes("--basic");
const details = args.find(s => s.startsWith("--detail="))?.slice(9);
const out = args.find(s => s.startsWith("--out="))?.slice(6);
assert(args.every(s => ["--basic", "--actions", "--groups", "--ev", "--out=" + out, "--detail=" + details].includes(s)) && (!details || spots.includes(details)));
const audit = args.includes("--ev");
const evaluate = (audit || out) && continuationReader(hands);
const continuations = new Map();
const pct = p => p == null ? "  —  " : (p * 100).toFixed(1).padStart(5);
const sum = a => a.reduce((s, p) => s + p, 0);
const rates = v => v.map(pct).join(" ");
const report = [];
const revisions = {};

// Fixed, disjoint groups for examining the composition of a range. Do
// not use the solver's action or the reference to decide group membership.
function groupTable(rows) {
  const groups = {
    "22–66": /^(22|33|44|55|66)$/,
    "77–JJ": /^(77|88|99|TT|JJ)$/,
    "QQ+ / AK": /^(AA|KK|QQ|AK[so])$/,
    "A2s–A5s": /^A[2-5]s$/,
    "A2o–A8o": /^A[2-8]o$/,
    "54s–T9s": /^(54|65|76|87|98|T9)s$/,
    "54o–T9o": /^(54|65|76|87|98|T9)o$/,
    "KQ,KJ,KT,QJ,QT,JT (o)": /^(K[QJT]|Q[JT]|JT)o$/
  };
  const byName = new Map([...Object.keys(groups), "other"].map(name => [name, []]));
  for (const row of rows) {
    const matches = Object.keys(groups).filter(name => groups[name].test(row.h));
    assert(matches.length <= 1, "Overlapping groups");
    byName.get(matches[0] ?? "other").push(row);
  }
  console.log("  group                 | combos | observed F / C / R | solver F / C / R  | overlap | missing C / R combos");
  let count = 0;
  for (const [label, members] of byName) {
    const combos = sum(members.map(r => comboCount(r.h)));
    assert(combos);
    count += combos;
    const weighted = fn => sum(members.map(r => comboCount(r.h) * fn(r)));
    const freq = key => rates([0,1,2].map(k => weighted(r => r[key][k]) / combos));
    const same = 1 - 1326 * sum(members.map(r => r.diff)) / combos;
    const missing = [1,2].map(k => weighted(r => Math.max(0, r.q[k] - r.v[k])).toFixed(1).padStart(5));
    console.log("  " + label.padEnd(21), "|", String(combos).padStart(6), "|", freq("q"), "|", freq("v"),
      "|", pct(same), " |", ...missing);
  }
  assert.equal(count, 1326);
}

// Count excess and missing combinations separately. A net frequency close
// to zero can hide two quite different sets of hands.
function actionTotals(rows, k, sign) {
  const entries = [];
  let combos = 0;
  for (const { h, v, q } of rows) {
    const diff = v.map((p, i) => sign * (p - q[i]) * comboCount(h));
    combos += Math.max(0, diff[k]);
    if (diff[k] < .1) continue;
    const other = diff.indexOf(Math.min(...diff));
    assert(other !== k && diff[other] < 0);
    entries.push({ hand: h, delta: diff[k], other });
  }
  const examples = entries.sort((a,b) => b.delta - a.delta).slice(0,5)
    .map(e => ({ ...e, delta: +e.delta.toFixed(1) }));
  return { combos, examples };
}

console.log("100bb     | observed F / C / R | solver F / C / R  | all   C+R     C     R   | decision");
for (const spot of spots) {
  const [opener, actor] = spot.split("-");
  const cold = opener + "." + actor + ".BB";
  let group = opener, id = spot;
  // Choose by game structure before comparing any frequencies.
  const direct = !basic && directId(library, opener, actor, 100);
  if (direct) {
    id = direct;
    group = id.split("-")[0];
  } else if (!basic && actor && trees.has(cold)) {
    group = id = cold;
  }
  const tree = trees.get(group);
  if (!tree) continue;
  revisions[group] = catalog.entries.find(e => e.stack === 100 && groupKey(e) === group).digest;
  const n = tree.nodes.find(v => v.id === id);
  assert(n && n.actor === (actor || opener) && n.level === (actor ? 2 : 1), "Invalid node " + id);
  if (evaluate && !continuations.has(group)) {
    const open = trees.get(opener)?.nodes[0].actions.find(a => a.move === "Open");
    const { best } = evaluate(tree, open?.mix);
    continuations.set(group, best);
  }
  const nextBest = continuations.get(group)?.get(id);
  assert(ref[spot] && Object.keys(ref[spot]).length === hands.length, "Missing reference " + spot);
  const observed = [0,0,0], model = [0,0,0], shared = [0,0,0];
  const differences = nextBest && [0,0,0,0];
  const rows = hands.map((h,i) => {
    const q = ref[spot][h];
    assert(q?.length === 3 && q.every(p => Number.isFinite(p) && p >= 0 && p <= 1) &&
      Math.abs(sum(q) - 1) < .0001, "Invalid reference " + spot + " " + h);
    const v = firstMix(n, i);
    const w = comboCount(h) / 1326;
    let diff = 0;
    for (let k = 0; k < 3; ++k) {
      observed[k] += w * q[k];
      model[k] += w * v[k];
      shared[k] += w * Math.min(q[k], v[k]);
      diff += w * Math.abs(v[k] - q[k]) / 2;
    }
    const gap = values => {
      const top = Math.max(...values);
      return v.map((_,k) => {
        const options = values.filter((x,j) => bin[n.actions[j].move] === k);
        return options.length ? top - Math.max(...options) : null;
      });
    };
    const gaps = gap(n.actions.map(a => a.ev[i]));
    const optimized = nextBest && gap(nextBest.map(a => a[i]));
    if (optimized) {
      // The excess reference mass over the solver equals TV for this hand.
      // Keep missing actions separate from intentional passes.
      for (const [k, g] of optimized.entries()) {
        const bucket = g == null ? 3 : g <= .02 ? 0 : g <= .10 ? 1 : 2;
        differences[bucket] += w * Math.max(0, q[k] - v[k]);
      }
    }
    return { h, v, q, diff, gaps, optimized };
  });
  // Fold agreement is useful for TV, but can hide a very poor positive range.
  const dice = keys => {
    const mass = sum(keys.map(k => observed[k] + model[k]));
    return mass > 1e-8 ? 2 * sum(keys.map(k => shared[k])) / mass : null;
  };
  const overlap = sum(shared);
  assert(Math.abs(1 - overlap - sum(rows.map(r => r.diff))) < .0001);
  const byAction = model.map((p,k) => {
    const extra = actionTotals(rows, k, 1), missing = actionTotals(rows, k, -1);
    assert(Math.abs((extra.combos - missing.combos) / 1326 - (p - observed[k])) < 1e-8);
    return { extra, missing };
  });
  for (const side of ["extra", "missing"])
    assert(Math.abs(sum(byAction.map(a => a[side].combos)) / 1326 + overlap - 1) < .0001);
  const scores = [overlap, dice([1,2]), dice([1]), dice([2])];
  if (differences) assert(Math.abs(sum(differences) + overlap - 1) < .0001);
  const reach = [0,0,0];
  for (const a of n.actions) reach[bin[a.move]] += a.frequency;
  console.log(spot.padEnd(9), "|", rates(observed), "|", rates(model), "|", rates(scores), "|", id);
  if (args.includes("--groups") && (!details || details === spot)) groupTable(rows);
  if (args.includes("--actions") && (!details || details === spot)) {
    for (const [k, action] of byAction.entries()) {
      if (k === 1 && !actor && opener !== "SB") continue;
      for (const side of ["extra", "missing"]) {
        const { combos, examples } = action[side];
        console.log("  " + "FCR"[k], side.padEnd(7), combos.toFixed(1).padStart(6), "combos",
          examples.map(e => e.hand + " " + e.delta.toFixed(1)).join(" · "));
      }
    }
  }
  const byClass = ["pair","suited","offsuit"].map((key,j) => {
    const list = rows.filter(r => (r.h.length === 2 ? 0 : r.h.endsWith("s") ? 1 : 2) === j);
    const combos = sum(list.map(r => comboCount(r.h)));
    return 1 - sum(list.map(r => r.diff)) * 1326 / combos;
  });
  if (details === spot) {
    console.log("  reached F/C/R", rates(reach), "overlap pairs / suited / offsuit", rates(byClass));
    console.log("  hand    | observed F / C / R | solver F / C / R  | delta combos | EV below best F/C/R (bb)" +
      (audit ? " | after optimizing later preflop decisions" : ""));
    const format = gaps => gaps.map(x => x == null ? "—" : x.toFixed(3)).join(" ");
    for (const { h, v, q, diff, gaps, optimized } of rows.sort((a,b) => b.diff - a.diff).slice(0,10))
      console.log("  " + h.padEnd(7), "|", rates(q), "|", rates(v), "|", (diff * 1326).toFixed(1).padStart(6),
        "       |", format(gaps), audit ? "| " + format(optimized) : "");
  }
  const open = actor ? n.facing : n.actions.find(a => a.move === "Open").to;
  const threeBet = actor ? n.actions.find(a => a.move === "ThreeBet")?.to : undefined;
  report.push({ spot, id, open, threeBet, observed, model, reach, scores, byClass, differences, byAction });
}
assert(report.length && (!details || report.some(row => row.spot === details)), "No matching data");
for (const [label, rows] of [["RFI", report.filter(r => !r.spot.includes("-"))],
    ["response", report.filter(r => r.spot.includes("-"))], ["all", report]]) {
  if (rows.length) console.log(label, rows.length, "mean overlap / non-fold Dice",
    rates([0,1].map(k => sum(rows.map(r => r.scores[k])) / rows.length)));
}
if (audit) {
  console.log("\nExcess reference mix (% of 1,326 combos), grouped by EV gap after best preflop continuation");
  console.log("spot      |  TV   <=.02 .02-.10 >.10  absent (bb)");
  for (const row of report) console.log(row.spot.padEnd(9), "|", pct(1-row.scores[0]), rates(row.differences));
}
if (out) {
  assert.equal(report.length, spots.length, "Export only after all 17 decisions are present");
  await writeFile(out, JSON.stringify({ source, revisions, report },
    (k, v) => typeof v === "number" ? +v.toFixed(6) : v, 2) + "\n", { flag: "wx" });
}
