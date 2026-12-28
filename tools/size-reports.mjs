import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { seats, groupKey, responders } from "../viewer/strategy.js";
import { fourBetAt } from "../viewer/sizes.js";
import { checkGrid, rankedSamples, orderedModels, gridDigest } from "./raise-grid.mjs";
import { splitHands } from "./raise-hands.mjs";
import { openingChecks } from "./size-config.mjs";
import { seatOptions } from "./seat-options.mjs";

// Read from the same validated model, grid and rankings as the detail card.
// Do not send the much larger EV tables for every seat on the first visit.
export function sizeGuide(files) {
  const rows = [];
  for (const opener of seats.slice(0,-1)) {
    const raises = files.get(opener)?.raises;
    if (!raises) continue;
    const {kind,groups} = raises.models[0];
    for (const defender of responders(opener)) {
      const g = groups[defender];
      const pair = p => [p.three,p.four];
      const standard = pair(g.fixed[g.baseline]);
      rows.push({opener,defender,open:raises.open,kind,samples:g.second ? 2 : 1,
        standard,pick:pair(g.ranked?.[0] ?? g.fixed[g.selected]),
        reply:fourBetAt(g,standard[0]).four});
    }
  }
  return rows.length ? rows : undefined;
}

// Only aggregate like-for-like simple models across all five openers.
// Derive the phone summary from the very same menus as seat-sizes.mjs.
export function seatGuide(files) {
  const summary={};
  const seeds=new Set();
  for (const kind of ["field","direct"]) {
    const games=[];
    for (const opener of seats.slice(0,-1)) {
      const r=files.get(opener)?.raises;
      const model=r?.models.find(m=>m.kind===(opener==="SB"?"direct":kind));
      if (!model || model.secondSeed==null) return;
      seeds.add(model.chance.seed+"/"+model.secondSeed);
      for (const defender of responders(opener)) {
        const g=model.groups[defender];
        games.push({opener,defender,open:r.open,three:g.fixed[g.baseline].three,
          samples:[g,g.second],ranked:g.ranked});
      }
    }
    summary[kind]=seatOptions(games,{strict:false}).filter(r=>r.rivals.length>1)
      .map(({seat,action,rivals,choices:[best]})=>({
        seat,action,rivals,
        ...(best && {rule:best.rule,amounts:best.amounts,worst:+best.worst.toFixed(8),
          extra:+Math.max(...best.excess).toFixed(8)})
      }));
  }
  if (seeds.size===1) return summary;
}

