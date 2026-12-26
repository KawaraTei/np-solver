import { comboCount } from "./strategy.js";

// Published aggregate only. It is a comparison point for the viewer, never an
// input to the solver. Do not apply to overcalls, other stacks or other stakes.
export const reference = {
  name: "GTO Wizard", url: "https://blog.gtowizard.com/preflop-range-morphology/",
  stack: 100, rake: .05, cap: 4, open: 2.5, threeBet: 13, fourBet: 27,
  shares: { Fold: .603, Call: .258, ThreeBet: .139 }
};

export function benchmark(index, tree, node) {
  if (tree.opener !== "BTN" || node.actor !== "BB" || !node.foldAfterRaise ||
      tree.stack !== reference.stack || index.rake !== reference.rake ||
      index.cap !== reference.cap || node.facing !== reference.open) return;
  const bet = node.actions.find(a => a.move === "ThreeBet");
  const reply = tree.nodes.find(n => n.id === bet.next);
  const four = reply.actions.find(a => a.move === "FourBet");
  return { ...reference, sizesMatch: bet.to === reference.threeBet && four?.to === reference.fourBet };
}

export function defense(hands, node) {
  if (!node.foldAfterRaise) return;
  const actions = node.actions.map(a => {
    const combos = hands.reduce((sum, h, i) => sum + comboCount(h) * a.mix[i], 0);
    return { ...a, combos, share: combos / 1326 };
  });
  const raise = actions.find(a => a.move === "ThreeBet");
  const rows = hands.map((hand, i) => {
    const p = node.foldAfterRaise[i];
    // A fold wins the ENTIRE pot from the perspective of the BB decision,
    // including the sunk blind. Continuation includes calls, 4-bets and jams.
    const continued = p == null || p >= .99999 ? null : (raise.ev[i] - p * node.pot) / (1 - p);
    return { hand, i, p, continued, rate: raise.mix[i], ev: raise.ev[i],
      combos: comboCount(hand) * raise.mix[i] };
  });
  const dependent = rows.filter(r => r.continued != null && r.continued < 0);
  return { actions, rows, dependent, raise, cost: node.facing - node.paid,
    dependentCombos: dependent.reduce((s, r) => s + r.combos, 0) };
}
