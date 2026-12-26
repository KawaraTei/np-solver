import assert from "node:assert/strict";
import { byClass, combos, clashes } from "../viewer/river-cards.js";
import { comboCount } from "../viewer/strategy.js";

const N = 169, second = 1225, third = 1128;
const vector = () => new Float64Array(N);
const one = vector().fill(1);
const multiply = (a, b) => a.map((p, i) => p * b[i]);

// Legal ordered deals, counted independently of the engine and its caches.
// When excluding the cards of two hands, the four cross pairs were removed
// twice. Count each once again for its own class, including suitedness.
function deals(hands) {
  const count = hands.map(comboCount);
  assert.equal(count.reduce((s, x) => s + x, 0), 1326);
  const pair = new Uint8Array(N * N), trio = new Uint16Array(N * N * N);
  const key = new Uint8Array(52 * 52);
  for (const { a, b, hand } of combos) key[52*a+b] = key[52*b+a] = hands.indexOf(hand);
  for (let x = 0; x < N; ++x) {
    const h = byClass.get(hands[x])[0];
    for (const v of combos) {
      if (clashes(h, v)) continue;
      const p = x * N + key[52*v.a+v.b];
      pair[p]++;
      trio[p*N + key[52*h.a+v.a]]++;
      trio[p*N + key[52*h.a+v.b]]++;
      trio[p*N + key[52*h.b+v.a]]++;
      trio[p*N + key[52*h.b+v.b]]++;
    }
  }
  for (let x = 0; x < N; ++x) {
    for (let y = 0; y < N; ++y) {
      const p = x*N+y;
      let total = 0;
      for (let z = 0; z < N; ++z) {
        const legal = pair[p] * (pair[x*N+z] + pair[y*N+z] - count[z]) + trio[p*N+z];
        assert(legal >= 0 && legal <= count[y] * count[z]);
        trio[p*N+z] = count[x] * legal;
        total += trio[p*N+z];
      }
      assert.equal(total, count[x] * pair[p] * third);
    }
  }
  return { count, pair, trio };
}

