import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// Tie optional annotations to the complete grid, including the two sets
// of 169-hand strategies. Ignore file formatting and platform line ends.
export const gridDigest = report => createHash("sha256").update(JSON.stringify(report)).digest("hex");

// The first study is used by the guide, the detail view and the CLI.
// Allow a higher resolution field estimate only alongside matched controls.
export function orderedModels(models, defenders) {
  const {field,direct,fine,"field-fine":high} = Object.fromEntries(models.map(m => [m.kind,m]));
  const order = high ? ["field-fine","field","fine","direct"] : ["field","direct","fine"];
  assert(models.length && models.every(m => order.includes(m.kind)));
  assert.equal(new Set(models.map(m => m.kind)).size,models.length);
  if (fine) {
    assert(direct && fine.chance.seed === direct.chance.seed && fine.chance.turns === direct.chance.turns);
    assert(fine.chance.flops > direct.chance.flops && fine.chance.publicFlops > (direct.chance.publicFlops ?? 1));
    assert(fine.accuracy.postflop > direct.accuracy.postflop && fine.accuracy.rounds > direct.accuracy.rounds);
    if (fine.alternate) assert.equal(fine.alternate.seed,direct.alternate?.seed);
  }
  function sameAmounts(a,b) {
    for (const d of defenders) {
      const grid = m => m.groups[d].map(p => [p.three,p.four]);
      assert.deepEqual(grid(a),grid(b),"Keep both size menus identical for "+d);
    }
  }
  function sameSample(a,b) {
    assert.deepEqual(a.chance,b.chance,"Keep the deal sample identical");
    if (a.alternate && b.alternate) assert.equal(a.alternate.seed,b.alternate.seed);
    assert.equal(a.accuracy.headsUp,b.accuracy.postflop);
    assert.equal(a.accuracy.rounds,b.accuracy.rounds);
    sameAmounts(a,b);
  }
  if (field && direct) sameSample(field,direct);
  if (high) {
    assert(high.alternate && field?.alternate && fine?.alternate,"Pair all four studies");
    assert.equal(high.samples,field.samples);
    sameSample(high,fine);
    sameAmounts(high,field);
  }
  return models.toSorted((a,b) => order.indexOf(a.kind)-order.indexOf(b.kind));
}

const best = (rows, value) => rows.reduce((a,b) => value(b) > value(a) ? b : a);
export function rankPairs(fixed) {
  const byThree = Map.groupBy(fixed, v => v.three);
  // Choose a single 4-bet for the opener at each 3-bet amount. Then
  // compare ex-ante defender values at the same decision, including folds.
  const picks = [...byThree.values()].map(list => best(list, v => v.openerEv));
  const selected = best(picks, v => v.defenderEv);
  const floor = [...byThree.values()].map(list => best(list, v => -v.defenderEv));
  const robust = best(floor, v => v.defenderEv);
  return { picks: picks.map(v => fixed.indexOf(v)), selected: fixed.indexOf(selected), robust: fixed.indexOf(robust) };
}

export function checkGrid(fixed, open, standard) {
  const seen = new Set();
  let baseline = -1;
  for (const [i,p] of fixed.entries()) {
    const {three, four, initial, passed, reply, afterFour} = p;
    assert(three >= 2*open-1 && four + 1e-9 >= 2*three-open && four < 100);
    if (i) {
      const prev = fixed[i-1];
      assert(three > prev.three || three === prev.three && four > prev.four,"Ascending sizing grid required");
    }
    assert(!seen.has(three+"/"+four));
    seen.add(three+"/"+four);
    if (three === standard.three && four === standard.four) baseline = i;
    assert([p.defenderEv, p.openerEv, p.gain, p.delta, passed].every(Number.isFinite));
    assert(p.gain >= -1e-7 && p.delta >= 0 && p.delta <= 1 && passed >= 0 && passed <= 1.000001);
    for (const v of [p.defenderSpread,p.openerSpread]) assert(v == null || Number.isFinite(v) && v >= 0);
    for (const vs of [initial,reply,afterFour]) {
      assert(vs.length === 4 && vs.every(x => x >= 0 && x <= 1.000001));
      assert(Math.abs(vs.reduce((s,x) => s+x,0) - 1) < 1e-5);
    }
  }
  assert(baseline !== -1, "Missing the original size pair");
  const rank = rankPairs(fixed);
  assert(rank.picks.length >= 2);
  for (const i of rank.picks)
    assert(fixed.filter(r => r.three === fixed[i].three).length >= 2, "One 4-bet size gives no comparison");
  return {fixed, baseline, ...rank};
}

