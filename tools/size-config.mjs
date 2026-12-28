import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { directId, groupKey, responders } from "../viewer/strategy.js";

// Compare independent chance samples while keeping the source opening locked.
export const alternateSeed = 2701;
// Hold CO's reply at twice the raise when comparing position or precision.
export const contrastBets = [7.5,11.5];

// Freeze the first paired choices *before* searching around them. The
// spacing report re-ranks the original menu and checks the stored centres.
function windowAt(kind,three,min=three-0.5,max=three+0.5) {
  return {kind,three,min,max};
}
const blind = windowAt("field",11.5,9.5,13.5);
export const searchWindows = {
  UTG:{HJ:windowAt("direct",7.5),CO:windowAt("direct",7.5),BTN:windowAt("direct",7.5),
    SB:windowAt("direct",10),BB:windowAt("direct",13.5)},
  HJ:{CO:windowAt("direct",9.5),BTN:windowAt("field",6.5),
    SB:windowAt("field",11.5),BB:windowAt("field",13.5)},
  CO:{BTN:windowAt("field",7.5,6.5,9.5),SB:blind,BB:blind},
  BTN:{SB:windowAt("field",9.5),BB:blind},
  SB:{BB:windowAt("direct",11.5)}
};

// Select aggregate, first-sample values at the same precision used for
// storing the report, so rerunning from the full trees selects the same rows.
export function openingChecks(rows,opener,standard,anchors) {
  const value = r => +r.details[opener].ev.toFixed(7);
  assert(rows.every(r=>Number.isFinite(value(r))));
  const ranked = [...rows].sort((a,b)=>value(b)-value(a));
  const initial = ranked.filter(r=>anchors.includes(r.amount));
  assert(anchors.every(a=>initial.some(r=>r.amount===a)));
  return new Set([standard,...[...initial.slice(0,2),...ranked.slice(0,2)].map(r=>r.amount)]);
}

export async function loadOpening(lib, dir, context) {
  const { stack, opener, source, digest, open } = context;
  assert.equal(source,directId(lib,opener));
  const entry = lib.data.entries.find(e => e.stack === stack && groupKey(e) === source);
  assert(entry && entry.digest === digest && basename(entry.file) === entry.file, "Opening range differs");
  const raw = await readFile(join(dir,entry.file));
  assert.equal(createHash("sha256").update(raw).digest("hex"),digest);
  const tree = JSON.parse(raw);
  const nodes = new Map(tree.nodes.map(n => [n.id,n]));
  assert.equal(nodes.get(source).actions.find(a => a.move === "Open").to, open);
  const standard = {};
  // Follow the real tree. A cold 4-bet by a later blind is not the
  // opener's ordinary 4-bet, even when both are the same size.
  for (const d of responders(opener)) {
    const first = nodes.get(directId(lib,opener,d));
    const three = first.actions.find(a => a.move === "ThreeBet");
    let n = nodes.get(three.next);
    while (n.actor !== opener) n = nodes.get(n.actions.find(a => a.move === "Fold").next);
    standard[d] = {three:three.to, four:n.actions.find(a => a.move === "FourBet").to};
  }
  return { opener,source,digest,open,standard,models:[] };
}

// A fixed opening study records only the raise lines used by this tree.
export function checkFieldSizes(catalog,context) {
  const {sbIsolation,direct,...sizing} = catalog.sizing;
  const {opener,stack} = context;
  const lines = direct?.lines.filter(l=>l.opener===opener) ?? [];
  if (direct?.stack===stack && lines.length) sizing.direct = {stack,lines};
  assert.deepEqual(context.sizing,sizing);
  const config = catalog.threeWay;
  assert.equal(context.squeeze,config.squeezePlusCallStack===stack ? null : config.squeeze);
}

// Published cash 100bb sizes, not training targets. The first seat in
// the six-handed game is labeled LJ in the sizing illustration.
// https://blog.gtowizard.com/ip-4-betting-in-deep-stacked-cash-games/
export async function blindExamples(co) {
  co ??= JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
  const coBets = co.searches.slice(1).map(s => {
    assert(s.defenders.length === 1 && s.threeBets.length === 1 && s.fourBets.length === 1);
    return [s.defenders[0],s.threeBets[0],s.fourBets[0]];
  });
  return {
    UTG:{open:2,bets:[["SB",10,19],["BB",12,24]]},
    HJ:{open:2,bets:[["SB",11,21],["BB",12,24]]},
    CO:{open:2.3,bets:coBets},
    BTN:{open:2.5,bets:[["SB",12,24],["BB",13,27]]}
  };
}

export async function sizingConfig(workers=3, fine=false) {
  assert(Number.isInteger(workers) && workers >= 1 && workers <= 16);
  const cfg = JSON.parse(await readFile(new URL("../config/nl50.json", import.meta.url)));
  assert.notEqual(cfg.chance.seed,alternateSeed);
  cfg.workers = workers;
  cfg.shareRunouts = true;
  assert.equal(cfg.focus.stack,100);
  cfg.chance.flops = fine ? 16 : 8;
  cfg.accuracy.rounds = fine ? 8 : 7;
  cfg.accuracy.preflop = fine ? 1500 : 750;
  cfg.focus = {stack:100,turns:3,postflop:fine ? 300 : 180};
  if (fine) cfg.focus.publicFlops = 4;
  Object.assign(cfg.threeWay.accuracy, fine ?
    { rounds:8, warmup:320, preflop:1200, sampleSteps:180, batch:512, draws:1536 } :
    { rounds:7, warmup:240, preflop:950, sampleSteps:120, batch:384, draws:1024 });
  return cfg;
}