// Keep the phone's initial catalogue small. Each optional report is keyed
// to the model it actually used and loaded only when its opener is requested.
export async function sizeReports(catalog, library, strict, rangeFiles = new Map()) {
  const files = new Map();
  const get = opener => {
    if (!files.has(opener)) files.set(opener, { opener, stack: 100 });
    return files.get(opener);
  };
  function matched(group, digest) {
    return catalog.entries.some(e => e.stack === 100 && groupKey(e) === group && e.digest === digest);
  }
  async function read(name, add) {
    const local = join(library, name + ".json");
    const path = existsSync(local) ? local : new URL("../benchmarks/" + name + "-nl50-100.json", import.meta.url);
    if (!existsSync(path)) return;
    const data = JSON.parse(await readFile(path));
    if (!await add(data) && strict && path === local)
      throw Error("Regenerate the " + name + " comparison for this library.");
  }
  await read("opens", ({stack, amounts, reports}) => {
    assert.equal(stack, 100);
    assert.deepEqual(amounts, [...new Set(amounts)].sort((a,b) => a-b));
    const groups = Map.groupBy(reports, row => row.opener);
    assert.deepEqual([...groups.keys()].sort(), seats.slice(0,-1).sort());
    const repeated = reports.filter(r=>r.alternate);
    const seed = repeated[0]?.alternate.seed;
    if (repeated.length) assert(Number.isInteger(seed) && seed!==catalog.chance.seed);
    let exact = true;
    for (const [opener, rows] of groups) {
      const base = rows.filter(r => r.baseline);
      assert.equal(base.length, 1);
      if (!matched(opener, base[0].digest)) { exact = false; continue; }
      assert.equal(base[0].amount, catalog.sizing.opens[seats.indexOf(opener)]);
      assert.deepEqual(rows.map(r => r.amount), amounts);
      if (repeated.length) {
        const selected = openingChecks(rows,opener,base[0].amount,catalog.sizing.opens);
        for (const r of rows) {
          assert.equal(!!r.alternate,selected.has(r.amount),"Missing or unexpected alternate opening");
          if (!r.alternate) continue;
          const {initial,bb} = r.alternate;
          assert.equal(r.alternate.seed,seed);
          assert(Number.isFinite(initial.ev) && initial.handEv.length===catalog.hands.length && initial.handEv.every(Number.isFinite));
          for (const {shares} of [initial,bb]) {
            assert(shares.length===3 && shares.every(v=>v>=0 && v<=1));
            assert(Math.abs(shares.reduce((s,p)=>s+p,0)-1)<1e-5);
          }
        }
      }
      for (const {amount, details} of rows) {
        assert.equal(details[opener].to, amount);
        for (const seat of [opener, ...responders(opener)]) {
          const {to, four, shares, ev, call, raise, handEv} = details[seat];
          if (seat !== opener) assert(to > amount && four > to && four < stack);
          assert(shares.length === 3 && Math.abs(shares.reduce((s,p) => s+p) - 1) < 1e-5);
          assert(Number.isFinite(ev) && [call,raise,handEv].every(v => v.length === catalog.hands.length && v.every(Number.isFinite)));
          assert(call.every((v,i) => v >= 0 && raise[i] >= 0 && v + raise[i] <= 1.00001));
        }
      }
      get(opener).opens = rows.map(({amount, baseline, gain, rangeDelta, details, alternate}) =>
        ({amount, baseline, anchor:catalog.sizing.opens.includes(amount), gain, rangeDelta, details,
          second:alternate?.initial, secondBB:alternate?.bb.shares}));
    }
    return exact;
  });
  await read("raises", async grid => {
    const {stack,reports} = grid;
    assert.equal(stack,100);
    let reference;
    await read("size-agreement", data=>{
      if (data.grid!==gridDigest(grid)) return false;
      const {source}=data;
      assert(source.stack===stack && source.rake===catalog.rake && source.cap===catalog.cap);
      assert.equal(new URL(source.url).protocol,"https:");
      reference=data;
      return true;
    });
    let exact = true;
    for (const {opener,source,digest,open,standard,models} of reports) {
      if (!matched(source,digest)) { exact = false; continue; }
      assert(catalog.entries.some(e => e.stack === stack && groupKey(e) === source && e.opener === opener));
      assert.equal(open,catalog.sizing.opens[seats.indexOf(opener)]);
      assert(!get(opener).raises);
      const checked = orderedModels(models,responders(opener)).map(({kind,chance,accuracy,groups,alternate}) => {
        const checkedGroups = {};
        for (const seat of responders(opener)) {
          const group = checkGrid(groups[seat],open,standard[seat]);
          if (alternate) {
            assert(Number.isInteger(alternate.seed) && alternate.seed !== chance.seed);
            const second = checkGrid(alternate.groups[seat],open,standard[seat]);
            group.ranked = rankedSamples(group,second);
            group.second = second;
            const row=reference?.cases.find(c=>c.spot===opener+"-"+seat && c.kind===kind);
            if (row) {
              assert(row.open===open && row.digest===digest);
              assert.deepEqual(row.samples.map(s=>s.seed),[chance.seed,alternate.seed]);
              const base=group.fixed[group.baseline];
              const pairs=[base,group.ranked.find(p=>p.three===base.three),group.ranked[0]];
              group.agreement=row.samples.map(({standard,answer,both})=>
                [standard,answer,both].map(({three,four,scores,gaps},i)=>{
                  assert(three===pairs[i].three && four===pairs[i].four);
                  assert(scores.length===4 && scores.every(s=>s===null || s>=0 && s<=1.00001));
                  for (const k of ["extraFold","extraCall","missingRaise"]) assert(gaps[k]>=0 && gaps[k]<=1326);
                  return {three,four,scores,gaps};
                }));
            }
          }
          splitHands(group,opener,seat,kind,catalog.hands,rangeFiles,strict);
          checkedGroups[seat] = group;
        }
        return {kind,chance,accuracy,secondSeed:alternate?.seed,groups:checkedGroups};
      });
      get(opener).raises = {open,models:checked,reference:reference?.source};
    }
    return exact;
  });
  return files;
}
