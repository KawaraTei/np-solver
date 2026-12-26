import { byClass, combos, clashes } from "../viewer/river-cards.js";
import { previous } from "../viewer/strategy.js";

// Inclusion-exclusion over the earlier folder's 1,326 possible hands. Subtract
// every hand containing a blocked card; add back hands containing two of them.
function foldWeights(indices, frequencies) {
  const single = new Float64Array(52);
  const pair = new Float64Array(52 * 52);
  let total = 0;
  for (const { a, b, id } of combos) {
    const p = frequencies[indices[id]];
    total += p;
    single[a] += p;
    single[b] += p;
    pair[a * 52 + b] = pair[b * 52 + a] = p;
  }
  return (opener, hero) => {
    const { a, b } = opener;
    let left = total - single[a] - single[b] + pair[a * 52 + b];
    if (!hero) return Math.max(0, left / 1225);
    const { a: c, b: d } = hero;
    left += pair[c * 52 + d] - single[c] - single[d] +
      pair[a * 52 + c] + pair[a * 52 + d] + pair[b * 52 + c] + pair[b * 52 + d];
    return Math.max(0, left / 1128);
  };
}

// Reconstruct the opener's fold probability against each BB holding from the
// saved strategy. This uses the opponent ranges BEFORE applying BB's own action.
// Thus it is defined even when the hand rarely takes that action.
export function responseToThreeBet(names, tree, bb, detail = false) {
  if (bb.actor !== "BB" || bb.level !== 2) return;
  return directResponse(names, tree, bb, detail);
}

// The defender can have players left to act. Only use actions up to
// this node, before anyone has responded to a potential 3-bet.
export function directReach(names, tree, node) {
  if (node.level !== 2 || node.id !== tree.nodes[0].id + "-" + node.actor)
    throw Error("Expected a direct response to the open");
  return directResponse(names, tree, node, false, true).reach;
}

function directResponse(names, tree, bb, detail, reachOnly = false) {
  const raise = bb.actions.find(a => a.move === "ThreeBet");
  if (!raise) return;
  const [open, ...folds] = previous(tree, bb.id);
  if (open?.action.move !== "Open" || folds.some(e => e.action.move !== "Fold")) return;
  const reply = reachOnly ? null : tree.nodes.find(n => n.id === raise.next);
  const givesUp = reachOnly ? null : reply.actions.find(a => a.move === "Fold").mix;
  const field = bb.id.includes(".field-");
  const joint = bb.id.includes(".") && !field;
  const indices = combos.map(c => names.indexOf(c.hand));
  const prior = folds.map(e => ({ conditional: joint || (field && e.node.actor === "SB"),
    weight: foldWeights(indices, e.action.mix) }));
  const weights = combos.map(v => {
    let w = open.action.mix[indices[v.id]];
    // Earlier passes in the field depend on the opener. The last SB
    // fold before the direct BB decision also depends on the BB's cards.
    for (const p of prior) if (!p.conditional) w *= p.weight(v);
    return w;
  });
  const reach = [];
  const branches = detail && reply.actions.map(action => ({ action, probability: [], opponent: [] }));
  const fold = names.map(name => {
    // Without a public board all suit permutations of one class are equivalent.
    const h = byClass.get(name)[0];
    let total = 0, folded = 0;
    const range = detail && new Float64Array(names.length);
    for (const v of combos) {
      if (clashes(h, v) || !weights[v.id]) continue;
      let w = weights[v.id];
      for (const p of prior) if (p.conditional) w *= p.weight(v, h);
      total += w;
      if (givesUp) folded += w * givesUp[indices[v.id]];
      if (detail) range[indices[v.id]] += w;
    }
    if (detail) for (const branch of branches) {
      const conditioned = range.map((p, i) => p * branch.action.mix[i]);
      const weight = conditioned.reduce((s, v) => s + v, 0);
      branch.probability.push(total ? weight / total : 0);
      branch.opponent.push(conditioned);
    }
    reach.push(total / 1225);
    return total ? +Math.min(1, folded / total).toFixed(7) : null;
  });
  return { fold, reach, reply, branches };
}

// Values measured at the BB decision, before paying for the 3-bet.
// Stored postflop tables are averaged across outer iterations. The call
// contribution is the residual of that saved EV, not a new flop solve.
export function threeBetReplies(tree, bb, response) {
  const { branches } = response;
  const raise = bb.actions.find(a => a.move === "ThreeBet");
  const cost = raise.to - bb.paid;
  const remaining = raise.ev.slice();
  const rows = branches.map(({ action, probability }) => {
    const { move, to } = action;
    const row = { move, to, probability: probability.map(p => +p.toFixed(7)) };
    if (move === "Call") return row;
    const next = move === "Fold" ? null : tree.nodes.find(x => x.id === action.next);
    if (move !== "Fold" && (next?.actor !== "BB" || next.paid !== raise.to))
      throw new Error("Invalid response to 3-bet " + bb.id);
    row.contribution = probability.map((p, h) => {
      const value = next ? next.actions.reduce((s, a) => s + a.mix[h] * a.ev[h], 0) - cost : bb.pot;
      remaining[h] -= p * value;
      return +(p * value).toFixed(7);
    });
    return row;
  });
  const call = rows.find(b => b.move === "Call");
  if (!call) throw new Error("Missing call after 3-bet " + bb.id);
  call.contribution = remaining.map(x => +x.toFixed(7));
  return rows;
}
