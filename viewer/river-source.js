import { actionLine, label, previous, seatText } from "./strategy.js";
import { combos, byClass, clashes, formatRange } from "./river-cards.js";
import { defaultTree } from "./river-solver.js";

const order = ["SB", "BB", "UTG", "HJ", "CO", "BTN"];
const clean = n => +n.toFixed(5);

// Identify a legal heads-up flop entry from the decision graph. A fold can
// close the action in a multiway tree. A three-way call cannot seed a HU solve.
export function endings(tree) {
  const list = [];
  for (const node of tree.nodes) {
    if (node.facing >= tree.stack || !node.defender) continue;
    for (const action of node.actions) {
      if (action.next || !["Fold", "Call", "Check"].includes(action.move)) continue;
      const path = [...previous(tree, node.id), { node, action }];
      const live = tree.field ? path.map(e => e.node.actor) :
        tree.caller ? [tree.opener, tree.caller, "BB"] : [tree.opener, node.defender];
      const out = new Set(path.filter(e => e.action.move === "Fold").map(e => e.node.actor));
      const seats = order.filter(s => live.includes(s) && !out.has(s));
      if (seats.length !== 2) continue;
      const paid = new Map();
      if (tree.caller && !tree.solveOpen) paid.set(tree.opener, tree.nodes[0].facing);
      for (const edge of path) paid.set(edge.node.actor, edge.action.to);
      if (seats.some(s => paid.get(s) !== node.facing)) continue;
      list.push({
        id: node.id, move: action.move, path, seats,
        line: [...actionLine(tree, node), seatText(node.actor) + " " + label(action)],
        pot: clean(node.pot + action.to - node.paid), stack: clean(tree.stack - node.facing),
        probability: node.probability * action.frequency,
      });
    }
  }
  return list;
}

// In the basic tree the hands of sequential responders are independent given
// the opener. Reproduce the reach factor used by Preflop.Refine for earlier folds.
function applyFold(opener, handNames, frequencies) {
  const weights = new Map(handNames.map((name, i) => [name, frequencies[i]]));
  for (const [name, list] of byClass) {
    const h = list[0];
    let mass = 0;
    for (const v of combos) if (!clashes(h, v)) mass += weights.get(v.hand);
    const factor = mass / 1225;
    for (const c of list) opener[c.id] *= factor;
  }
}

export async function transfer(library, stack, id, move) {
  const key = id.split("-")[0];
  const tree = await library.get(stack, key, id);
  const end = endings(tree).find(e => e.id === id && e.move === move);
  if (!end) throw Error("2人でフロップに進む局面を選んでください");
  const ranges = new Map(end.seats.map(seat => [seat, new Float64Array(combos.length).fill(1)]));
  const path = end.path.map(e => [key, e.node.id, e.action.move]);
  if (tree.caller && !tree.solveOpen) path.unshift([tree.opener, tree.opener, "Open"]);
  const steps = await Promise.all(path.map(async ([group, nodeId, choice]) => {
    const t = await library.get(stack, group, nodeId);
    const n = t.nodes.find(n => n.id === nodeId);
    const a = n.actions.find(a => a.move === choice);
    return { actor: n.actor, move: a.move, mix: a.mix };
  }));
  const names = library.data.hands;
  for (const step of steps) {
    if (step.move === "Fold" && !tree.caller && !tree.field) {
      applyFold(ranges.get(tree.opener), names, step.mix);
      continue;
    }
    const r = ranges.get(step.actor);
    if (!r) continue;
    for (let i = 0; i < names.length; i++)
      for (const c of byClass.get(names[i])) r[c.id] *= step.mix[i];
  }
  const [oop, ip] = end.seats.map(s => formatRange(ranges.get(s)));
  return {
    ...defaultTree, board: "", pot: end.pot, stack: end.stack,
    rake: library.data.rake, cap: library.data.cap, oop, ip,
    source: { stack, id, move, seats: end.seats, line: end.line, pot: end.pot, behind: end.stack,
      probability: end.probability, three: !!tree.caller, field: !!tree.field },
  };
}
