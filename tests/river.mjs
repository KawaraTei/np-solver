import assert from "node:assert/strict";
import { parseBoard, parseRange, combos, clashes, blocks, formatRange, strength } from "../viewer/river-cards.js";
import { solveRiver, RiverSolver } from "../viewer/river-solver.js";

function near(x, y, eps = 1e-9) {
  assert(Math.abs(x - y) < eps, x + " vs " + y);
}
const range = parseRange("99+, AJs+, KQo, A5s-A3s:40%, AcKc:0.3");
near(range.reduce((a, b) => a + b), 36 + 12 + 12 + 4.8 - .7);
assert.deepEqual(parseRange(formatRange(range)), range);
const mixed = parseRange("AA:0.3333333333333333, AcKd:0.0000000251, 65s:0.000000000000013");
assert.deepEqual(parseRange(formatRange(mixed)), mixed);
assert.throws(() => parseBoard("Ac Kd Qh 7s Ac"));
assert.throws(() => parseRange("AsAs"));
assert.throws(() => parseRange("QQ:1.2"));
const value = (board, name) => strength(parseBoard(board), combos.find(c => c.name === name));
assert(value("As2d3h4cKh", "5s2h") > value("As2d3h4cKh", "KsKd"));
assert(value("JsJhKdKc9d", "KhJd") > value("JsJhKdKc9d", "Jd9h"));
assert(value("AsKs9s3s2s", "Qs2d") > value("AsKs9s3s2s", "JsTs"));

// With three disjoint, strictly ordered combos this is Kuhn poker. The 1bb ante
// is already in the initial pot and must be removed to compare to the game value.
const kuhn = {board: "2s3d5c8h9s", pot:2, stack:1, rake:0, cap:0, target:0, iterations:2500,
  oop:"JcJd,QcQd,KcKd", ip:"JcJd,QcQd,KcKd"};
const toy = solveRiver(kuhn);
near(toy.status.ev[0] - 1, -1/18, .0001);
near(toy.status.ev[1] - 1, 1/18, .0001);
assert(toy.status.gap < .0003);
assert.equal(toy.nodes.length, 4);
console.log("Kuhn", toy.status.ev[0] - 1, "gap", toy.status.gap);
assert.throws(() => solveRiver({...kuhn, oop:"AsKs", ip:"AsKd"}));
assert.throws(() => solveRiver({...kuhn, oop:"2s3d"}));
const split = solveRiver({...kuhn, board:"AsKsQsJsTs", jam:false, raises:[], bets:[], rake:.05, cap:4, iterations:1});
near(split.status.ev[0], .95);
near(split.status.ev[1], .95);

function afterSmallBet(overrides) {
  const {nodes} = solveRiver({...kuhn, pot:5.5, stack:97.5, iterations:1, ...overrides});
  const first = nodes[0].actions[1];
  near(first.to, 1.82);
  return nodes[first.next].actions.slice(2).map(a => a.to);
}
assert.deepEqual(afterSmallBet({}), [6.39, 10.96, 97.5]);
assert.deepEqual(afterSmallBet({raises:[3]}), [5.46, 97.5]);
assert.deepEqual(afterSmallBet({raisePot:[1, 2, 100], stack:5}), [3.64, 5]);
assert.throws(() => afterSmallBet({raises:[3], raisePot:[50]}));

// A direct pair-by-pair calculation without the rank sweep verifies blockers,
// split pots, chip accounting (including uncalled raises) and path probabilities.
const sample = { ...kuhn, board:"Ac 7d 6d 5s 3c", stack:25, pot:8, rake:.05, cap:1.3,
  oop:"AA,87s,43s:0.4,66,98s,AdQd", ip:"A7s,87s:0.7,98s,66,43s,44", iterations:160 };
const game = new RiverSolver(sample);
const result = solveRiver(sample);
const { nodes } = result;
const hands = game.hands, [a,b] = [sample.oop, sample.ip].map(parseRange);
const board = parseBoard(sample.board);
let total = 0;
const expected = [0, 0], reaches = nodes.map(() => 0);
for (const h of combos.filter(c => a[c.id] && !blocks(c, board)))
for (const v of combos.filter(c => b[c.id] && !blocks(c, board) && !clashes(h, c))) {
  const weight = a[h.id] * b[v.id];
  total += weight;
  const i = hands.findIndex(c => c.id === h.id), j = hands.findIndex(c => c.id === v.id);
  const compare = Math.sign(strength(board, h) - strength(board, v));
  function visit(n, cost, reach) {
    reaches[n.id] += reach;
    const p = n.actor;
    for (const action of n.actions) {
      const w = reach * action.mix[p ? j : i], next = cost.slice();
      next[p] = action.to;
      if (action.next != null) visit(nodes[action.next], next, w);
      else {
        const matched = Math.min(...next);
        const pot = sample.pot + 2 * matched;
        const prize = pot - Math.min(sample.cap, sample.rake * pot);
        const oopShare = action.move === "Fold" ? p : .5 * (1 + compare);
        expected[0] += w * (prize * oopShare - matched);
        expected[1] += w * (prize * (1 - oopShare) - matched);
      }
    }
  }
  visit(nodes[0], [0, 0], weight);
}
for (const n of nodes) {
  near(n.probability, reaches[n.id] / total);
  for (const a of n.actions) {
    if (a.next !== null) near(nodes[a.next].probability, n.probability * a.frequency);
    if (a.move === "Fold") assert(a.ev.every(x => Math.abs(x) < 1e-8));
  }
}
near(expected[0] / total, result.status.ev[0]);
near(expected[1] / total, result.status.ev[1]);
console.log("River blockers, split pots, rake, EV and reach OK", nodes.length, "decisions");