// Compare size restrictions at the *same* decision. In each sample,
// consider the opener's preferred reply and the least profitable reply
// for the defender as distinct scenarios. Only compare EVs within a
// scenario, without pooling the two seats' payoffs or the two samples.
export function rankedSamples(primary, alternate) {
  const grid = g => g.fixed.map(p => [p.three,p.four]);
  assert.deepEqual(grid(primary),grid(alternate),"Matched 3-bet and 4-bet grids required");
  const trials = [primary,alternate];
  const preferred = trials.map(g => g.picks.map(i => g.fixed[i]));
  const byThree = trials.map(g => Map.groupBy(g.fixed, p => p.three));
  function byLoss(options) {
    const maxima = options[0].values.map((_,i) => Math.max(...options.map(o => o.values[i])));
    const score = options.map(({row,values}) => {
      const losses = values.map((v,i) => maxima[i]-v);
      return {row, losses, worst:Math.max(...losses), sum:losses.reduce((a,b) => a+b,0)};
    });
    // Ties in both criteria keep the smaller amount (ascending input).
    return score.sort((a,b) => a.worst-b.worst || a.sum-b.sum);
  }
  const rows = preferred[0].map(({three},i) => {
    const options = byThree.map(g => g.get(three));
    const [four] = byLoss(options[0].map((p,j) =>
      ({row:p.four, values:options.map(list => list[j].openerEv)})));
    const values = preferred.flatMap((list,k) => [
      list[i].defenderEv,Math.min(...options[k].map(p => p.defenderEv))
    ]);
    return {row:{three, four:four.row, openerLoss:four.worst},values};
  });
  return byLoss(rows).map(({row,worst,losses}) => ({...row,defenderLoss:worst,losses}));
}

export function compareSamples(primary, alternate) {
  const [choice] = rankedSamples(primary,alternate);
  const other = alternate.fixed[alternate.selected];
  return {...choice,alternate:[other.three,other.four]};
}

// Keep the original per-spot baselines even if a better amount is not
// available everywhere. A missing amount has no measured payoff.
export function sharedChoices(menus, unrestricted = menus) {
  assert(menus.length && menus.every(m => m.length));
  assert.equal(menus.length,unrestricted.length);
  const maps = menus.map(list => {
    const map = new Map(list.map(p => [p.rule,p]));
    assert.equal(map.size,list.length);
    for (const {losses} of list)
      assert(losses.length && losses.every(x => Number.isFinite(x) && x >= 0));
    return map;
  });
  const separate = unrestricted.map(list => Math.min(...list.map(p => Math.max(...p.losses))));
  const results = [];
  for (const rule of maps[0].keys()) {
    const cells = maps.map(m => m.get(rule));
    if (cells.some(c => !c)) continue;
    const losses = cells.flatMap(p => p.losses);
    const excess = cells.map((p,i) => Math.max(...p.losses) - separate[i]);
    assert(excess.every(v => Number.isFinite(v) && v >= 0));
    results.push({rule,amounts:cells.map(p => p.amount),worst:Math.max(...losses),
      sum:losses.reduce((n,x) => n+x,0),bySpot:cells.map(p=>Math.max(...p.losses)),excess});
  }
  return results.sort((a,b) => a.worst-b.worst || a.sum-b.sum || a.amounts[0]-b.amounts[0]);
}
