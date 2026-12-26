import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { comboCount, groupKey, seats } from "../viewer/strategy.js";
import { directReach } from "./fold-response.mjs";
import { handGroups } from "./hand-groups.mjs";
import { contrastBets, alternateSeed, sizingConfig, checkFieldSizes } from "./size-config.mjs";

const [library,out,...folders] = process.argv.slice(2);
if (!folders.length) throw Error("node tools/size-parts.mjs library <output.json|-> <CO scan folders...>");
const cfg = JSON.parse(await readFile(join(library,"data/index.json")));
const plan = JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
const source = cfg.entries.find(e => e.stack === plan.stack && groupKey(e) === plan.opening);
assert(source?.field && cfg.threeWay.squeezePlusCallStack === plan.stack);
const seeds = [cfg.chance.seed,alternateSeed];
const screen = await sizingConfig(1);
const fine = await sizingConfig(1,true);
const sum = xs => xs.reduce((a,b) => a+b,0);
const near = (a,b,eps=1e-5) => assert(Math.abs(a-b)<eps,a+" vs "+b);
const points = new Map();

function measure(r) {
  const {solution:tree,defender,summary} = r;
  const node = tree.nodes.find(n => n.id === tree.nodes[0].id+"-"+defender);
  assert.deepEqual(node.actions.map(a=>a.move),["Fold","Call","ThreeBet","Jam"]);
  const reach = directReach(cfg.hands,tree,node);
  const mass = reach.map((p,i) => p*comboCount(cfg.hands[i])/1326);
  const total = sum(mass);
  near(total,node.probability);
  const hands = cfg.hands.map((h,i) => {
    const weight = mass[i]/total;
    const mix = node.actions.map(a=>a.mix[i]);
    near(sum(mix),1,.000021);
    near(node.actions[0].ev[i],0);
    return {h,weight,mix,ev:mix.map((p,j)=>weight*p*node.actions[j].ev[i])};
  });
  // Preserve the exact aggregate from the solve for the all-fold event.
  // Frequencies of the defender, later folds, and opener are conditional
  // on successive parts of the path. All amounts start before the 3-bet.
  const actions = summary.actions;
  const frequency = actions.map(a=>a.frequency);
  const payoff = actions.map((a,j)=>{
    near(sum(hands.map(h=>h.weight*h.mix[j])),a.frequency);
    return sum(hands.map(h=>h.ev[j]));
  });
  near(sum(payoff),summary.defenderEv,.00003);
  const t = actions[2];
  const folds = t.passed*t.next.find(a=>a.move==="Fold").frequency;
  const won = t.frequency*folds*node.pot;
  const parts = {call:payoff[1],won,continued:payoff[2]-won,jam:payoff[3]};
  const groups = {};
  const byName = handGroups(hands);
  for (const [key,rows] of byName) {
    const weight = sum(rows.map(h=>h.weight));
    const raise = sum(rows.map(h=>h.weight*h.mix[2]))/weight;
    groups[key] = {weight,raise,ev:sum(rows.map(h=>sum(h.ev)))};
  }
  near(sum(Object.values(groups).map(g=>g.ev)),summary.defenderEv,.00003);
  const premium = Object.fromEntries(byName.get("QQ+ / AK").map(({h,weight,mix,ev})=>
    [h,{weight,mix,ev:sum(ev),raise:ev[2]}]));
  return {three:t.to,four:t.next.find(a=>a.move==="FourBet").to,
    ev:summary.defenderEv,frequency,folds,parts,groups,premium};
}

for (const dir of folders) {
  const files = JSON.parse(await readFile(join(dir,"scan.json")));
  for (const [name,digest] of Object.entries(files)) {
    assert(name === basename(name));
    const bytes = await readFile(join(dir,name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),digest);
    const r = JSON.parse(bytes);
    if (!r.flat || r.swapPosition || r.lines.length!==1) continue;
    const [{threeBet:t,fourBets}] = r.lines;
    if (!contrastBets.includes(t) || fourBets.length!==1 || fourBets[0]!==2*t) continue;
    const c = r.context;
    assert(c.source === plan.opening && c.stack === plan.stack && c.digest === source.digest);
    assert(c.opener === source.opener && c.open === cfg.sizing.opens[seats.indexOf(c.opener)]);
    assert(cfg.rake === c.rake && cfg.cap === c.cap && seeds.includes(c.chance.seed));
    assert(c.algorithm === (c.field ? "field-sizes-1" : "direct-sizes-2"));
    const preset = c.chance.publicFlops ? fine : screen;
    const kind = c.field ? (preset===fine ? "field-fine" : "field") : preset===fine ? "fine" : "direct";
    const {postflop,turns,publicFlops} = preset.focus;
    assert.deepEqual(c.chance,{...preset.chance,seed:c.chance.seed,turns,...(publicFlops ? {publicFlops} : {})});
    if (c.field) {
      checkFieldSizes(cfg,c);
      assert.equal(c.samples,preset.threeWay.samples);
      assert.deepEqual(c.accuracy,{...preset.threeWay.accuracy,headsUp:postflop});
    } else assert.deepEqual(c.accuracy,{...preset.accuracy,postflop});
    const key = [kind,c.chance.seed,r.defender,t].join("/");
    assert(!points.has(key),"Duplicate "+key);
    const point = measure(r);
    assert(point.three === t && point.four === 2*t);
    points.set(key,{context:c,point});
  }
}

const cases = [];
const mbb = x => (x*1000).toFixed(3);
console.log("CO 7.5 -> 11.5, 4-bet 2x. EV change (mbb): total | flat / win pre / continue / jam | QQ+ AK / others");
const kinds = ["direct","field","fine"];
if ([...points.keys()].some(k=>k.startsWith("field-fine/"))) kinds.push("field-fine");
for (const kind of kinds) {
  for (const seed of seeds) {
    for (const seat of plan.searches[0].defenders) {
      const pair = contrastBets.map(t=>points.get([kind,seed,seat,t].join("/")));
      if (out==="-" && !pair.every(Boolean)) continue;
      assert(pair.every(Boolean),"Missing "+[kind,seed,seat].join("/"));
      assert.deepEqual(pair[0].context,pair[1].context);
      const [a,b] = pair.map(r=>r.point);
      const change = b.ev-a.ev;
      const parts = Object.fromEntries(Object.keys(a.parts).map(k=>[k,b.parts[k]-a.parts[k]]));
      const groups = Object.fromEntries(Object.keys(a.groups).map(k=>{
        near(a.groups[k].weight,b.groups[k].weight);
        return [k,b.groups[k].ev-a.groups[k].ev];
      }));
      near(sum(Object.values(parts)),change,.00005);
      near(sum(Object.values(groups)),change,.00005);
      const premium = groups["QQ+ / AK"];
      console.log(kind,seed,seat,mbb(change),"|",...Object.values(parts).map(mbb),"|",mbb(premium),mbb(change-premium));
      const strong = Object.entries(b.premium).map(([h,p])=>[h,p.ev-a.premium[h].ev]);
      near(sum(strong.map(([,x])=>x)),premium);
      console.log("   ",strong.map(([h,x])=>h+" "+mbb(x)).join("  "));
      cases.push({kind,seed,seat,context:pair[0].context,small:a,large:b,change,parts,groups});
    }
  }
}
if (out!=="-") await writeFile(out,JSON.stringify({cases},(_,v)=>typeof v==="number"?+v.toFixed(8):v)+"\n");
