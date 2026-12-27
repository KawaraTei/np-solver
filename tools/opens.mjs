import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { comboCount, expected, firstMix, profileFor, seats } from "../viewer/strategy.js";
import { directReach } from "./fold-response.mjs";
import { alternateSeed, openingChecks } from "./size-config.mjs";

const args = process.argv.slice(2);
const refine = args.includes("--tenths");
const [mode, config, root, base, out, repeat] = args.filter(s=>s!=="--tenths");
if (!root || !["prepare","repeat","report"].includes(mode))
  throw Error("node tools/opens.mjs [--tenths] prepare <config> <folder> [workers] | repeat <config> <second-folder> <report> [workers] | report <config> <folder> <library> <out.json> [second-folder]");
const cfg = JSON.parse(await readFile(config));
const depth = cfg.focus.stack;
assert(cfg.sizing.direct.stack === depth && depth === 100);
const standardAmounts = [...new Set(cfg.sizing.opens)].sort((a,b) => a-b);
const lo = Math.round(10*standardAmounts[0]), hi = Math.round(10*standardAmounts.at(-1));
const amounts = refine ? Array.from({length:hi-lo+1},(_,i)=>(lo+i)/10) : standardAmounts;
assert(standardAmounts.every(a=>amounts.includes(a)),"All standard openings must be on the comparison grid");
const positions = seats.slice(0,-1);
const tenth = n => Math.round(n * 10 + 1e-10) / 10;
const id = amount => "open-" + Math.round(amount * 10);
function profile(amount) {
  const p = structuredClone(cfg);
  // A one-size comparison for the basic game at each seat. Standard
  // amounts are read from the original library, without recomputation.
  p.stacks = [depth];
  if (refine) p.shareRunouts = true;
  p.seats = cfg.seats.filter(s => cfg.sizing.opens[seats.indexOf(s)] !== amount);
  delete p.threeWay;
  if (amount == null) return p;
  for (const line of p.sizing.direct.lines) {
    const index = seats.indexOf(line.opener);
    const before = line.threeBet;
    line.threeBet = tenth(before * amount / cfg.sizing.opens[index]);
    if (line.fourBet != null) line.fourBet = tenth(line.fourBet * line.threeBet / before);
  }
  p.sizing.opens.fill(amount);
  return p;
}
// Select from the first sample only. Keep the standard for the same
// EV denominator even if it is outside the two leaders.
function finalists(reports) {
  const pairs = new Map();
  for (const op of positions) {
    const rows = reports.filter(r=>r.opener===op);
    assert.deepEqual(rows.map(r=>r.amount),amounts);
    pairs.set(op,openingChecks(rows,op,cfg.sizing.opens[seats.indexOf(op)],standardAmounts));
  }
  return (op,amount)=>pairs.get(op).has(amount);
}
if (mode !== "report") {
  await mkdir(root, {recursive:true});
  const selected = mode === "repeat" && finalists(JSON.parse(await readFile(base)).reports);
  const workers = selected ? out : base;
  for (const a of selected ? [null,...amounts] : amounts) {
    const p = profile(a);
    if (selected) {
      assert.notEqual(p.chance.seed,alternateSeed);
      p.chance.seed = alternateSeed;
      p.shareRunouts = true;
      if (a != null) p.seats = p.seats.filter(s=>selected(s,a));
      if (!p.seats.length) continue;
    }
    if (workers) {
      p.workers = +workers;
      assert(Number.isInteger(p.workers) && p.workers >= 1 && p.workers <= 16);
    }
    const key = a == null ? "standard" : id(a);
    await writeFile(join(root,key+".json"),JSON.stringify(p,null,2)+"\n");
    console.log(key, p.seats.join(" "));
  }
  process.exit(0);
}
assert(out && base, "Specify a baseline library and output");
const catalog = async path => JSON.parse(await readFile(join(path,"data","index.json")));
const reference = await catalog(base);
const sum = v => v.reduce((s,x) => s+x,0);
const weights = reference.hands.map(h => comboCount(h)/1326);
const avg = vs => sum(vs.map((v,i) => v * weights[i]));
const settings = index => {
  const {rake,cap,limpRounds,chance,accuracy} = profileFor(index, depth);
  return {rake,cap,limpRounds,chance,accuracy};
};
const sizing = p => ({...p.sizing, direct:{...p.sizing.direct, lines:p.sizing.direct.lines.map(l =>
  ({...l, fourBet:l.fourBet ?? null}))}});
assert.deepEqual(reference.sizing, sizing(cfg), "Different sizing in the base library");
assert.equal(reference.hands.length,169);
const {stack,postflop,...chance} = cfg.focus;
assert.deepEqual(settings(reference),{rake:cfg.rake,cap:cfg.cap,limpRounds:cfg.limpRounds,
  chance:{...cfg.chance,...chance},accuracy:{...cfg.accuracy,postflop}});