export function continuationReader(hands) {
  const { count, pair, trio } = deals(hands);
  const priorOne = new WeakMap(), priorTwo = new WeakMap();
  function givenOne(mix) {
    if (!priorOne.has(mix)) {
      const p = vector();
      for (let x = 0; x < N; ++x)
        for (let y = 0; y < N; ++y) p[x] += pair[x*N+y] * mix[y] / second;
      priorOne.set(mix, p);
    }
    return priorOne.get(mix);
  }
  function givenTwo(mix) {
    if (!priorTwo.has(mix)) {
      const p = new Float64Array(N * N);
      for (let x = 0; x < N; ++x)
        for (let y = 0; y < N; ++y) {
          const i = x*N+y;
          for (let z = 0; z < N; ++z) p[i] += trio[i*N+z] * mix[z];
          p[i] /= count[x] * pair[i] * third;
        }
      priorTwo.set(mix, p);
    }
    return priorTwo.get(mix);
  }
  function marginal(r, s, prior, heroIsThird) {
    const p = vector();
    for (let x = 0; x < N; ++x) {
      if (!r[x]) continue;
      for (let y = 0; y < N; ++y) {
        if (!s[y]) continue;
        const i = x*N+y;
        const w = r[x] * s[y] * (prior && heroIsThird ? prior[i] : 1);
        if (prior && !heroIsThird)
          for (let h = 0; h < N; ++h) p[h] += w * trio[i*N+h] * prior[x*N+h];
        else
          for (let h = 0; h < N; ++h) p[h] += w * trio[i*N+h];
      }
    }
    return p.map((v, i) => v / (second * third * count[i]));
  }

  return (tree, fixedOpen) => {
    const nodes = new Map(tree.nodes.map(n => [n.id, n]));
    const root = tree.nodes[0], opener = tree.opener;
    const field = root.id.endsWith(".field"), joint = root.id.endsWith(".joint");
    const secondSeat = joint ? nodes.get(root.actions.find(a => a.move === "Open").next).actor : root.actor;
    const fixed = root.actor !== opener;
    if (fixed) assert(fixedOpen && fixedOpen.length === N, "Supply the original open for a fixed tree");
    const path = [], best = new Map();

    // Counterfactual reach: omit all of this player's earlier action
    // probabilities, even if the saved strategy never took that line.
    function mass(n) {
      if (n === root && !fixed) return one;
      let first = n.defender, last = null;
      if (field) {
        const enter = path.find(a => a.actor !== opener && (a.actor === "SB" || a.move !== "Fold"));
        first = enter?.actor ?? n.actor;
        if (enter) {
          const next = path.find(a => a.actor !== opener && a.actor !== first &&
            (a.actor === "BB" || a.move !== "Fold"));
          last = next?.actor ?? n.actor;
          assert(last !== opener && last !== first, n.id);
        }
      } else if (joint || fixed) {
        first = secondSeat;
        last = "BB";
      }
      const roles = [opener, first, last];
      const ranges = [fixed && n.actor !== opener ? fixedOpen : one, one, one];
      let prior = null, responded = false;
      for (const a of path) {
        const seat = roles.indexOf(a.actor);
        if (seat === 1) responded = true;
        if (seat < 0) {
          assert.equal(a.move, "Fold");
          if (responded) {
            const p = givenTwo(a.mix);
            prior = prior ? multiply(prior, p) : p;
          } else ranges[0] = multiply(ranges[0], givenOne(a.mix));
        } else if (a.actor !== n.actor) ranges[seat] = multiply(ranges[seat], a.mix);
      }
      if (last === null) return n.actor === opener ?
        multiply(ranges[0], givenOne(ranges[1])) : givenOne(ranges[0]);
      if (n.actor === last) return marginal(ranges[0], ranges[1], prior, true);
      if (n.actor === first) return marginal(ranges[0], ranges[2], prior, false);
      return multiply(ranges[0], marginal(ranges[1], ranges[2], prior, false));
    }

    // Each future choice adds its improvement over the saved policy, weighted
    // by the opponents' probability of reaching it. At our own next choice
    // propagate only the best continuation. All other players keep their mix.
    function walk(n) {
      assert(n && !best.has(n.id), "Invalid decision tree");
      const reach = mass(n);
      const arrival = reach.reduce((s, p, h) => s + p * n.own[h] * count[h], 0) / 1326;
      assert(Math.abs(arrival - n.probability) < .000035, n.id + " reach " + arrival + " vs " + n.probability);
      const extra = new Map();
      const values = n.actions.map(a => {
        if (!a.next) return a.ev;
        path.push({ actor: n.actor, move: a.move, mix: a.mix });
        const child = walk(nodes.get(a.next));
        path.pop();
        for (const [seat, v] of child) {
          if (seat === n.actor) continue;
          if (!extra.has(seat)) extra.set(seat, vector());
          const acc = extra.get(seat);
          for (let h = 0; h < N; ++h) acc[h] += v[h];
        }
        const future = child.get(n.actor);
        return future ? a.ev.map((ev, h) => ev + (reach[h] ? future[h] / reach[h] : 0)) : a.ev;
      });
      best.set(n.id, values);
      const change = vector();
      for (let h = 0; h < N; ++h) {
        let avg = 0, sum = 0, optimum = -Infinity;
        for (const [i, a] of n.actions.entries()) {
          sum += a.mix[h];
          avg += a.mix[h] * a.ev[h];
          optimum = Math.max(optimum, values[i][h]);
        }
        assert(Math.abs(sum - 1) < .0001);
        change[h] = reach[h] * Math.max(0, optimum - avg / sum);
      }
      extra.set(n.actor, change);
      return extra;
    }

    const extra = walk(root);
    assert.equal(best.size, nodes.size);
    let gain = 0;
    for (const [actor, change] of extra)
      for (let h = 0; h < N; ++h)
        gain += change[h] * count[h] * (fixed && actor === opener ? fixedOpen[h] : 1) / 1326;
    if (fixed) gain /= root.probability;
    const original = tree.history.at(-1).gain;
    // The stored probabilities and EVs are rounded to five decimal places.
    assert(Math.abs(gain - original) < .00025, root.id + " reconstructed gain " + gain + " vs " + original);
    return { best, gain, original };
  };
}
