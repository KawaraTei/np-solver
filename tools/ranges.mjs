import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { comboCount, groupKey, comparisonSpots, directId, firstMix, firstAction as bin, Library,
  seats, responders, seatText, decisionKey } from "../viewer/strategy.js";
import { continuationReader } from "./continuation.mjs";
import { actionTotals, handGroups, rangeOverlap } from "./hand-groups.mjs";

const [folder, file, ...args] = process.argv.slice(2);
if (!file) throw new Error("node tools/ranges.mjs library observations.json [--basic] [--actions] [--groups] [--ev] [--out=report.json] [--detail=BTN-BB] [--action-csv=actions.csv]");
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
// The viewer and its existing benchmark cover 17 spots. For the separate
// action audit, also include LJ vs HJ/CO and HJ vs CO from the field trees.
const csv = args.find(s => s.startsWith("--action-csv="))?.slice(13);
const spots = csv ? seats.slice(0, -1).flatMap(o => [o, ...responders(o).map(d => o + "-" + d)]) : comparisonSpots;
const basic = args.includes("--basic");
const detailArg = args.find(s => s.startsWith("--detail="))?.slice(9);
const details = detailArg && decisionKey(detailArg);
const out = args.find(s => s.startsWith("--out="))?.slice(6);
assert(args.every(s => ["--basic", "--actions", "--groups", "--ev", "--out=" + out,
  "--detail=" + detailArg, "--action-csv=" + csv].includes(s)) && (!details || spots.includes(details)));
assert(csv !== "" && !(csv && (basic || out)), "Use --action-csv separately from --basic and --out");
const audit = args.includes("--ev");
const evaluate = (audit || out || csv) && continuationReader(hands);
const continuations = new Map();
const pct = p => p == null ? "  —  " : (p * 100).toFixed(1).padStart(5);
const sum = a => a.reduce((s, p) => s + p, 0);
const rates = v => v.map(pct).join(" ");
const report = [];
const revisions = {};
const actionRows = [["opener","responder","open_bb","action","to_bb","chart_pct","solver_pct","dice_pct",
  "shared_combos","extra_combos","missing_combos","missing_to_fold","missing_to_call","missing_to_raise",
  "missing_pairs","missing_suited","missing_offsuit","missing_gap_le_002","missing_gap_002_to_010",
  "missing_gap_gt_010","overall_match_pct","participation_dice_pct"]];

function actionRow(spot, n, open, k, rows, observed, model, scores, totals) {
  const [opener,actor] = spot.split("-");
  const action = actor ? (k === 1 ? "Call" : "ThreeBet") : (k === 1 ? "Limp" : "Open");
  const move = n.actions.find(a => a.move === action);
  assert(move, "Missing " + action + " at " + n.id);
  const to = [0,0,0], shape = [0,0,0], gaps = [0,0,0];
  const {extra, missing} = totals;
  for (const {h,v,q,optimized} of rows) {
    const deficit = q[k] - v[k];
    if (deficit <= 0) continue;
    // With three actions, at most one side has multiple nonzero
    // differences. The assignment of missing mass to surpluses is unique.
    const weight = comboCount(h);
    shape[h.length === 2 ? 0 : h.endsWith("s") ? 1 : 2] += weight * deficit;
    for (let j = 0; j < 3; ++j)
      to[j] += weight * Math.min(deficit, Math.max(0, v[j] - q[j]));
    const gap = optimized[k];
    assert(Number.isFinite(gap) && gap >= 0);
    gaps[gap <= .02 ? 0 : gap <= .10 ? 1 : 2] += weight * deficit;
  }
  const shared = 1326 * observed[k] - missing.combos;
  assert(Math.abs(shared + extra.combos - 1326 * model[k]) < 1e-6);
  for (const parts of [to, shape, gaps]) assert(Math.abs(sum(parts) - missing.combos) < 1e-6);
  const dice = scores[k + 1];
  actionRows.push([seatText(opener), actor ?? "", open, action, move.to, 100 * observed[k], 100 * model[k],
    dice === null ? "" : 100 * dice, shared, extra.combos, missing.combos, ...to, ...shape, ...gaps,
    100 * scores[0], 100 * scores[1]]);
}

function groupTable(rows) {
  const byName = handGroups(rows);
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
  const {observed,model,scores,rows} = rangeOverlap(hands,ref[spot],i=>firstMix(n,i),spot);
  const differences = nextBest && [0,0,0,0];
  rows.forEach((row,i) => {
    const {h,v,q} = row;
    const w = comboCount(h) / 1326;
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
    Object.assign(row,{gaps,optimized});
  });
  const [overlap] = scores;
  const byAction = model.map((p,k) => {
    const extra = actionTotals(rows, k, 1), missing = actionTotals(rows, k, -1);
    assert(Math.abs((extra.combos - missing.combos) / 1326 - (p - observed[k])) < 1e-8);
    return { extra, missing };
  });
  for (const side of ["extra", "missing"])
    assert(Math.abs(sum(byAction.map(a => a[side].combos)) / 1326 + overlap - 1) < .0001);
  if (differences) assert(Math.abs(sum(differences) + overlap - 1) < .0001);
  const reach = [0,0,0];
  for (const a of n.actions) reach[bin[a.move]] += a.frequency;
  console.log(seatText(spot).padEnd(9), "|", rates(observed), "|", rates(model), "|", rates(scores), "|", id);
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
  if (csv) {
    assert(direct, "Full field required: " + spot);
    for (const k of actor || opener === "SB" ? [1,2] : [2])
      actionRow(spot, n, open, k, rows, observed, model, scores, byAction[k]);
  }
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
  for (const row of report) console.log(seatText(row.spot).padEnd(9), "|", pct(1-row.scores[0]), rates(row.differences));
}
if (csv) {
  assert.equal(report.length, spots.length);
  const fmt = v => typeof v === "number" ? +v.toFixed(6) : v;
  await writeFile(csv, actionRows.map(r => r.map(fmt).join(",") + "\n").join(""), {flag:"wx"});
}
if (out) {
  assert.equal(report.length, spots.length, "Export only after all 17 decisions are present");
  await writeFile(out, JSON.stringify({ source, revisions, report },
    (k, v) => typeof v === "number" ? +v.toFixed(6) : v, 2) + "\n", { flag: "wx" });
}
