import { combos, parseBoard, parseRange, blocks, clashes, strength } from "./river-cards.js";
import book from "./boards-btn-bb.json" with { type: "json" };

export const defaultTree = Object.freeze({
  bets: Object.freeze(book.menu.bets), raisePot: Object.freeze(book.menu.raisePot), jam: book.menu.jam,
  target: .05, iterations: 2000,
});

export function withDefaults(input) {
  const s = { ...defaultTree, ...input };
  if (input.raises !== undefined && input.raisePot === undefined) delete s.raisePot;
  return s;
}

export function validate(s) {
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  for (const [key, label] of [["pot", "ポット"], ["stack", "残りスタック"]])
    check(Number.isFinite(s[key]) && s[key] >= .01 && s[key] <= 100000, label + "は0.01～100,000bbです");
  check(Number.isFinite(s.rake) && s.rake >= 0 && s.rake < 1, "レーキは0%以上100%未満です");
  check(Number.isFinite(s.cap) && s.cap >= 0 && s.cap <= 100000, "レーキ上限を確認してください");
  function sizes(values, count, min, max, msg) {
    check(Array.isArray(values) && values.length <= count && new Set(values).size === values.length &&
      values.every(v => Number.isFinite(v) && v >= min && v <= max), msg);
  }
  sizes(s.bets, 5, 1, 1000, "ベットは1～1,000%を重複なく5個まで指定できます");
  check((s.raisePot === undefined) !== (s.raises === undefined), "レイズの単位はポット比または倍率のどちらかを指定してください");
  if (s.raisePot !== undefined) sizes(s.raisePot, 4, 1, 500, "レイズは1～500%を重複なく4個まで指定できます");
  else sizes(s.raises, 3, 2, 100, "レイズは2～100倍を重複なく3個まで指定できます");
  check(typeof s.jam === "boolean", "オールインの設定を確認してください");
  check(Number.isInteger(s.iterations) && s.iterations >= 1 && s.iterations <= 100000, "反復上限は1～100,000回です");
  check(Number.isFinite(s.target) && s.target >= 0 && s.target <= 10, "目標はポットの0～10%です");
}

function deals(s) {
  const board = parseBoard(s.board);
  const raw = [s.oop, s.ip].map((text, i) => {
    const seat = i ? "IP" : "OOP";
    let range;
    try { range = parseRange(text); }
    catch (error) { throw Error(seat + "  " + error.message); }
    for (const c of combos) if (blocks(c, board)) range[c.id] = 0;
    if (!range.some(Boolean)) throw Error(seat + "のレンジにボードと重ならない手札がありません");
    return range;
  });
  const possible = raw.map(r => combos.filter(c => r[c.id]));
  // Remove impossible holdings before optimizing. Scale ranges independently so
  // very small uniform input weights have the same effect as a range of ones.
  for (let seat = 0; seat < 2; seat++)
    for (const c of possible[seat])
      if (!possible[1 - seat].some(other => !clashes(c, other))) raw[seat][c.id] = 0;
  const hands = combos.filter(c => raw[0][c.id] || raw[1][c.id])
    .map(c => ({ ...c, score: strength(board, c) })).sort((a, b) => a.score - b.score);
  if (!hands.length) throw Error("両者の手札が重なり、対戦できる組み合わせがありません");
  const scales = raw.map(r => Math.max(...r));
  const ranges = raw.map((r, i) => Float64Array.from(hands, c => r[c.id] / scales[i]));
  return { hands, ranges, scales };
}

// Sweep the ordered list once per opposing reach vector. Count each tied group
// with half weight before evaluating it and the other half afterwards. Blocking
// both of our cards subtracts the identical combo twice, so add it back once.
export class RiverChance {
  constructor(hands) {
    // Keep the rank sweep independent of the ordering used for total mass.
    // The desktop solver sums by combo id, then subtracts the card with the
    // higher suit (higher rank for suited hands) first. Equivalent reorderings
    // can send nearly indifferent hands down different DCFR trajectories.
    this.order = Uint16Array.from(hands.keys()).sort((i,j)=>hands[i].id-hands[j].id);
    this.a = Uint8Array.from(hands, h => h.a%4 >= h.b%4 ? h.a : h.b);
    this.b = Uint8Array.from(hands, h => h.a%4 >= h.b%4 ? h.b : h.a);
    this.ends = Int32Array.from(hands.flatMap((h, i) => h.score !== hands[i + 1]?.score ? [i + 1] : []));
    this.cards = new Float64Array(52);
    this.lower = new Float64Array(52);
  }

