export const seats = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
export const steps = [
  { label: "オープン", short: "Open", suffix: null },
  { label: "vs オープン", short: "vs Open", suffix: "" },
  { label: "vs 3ベット", short: "vs 3bet", suffix: "-r" },
  { label: "vs 4ベット", short: "vs 4bet", suffix: "-r-r" },
  { label: "vs オールイン", short: "vs All-in", suffix: "-j" },
];
export const moves = {
  Open: { name: "オープン", color: "raise" },
  ThreeBet: { name: "3ベット", color: "raise" },
  FourBet: { name: "4ベット", color: "raise" },
  Jam: { name: "オールイン", color: "jam" },
  Limp: { name: "リンプ", color: "call" },
  Iso: { name: "アイソ", color: "raise" },
  Squeeze: { name: "スクイーズ", color: "raise" },
  Check: { name: "チェック", color: "call" },
  Call: { name: "コール", color: "call" },
  Fold: { name: "フォールド", color: "fold" },
};
export const pct = n => n < .0005 ? "0.0%" : (100 * n).toFixed(1) + "%";
export const threshold = n => n.id.includes(".") ? .001 : .0001;
export const rare = n => n.probability < threshold(n);
export const cutoff = n => threshold(n) * 100 + "%未満";
export const reaches = n => n.probability < .000001 ? "0.0001%未満" :
  (100 * n.probability).toFixed(n.probability < .001 ? 4 : 2) + "%";
export const ev = n => Math.abs(n) < .0005 ? "0.000" : (n > 0 ? "+" : "−") + Math.abs(n).toFixed(3);
export const bb = n => +n.toFixed(2) + "bb";
export const color = a => "var(--" + moves[a.move].color + ")";
export const active = (spot, h) => spot.own[h] >= .005;
export const actionOrder = ["Jam", "FourBet", "Squeeze", "ThreeBet", "Open", "Iso", "Limp", "Call", "Check", "Fold"];
export const sortActions = n => n.actions.slice().sort((a, b) => actionOrder.indexOf(a.move) - actionOrder.indexOf(b.move));
export const label = a => moves[a.move].name + (["Fold", "Call", "Check", "Limp"].includes(a.move) ? "" : " " + bb(a.to));
export const comboCount = hand => hand.endsWith("o") ? 12 : hand.endsWith("s") ? 4 : 6;
export const expected = (n, i) => n.actions.reduce((sum, a) => sum + a.mix[i] * a.ev[i], 0);
export const responders = opener => seats.slice(seats.indexOf(opener) + 1);
export function gradient(actions, probability, direction = "right") {
  let start = 0;
  const stops = [];
  for (const a of actions) {
    const end = start + probability(a) * 100;
    if (end > start) stops.push(color(a) + " " + start + "% " + end + "%");
    start = end;
  }
  if (!stops.length) return "var(--empty)";
  if (stops.length === 1) return stops[0].split(" ")[0];
  return "linear-gradient(to " + direction + ", " + stops.join(",") + ")";
}
export function stage(id) {
  const parts = id.split("-");
  if (parts.at(-1) === "j") return 4;
  return parts.length - 1;
}
export function previous(tree, id) {
  const edges = [];
  let current = id;
  while (current !== tree.nodes[0].id) {
    const parent = tree.nodes.find(n => n.actions.some(a => a.next === current));
    if (!parent || edges.length >= 12) throw new Error("Invalid path");
    const action = parent.actions.find(a => a.next === current);
    edges.unshift({ node: parent, action });
    current = parent.id;
  }
  return edges;
}
export function title(n) {
  if (n.actions.some(a => a.move === "Limp")) return "SB の初手";
  if (n.id === "SB-BB-l") return "BB vs リンプ";
  if (n.id === "SB-BB-l-r") return "SB vs アイソ";
  if (!n.defender) return n.actor + " のオープン";
  return n.actor + " の判断";
}
export function describe(tree, n) {
  const history = actionLine(tree, n);
  return history.length ? history.join(" / ") + " / " + title(n) : title(n);
}
export function jamName(n) {
  if (n.id === "SB-BB-l-j") return "リンプにオールイン";
  return n.level + "ベット・オールイン";
}
export function actionLine(tree, n, comparison = false) {
  if (tree.caller) {
    const line = [tree.opener + " " + bb(tree.nodes[0].facing)];
    for (const {node, action} of previous(tree, n.id)) {
      const move = action.move === "Jam" && comparison ? "All-in" : action.move === "Squeeze" ?
        "SQ " + bb(action.to) : ["Call", "Fold", "Jam"].includes(action.move) ? label(action) : bb(action.to);
      line.push(node.actor + " " + move);
    }
    return line;
  }
  return previous(tree, n.id).filter(e => e.action.move !== "Fold").map(e => {
    const a = e.action;
    const move = a.move === "Limp" ? "リンプ" : a.move === "Jam" && comparison ? jamName(n) :
      a.move === "Jam" || a.move === "Iso" ? label(a) : bb(a.to);
    return e.node.actor + " " + move;
  });
}

export const groupKey = e => e.caller ? [e.opener, e.caller, "BB"].join(".") : e.opener;
export class Library {
  constructor(index) {
    this.data = index;
    this.entries = new Map(index.entries.map(e => [e.stack + "/" + groupKey(e), e]));
    this.depths = [...new Set(index.entries.map(e => e.stack))].sort((a, b) => a - b);
    this.cache = new Map();
    this.overviews = new Map();
  }
  has(stack, opener) {
    return this.entries.has(stack + "/" + opener);
  }
  overview(seat) {
    if (!this.overviews.has(seat)) {
      const request = readJson("./data/" + seat + "-summary.json")
        .then(rows => new Map(rows.map(t => [t.stack, t])))
        .catch(err => { this.overviews.delete(seat); throw err; });
      this.overviews.set(seat, request);
    }
    return this.overviews.get(seat);
  }
  async get(stack, opener) {
    const entry = this.entries.get(stack + "/" + opener);
    if (!entry) throw new Error("Missing scenario");
    if (!this.cache.has(entry.file)) {
      const promise = readJson("./data/" + entry.file).then(tree => {
        if (tree.stack !== stack || tree.opener !== entry.opener || tree.nodes[0].id !== opener ||
            tree.nodes.length !== entry.decisions)
          throw new Error("Mismatched scenario");
        tree.key = opener;
        tree.caller = entry.caller;
        return tree;
      }).catch(err => {
        this.cache.delete(entry.file);
        throw err;
      });
      this.cache.set(entry.file, promise);
    }
    return this.cache.get(entry.file);
  }
}
export async function readJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(response.statusText);
  return response.json();
}