async function readRow(path,index,opener,amount,baseline) {
  const entry = index.entries.find(e => e.stack === depth && e.opener === opener && !e.caller && !e.field);
  assert(entry && entry.file === basename(entry.file), "Missing " + amount + "bb " + opener);
  const raw = await readFile(join(path,"data",entry.file));
  assert.equal(createHash("sha256").update(raw).digest("hex"),entry.digest);
  const tree = JSON.parse(raw);
  const open = tree.nodes[0];
  assert(open.id === opener && open.actions.find(a => a.move === "Open").to === amount);
  const details = {};
  for (const n of tree.nodes.filter(n => n === open || n.id === opener + "-" + n.actor)) {
    const raise = n.actions.find(a => ["Open","ThreeBet"].includes(a.move));
    const four = n === open ? null : tree.nodes.find(x => x.id === raise.next).actions.find(a => a.move === "FourBet");
    const all = index.hands.map((_,i) => firstMix(n,i));
    const reach = n === open ? weights.map(() => 1) : directReach(index.hands, tree, n);
    const mass = avg(reach);
    assert(mass > 0 && Math.abs(mass - n.probability) < .00002);
    const reached = vs => avg(vs.map((v,i) => v * reach[i])) / mass;
    const shares = [0,1,2].map(k => reached(all.map(v => v[k])));
    const jam = n.actions.find(a => a.move === "Jam")?.frequency ?? 0;
    assert(Math.abs(shares[2] - raise.frequency - jam) < .00002, "Action frequency differs");
    const handEv = index.hands.map((_,i) => expected(n,i));
    const ev = reached(handEv);
    details[n.actor] = { to: raise.to, four: four?.to, shares, ev,
      call: all.map(v => v[1]), raise: all.map(v => v[2]), handEv };
  }
  assert.equal(Object.keys(details).length, seats.length - seats.indexOf(opener));
  const { gain, rangeDelta, round } = tree.history.at(-1);
  assert.equal(round, opener === "SB" ? cfg.limpRounds : cfg.accuracy.rounds);
  return {opener,amount,baseline,digest:entry.digest,gain,rangeDelta,details};
}

// The base reference supplies the original hand order, accuracy and sizes.
// In the second run only the seed changes, including for the standard amount.
async function study(folder,referencePath,seed,selected) {
  const conditions = settings(reference);
  conditions.chance = {...conditions.chance,seed};
  const checked = new Map();
  const reports = [];
  for (const amount of amounts) for (const opener of positions) {
    if (selected && !selected(opener,amount)) continue;
    const baseline = amount===cfg.sizing.opens[seats.indexOf(opener)];
    const path = baseline ? referencePath : join(folder,id(amount));
    if (!checked.has(path)) {
      const data = path===base ? reference : await catalog(path);
      assert.deepEqual(settings(data),conditions,"Different chance, rake or accuracy for "+path);
      assert.deepEqual(data.hands,reference.hands);
      assert.deepEqual(data.sizing,sizing(baseline ? cfg : profile(amount)));
      checked.set(path,data);
    }
    reports.push(await readRow(path,checked.get(path),opener,amount,baseline));
  }
  return reports;
}

const reports = await study(root,base,cfg.chance.seed);
if (repeat) {
  assert.notEqual(cfg.chance.seed,alternateSeed);
  const other = await study(repeat,join(repeat,"standard"),alternateSeed,finalists(reports));
  for (const {opener,amount,digest,gain,rangeDelta,details} of other) {
    const match = reports.find(r=>r.opener===opener && r.amount===amount);
    for (const [key,{to,four}] of Object.entries(details))
      assert.deepEqual([to,four],[match.details[key].to,match.details[key].four]);
    const {ev,shares,handEv} = details[opener];
    match.alternate = {seed:alternateSeed,digest,gain,rangeDelta,
      initial:{ev,shares,handEv},bb:{ev:details.BB.ev,shares:details.BB.shares}};
  }
}
for (const op of positions) {
  const rows = reports.filter(r => r.opener === op);
  const standard = rows.find(r=>r.baseline);
  for (const r of rows) {
    const v = r.details[op];
    console.log(op.padEnd(3), r.baseline ? "*" : " ", r.amount.toFixed(1),
      "raise", (100*v.shares[2]).toFixed(2), "limp", (100*v.shares[1]).toFixed(2),
      "EV", v.ev.toFixed(6), "gain",r.gain.toFixed(6),
      "BB", r.details.BB.to, "4bet",r.details.BB.four, "BB call", (100*r.details.BB.shares[1]).toFixed(2));
    if (r.alternate) {
      const {initial,bb,seed} = r.alternate;
      console.log("   paired",seed,op,r.amount,"open", (initial.shares[2]*100).toFixed(2),"BB call",(bb.shares[1]*100).toFixed(2),
        "EV",initial.ev.toFixed(6),"vs standard",(v.ev-standard.details[op].ev).toFixed(6),
        (initial.ev-standard.alternate.initial.ev).toFixed(6));
    }
  }
}
await writeFile(out, JSON.stringify({stack:depth, amounts, reports},
  (_,x) => typeof x === "number" ? +x.toFixed(7) : x)+"\n");
