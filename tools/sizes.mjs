import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { seats } from "../viewer/strategy.js";
import { rankPairs } from "./raise-grid.mjs";
import { handRows } from "./raise-hands.mjs";

const args = process.argv.slice(2);
const out = args.find(a => a.startsWith("--out="))?.slice(6);
const folders = args.filter(a => !a.startsWith("--"));
const includeHands = args.includes("--hands");
assert(folders.length && args.every(a => !a.startsWith("--") || ["--all","--hands","--out="+out].includes(a)),
  "node tools/sizes.mjs <scan directory> [...] [--all] [--hands] [--out=report.json]");
const groups = new Map(), menus = [];
const f = (p,n=5) => p.toFixed(n);
const rate = p => f(p * 100,1).padStart(5);
const fmt = v => f(v,5).padStart(8);
const spread = vs => Math.max(...vs) - Math.min(...vs);
const close = (a,b,eps=1e-6) => assert(Math.abs(a-b) < eps, a + " vs " + b);
let context;
for (const folder of folders) {
  const files = JSON.parse(await readFile(join(folder, "scan.json")));
  for (const [name, sha] of Object.entries(files)) {
    assert.equal(basename(name), name);
    const bytes = await readFile(join(folder,name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha);
    const r = JSON.parse(bytes);
    context ??= r.context;
    assert.deepEqual(context, r.context, "Compare only matched scans");
    const { defender, flat, swapPosition, summary, trend, lines, solution } = r;
    assert(solution.id === name && solution.history.length === context.accuracy.rounds + 1);
    assert(seats.indexOf(defender) > seats.indexOf(context.opener));
    const { defenderEv, openerEv, rake, actions, gain } = summary;
    const first = solution.nodes.find(n => n.id === solution.nodes[0].id + "-" + defender);
    assert(first.actor === defender && first.level === 2);
    assert(gain >= -1e-7);
    if (context.field) assert.equal(rake, null);
    else {
      close(defenderEv + openerEv + rake, first.pot);
      assert(rake >= -1e-7 && rake <= context.cap + 1e-7);
      if (!context.rake) close(rake, 0, 1e-8);
    }
    close(trend.at(-1).defender, defenderEv);
    close(trend.at(-1).opener, openerEv);
    const freq = (as,m) => as.filter(a => a.move === m).reduce((s,a) => s+a.frequency,0);
    const dist = as => {
      close(as.reduce((s,a) => s+a.frequency,0),1);
      return [freq(as,"Fold"),freq(as,"Call"),freq(as,"ThreeBet")+freq(as,"FourBet"),freq(as,"Jam")];
    };
    const initial = dist(actions);
    const paths = actions.filter(a => a.move === "ThreeBet").map(a => ({
      to: a.to, frequency: a.frequency, passed: context.field ? a.passed : 1, reply: dist(a.next),
      fours: a.next.filter(b => b.move === "FourBet").map(b => ({
        to: b.to, frequency: b.frequency, reply: dist(b.next)
      }))
    }));
    assert.deepEqual(paths.map(p => [p.to,p.fours.map(b => b.to)]),lines.map(l => [l.threeBet,l.fourBets]));
    const recent = trend.filter(t => t.round > 0).slice(-3);
    const row = { defenderEv, openerEv, rake, gain, initial, delta: solution.history.at(-1).rangeDelta,
      defenderSpread: recent.length === 3 ? spread(recent.map(v => v.defender)) : null,
      openerSpread: recent.length === 3 ? spread(recent.map(v => v.opener)) : null };
    const key = [defender, flat ? "flat" : "no-flat", swapPosition ? "swapped" : "actual"].join("/");
    if (paths.length > 1 || paths[0].fours.length > 1) {
      menus.push({ defender, flat, swapPosition, paths, ...row });
      continue;
    }
    assert(paths.every(p => Number.isFinite(p.passed) && p.passed >= 0 && p.passed <= 1 + 1e-7));
    const [{ to: three, passed, reply, fours: [{ to: four, reply: afterFour }] }] = paths;
    if (!groups.has(key)) groups.set(key, { defender, flat, swapPosition, fixed: [] });
    const list = groups.get(key).fixed;
    assert(!list.some(v => v.three === three && v.four === four), "Duplicate pair in " + key);
    const point = { three, four, passed, reply, afterFour, ...row };
    if (includeHands && flat && !swapPosition) point.hands = handRows(solution,first,point);
    list.push(point);
  }
}
assert(context);
console.log(context.stack + "bb", context.source, context.open, "rake", rate(context.rake), "cap", context.cap, "seed", context.chance.seed,
  "flops", context.chance.flops, "public", context.chance.publicFlops ?? 1,
  "turn", context.chance.turns ?? "-", "steps", context.accuracy.postflop ?? context.accuracy.headsUp,
  "rounds", context.accuracy.rounds);
const results = [];
for (const [id, group] of [...groups].sort()) {
  const { fixed } = group;
  fixed.sort((a,b) => a.three-b.three || a.four-b.four);
  const rank = rankPairs(fixed);
  const picks = rank.picks.map(i => fixed[i]);
  const selected = fixed[rank.selected], robust = fixed[rank.robust];
  results.push({ ...group, ...rank });
  console.log(id, "vs best opener", selected.three, "/", selected.four, "lower envelope", robust.three, "/", robust.four);
  console.log("    3b    4b  defEV   openEV  3b%  fold% call%   4b%  jam%  gain    last3 spread (D/O)");
  for (const v of args.includes("--all") ? fixed : picks) {
    const mark = v === selected ? "*" : picks.includes(v) ? "+" : " ";
    console.log(mark, f(v.three,1).padStart(4), f(v.four,1).padStart(5), fmt(v.defenderEv), fmt(v.openerEv),
      rate(v.initial[2]), ...v.reply.map(rate), fmt(v.gain), ...[v.defenderSpread,v.openerSpread].map(x => x == null ? "-" : fmt(x)));
  }
}
for (const row of menus) {
  const raised = row.paths.reduce((n,p) => n+p.frequency,0);
  const mean = row.paths.reduce((n,p) => n+p.to*p.frequency,0) / raised;
  close(raised,row.initial[2]);
  console.log(row.defender, row.swapPosition ? "swapped" : "actual", row.flat ? "flat" : "no-flat",
    "EV",fmt(row.defenderEv),fmt(row.openerEv),"gain",fmt(row.gain),"3b%",rate(raised),
    "mean",raised ? f(mean,2) : "-");
  for (const p of row.paths)
    console.log("  ",p.to, rate(p.frequency),"of 3b",raised ? rate(p.frequency/raised) : "-", "reply",p.reply.map(rate).join(" "),
      "4bets",p.fours.map(q => q.to + "@" + rate(q.frequency)).join(", "));
}
if (out) await writeFile(out, JSON.stringify({ context, results, menus },
  (_,x) => typeof x === "number" ? +x.toFixed(8) : x) + "\n");