  evaluate(weights, mass, wins) {
    const { cards, lower, a, b, ends, order } = this;
    cards.fill(0);
    let total = 0;
    for (let index = 0; index < order.length; index++) {
      const i=order[index];
      const w = weights[i];
      total += w;
      cards[a[i]] += w;
      cards[b[i]] += w;
    }
    for (let i = 0; i < weights.length; i++) {
      const p = total - cards[a[i]] - cards[b[i]] + weights[i];
      mass[i] = p > 1e-13 * total ? p : 0;
    }
    if (!wins) return;
    lower.fill(0);
    let before = 0, first = 0;
    for (let g = 0; g < ends.length; g++) {
      const last = ends[g];
      for (let i = first; i < last; i++) {
        const half = weights[i] * .5;
        before += half;
        lower[a[i]] += half;
        lower[b[i]] += half;
      }
      for (let i = first; i < last; i++)
        wins[i] = Math.min(mass[i], Math.max(0, before - lower[a[i]] - lower[b[i]] + .5 * weights[i]));
      for (let i = first; i < last; i++) {
        const half = weights[i] * .5;
        before += half;
        lower[a[i]] += half;
        lower[b[i]] += half;
      }
      first = last;
    }
  }
}

const TRAIN = 0, VALUE = 1, BEST = 2, REPORT = 3;
function vector(n) { return new Float64Array(n); }
function matrix(m, n) { return Array.from({length: m}, () => vector(n)); }
function dot(x, y) {
  let result = 0;
  for (let i = 0; i < x.length; i++) result += x[i] * y[i];
  return result;
}

// A bet can be raised once using the pot after calling or a multiple, then only a shove is
// available. Chips above the amount matched are always returned without rake.
function game(s, count) {
  const nodes = [];
  function build(actor, paid, facing, raised, parent, via) {
    const id = nodes.length;
    const choices = [];
    const node = { id, actor, paid, facing, parent, via, choices };
    nodes.push(node);
    function add(move, to, more, pct) {
      const child = more ? build(1 - actor, facing, to, facing > paid, id, choices.length) : null;
      const matched = move === "Fold" ? paid : to;
      const gross = s.pot + 2 * matched;
      const prize = gross - Math.min(s.cap, gross * s.rake);
      choices.push({ move, to, child, matched, prize, pct });
    }
    const bet = paid === facing;
    if (bet) add("Check", paid, actor === 0);
    else {
      add("Fold", paid, false);
      add("Call", facing, false);
    }
    if (facing < s.stack) {
      const amounts = new Map();
      const min = bet ? 1 : 2 * facing - paid;
      const sizes = bet ? s.bets : raised ? [] : s.raisePot ?? s.raises;
      for (const size of sizes) {
        const amount = bet ? size * s.pot / 100 : s.raisePot ?
          facing + size * (s.pot + 2 * facing) / 100 : size * facing;
        const to = Math.min(s.stack, Math.max(min, Math.round((amount + 1e-10) * 100) / 100));
        // Keep the menu label before rounding or minimum-raise clipping.
        if (!amounts.has(to)) amounts.set(to, bet || s.raisePot ? size : undefined);
      }
      if (s.jam) amounts.set(s.stack, undefined);
      for (const to of [...amounts.keys()].sort((x, y) => x - y))
        add(to === s.stack ? "Jam" : bet ? "Bet" : "Raise", to, true, to === s.stack ? undefined : amounts.get(to));
    }
    const actions = choices.length;
    node.play = matrix(actions, count);
    for (const a of node.play) a.fill(1 / actions);
    node.sum = matrix(actions, count);
    node.regrets = matrix(actions, count);
    node.average = matrix(actions, count);
    node.value = matrix(actions, count);
    node.mass = vector(count);
    node.wins = vector(count);
    node.scaled = vector(count);
    return node;
  }
  build(0, 0, 0, false, null, null);
  return nodes;
}

function update(node, own, expected, iteration) {
  const { play, sum, regrets, value } = node;
  const power = iteration * Math.sqrt(iteration);
  const discount = power / (power + 1);
  for (let i = 0; i < own.length; i++) {
    // Update regret even if our current route has zero probability.
    // Only the strategy average is weighted by our own previous choices.
    const weight = iteration * iteration * own[i];
    let positive = 0;
    for (let a = 0; a < play.length; a++) {
      sum[a][i] += weight * play[a][i];
      const r = regrets[a][i] + (value[a][i] - expected[i]);
      regrets[a][i] = r * (r > 0 ? discount : .5);
      positive += Math.max(0, regrets[a][i]);
    }
    if (positive) {
      const inverse = 1 / positive;
      for (let a = 0; a < play.length; a++) play[a][i] = Math.max(0, regrets[a][i]) * inverse;
    } else
      for (let a = 0; a < play.length; a++) play[a][i] = 1 / play.length;
  }
}

function averages(nodes) {
  for (const { average, sum, play } of nodes) {
    for (let i = 0; i < sum[0].length; i++) {
      let total = 0;
      for (let a = 0; a < sum.length; a++) total += sum[a][i];
      for (let a = 0; a < sum.length; a++)
        average[a][i] = total > 0 ? sum[a][i] / total : play[a][i];
    }
  }
}

export class RiverSolver {
  constructor(input) {
    const s = this.input = withDefaults(input);
    validate(s);
    const { hands, ranges, scales } = deals(s);
    this.hands = hands;
    this.ranges = ranges;
    this.scales = scales;
    this.chance = new RiverChance(hands);
    this.nodes = game(s, hands.length);
    this.iteration = 0;
    this.out = vector(hands.length);
    this.chance.evaluate(ranges[1], this.out);
    this.mass = dot(this.out, ranges[0]);
    if (!(this.mass > 0)) throw Error("対戦できる手札がありません");
  }

  visit(node, hero, own, opp, result, pass) {
    const { actor, choices, value, scaled, mass, wins } = node;
    const act = actor === hero;
    const policy = pass === TRAIN ? node.play : node.average;
    result.fill(act && pass === BEST ? -Infinity : 0);
    if (act) this.chance.evaluate(opp, mass, wins);
    for (let a = 0; a < choices.length; a++) {
      const edge = choices[a], probabilities = policy[a], out = value[a];
      if (edge.child || !act) {
        const from = act ? own : opp;
        for (let i = 0; i < out.length; i++) scaled[i] = from[i] * probabilities[i];
      }
      if (edge.child)
        this.visit(edge.child, hero, act ? scaled : own, act ? opp : scaled, out, pass);
      else {
        if (!act) this.chance.evaluate(scaled, mass, edge.move === "Fold" ? null : wins);
        const { prize, matched } = edge;
        if (edge.move === "Fold") {
          const payoff = act ? -matched : prize - matched;
          for (let i = 0; i < out.length; i++) out[i] = mass[i] * payoff;
        } else {
          // Split the pot into a tie payout plus the win/loss difference.
          const half = prize * .5, tie = half - matched;
          for (let i = 0; i < out.length; i++)
            out[i] = half * (2 * wins[i] - mass[i]) + tie * mass[i];
        }
      }
      if (!act)
        for (let i = 0; i < out.length; i++) result[i] += out[i];
      else if (pass === BEST)
        for (let i = 0; i < out.length; i++) result[i] = Math.max(result[i], out[i]);
      else
        for (let i = 0; i < out.length; i++) result[i] += out[i] * probabilities[i];
    }
    if (act && pass === TRAIN) update(node, own, result, this.iteration);
    if (act && pass === REPORT) this.record(node, own);
  }

  run(hero, pass) {
    this.visit(this.nodes[0], hero, this.ranges[hero], this.ranges[1 - hero], this.out, pass);
    return pass === TRAIN ? 0 : dot(this.out, this.ranges[hero]) / this.mass;
  }

  step(count) {
    for (let i = 0; i < count; i++) {
      this.iteration++;
      this.run(0, TRAIN);
      this.run(1, TRAIN);
    }
  }

  measure() {
    averages(this.nodes);
    const ev = [this.run(0, VALUE), this.run(1, VALUE)];
    const best = [this.run(0, BEST), this.run(1, BEST)];
    const gain = best.map((v, i) => Math.max(0, v - ev[i]));
    const gap = gain[0] + gain[1];
    return { iteration: this.iteration, ev, best, gain, gap, percent: 100 * gap / this.input.pot };
  }

  record(n, own) {
    const { actor, paid, mass, wins, choices, value, average } = n;
    const reach = Array.from(mass, (v, i) => v * own[i] / this.mass);
    const probability = reach.reduce((s, x) => s + x, 0);
    const actions = choices.map((c, a) => ({
      move: c.move, to: c.to, next: c.child?.id ?? null, pct: c.pct,
      frequency: probability ? dot(average[a], reach) / probability : 0,
      mix: Array.from(average[a]),
      ev: Array.from(mass, (p, i) => p > 0 ? value[a][i] / p + paid : 0),
    }));
    this.report[n.id] = {
      id: n.id, parent: n.parent, via: n.via, actor, paid, facing: n.facing,
      pot: this.input.pot + paid + n.facing, probability,
      own: Array.from(own, w => w * this.scales[actor]),
      reach, equity: Array.from(mass, (v, i) => v ? wins[i] / v : 0), actions,
    };
  }

  result(status = this.measure()) {
    this.report = [];
    this.run(0, REPORT);
    this.run(1, REPORT);
    return { input: this.input, status, hands: this.hands.map(h => h.name), nodes: this.report };
  }
}

export function solveRiver(input, progress = () => {}) {
  const solver = new RiverSolver(input);
  const { target, iterations } = solver.input;
  let batch = Math.min(25, iterations), status;
  do {
    solver.step(Math.min(batch, iterations - solver.iteration));
    status = solver.measure();
    progress(status);
    batch = Math.min(100, batch * 2);
  } while (status.iteration < iterations && !(target > 0 && status.percent <= target));
  return solver.result(status);
}
