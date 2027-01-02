import {fetchData} from "./data-source.js";

export const seats = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
// Six-max display names are separate from the keys in the solver archive,
// route, handoff and saved favourites.
const firstSeat = "LJ";
const firstToken = new RegExp("\\b" + seats[0] + "\\b", "g");
export const seatText = value => typeof value === "string" ? value.replace(firstToken, firstSeat) : value;
export const decisionKey = value => value.replace(new RegExp("^" + firstSeat + "\\b"), seats[0]);
// Read the effective settings recorded by the batch for this depth.
export function profileFor(index, depth) {
  const f = index.focus;
  if (!f || f.stack !== depth) return index;
  return { ...index, chance: f.chance, accuracy: f.accuracy,
    threeWay: index.threeWay && { ...index.threeWay, accuracy: f.threeWayAccuracy } };
}
export const comparisonSpots = seats.slice(0, -1).flatMap(opener =>
  [opener, ...["BTN", "SB", "BB"].filter(d => seats.indexOf(d) > seats.indexOf(opener)).map(d => opener + "-" + d)]);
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
export const pct = n => n > 0 && n < .0005 ? "<0.1%" :
  n >= .9995 && n < 1 ? ">99.9%" : (100 * n).toFixed(1) + "%";
export const threshold = n => n.id.includes(".") ? .001 : .0001;
export const rare = n => n.probability < threshold(n);
export const cutoff = n => threshold(n) * 100 + "%未満";
export const reaches = n => n.probability < .000001 ? "0.0001%未満" :
  (100 * n.probability).toFixed(n.probability < .001 ? 4 : 2) + "%";
export const ev = n => Math.abs(n) < .0005 ? "0.000" : (n > 0 ? "+" : "−") + Math.abs(n).toFixed(3);
export const bb = n => +n.toFixed(2) + "bb";
export const color = a => "var(--" + moves[a.move].color + ")";
export const minOwn = .005;
export const active = (spot, h) => spot.own[h] >= minOwn;
export const actionOrder = ["Jam", "FourBet", "Squeeze", "ThreeBet", "Open", "Iso", "Limp", "Call", "Check", "Fold"];
export const sortActions = n => n.actions.slice().sort((a, b) => actionOrder.indexOf(a.move) - actionOrder.indexOf(b.move));
export const label = a => moves[a.move].name + (["Fold", "Call", "Check", "Limp"].includes(a.move) ? "" : " " + bb(a.to));
export const comboCount = hand => hand.endsWith("o") ? 12 : hand.endsWith("s") ? 4 : 6;
// At a first decision, group jams with the other raises for comparison.
export const firstAction = { Fold: 0, Limp: 1, Call: 1, Open: 2, ThreeBet: 2, Squeeze: 2, Jam: 2 };
export function firstMix(node, i) {
  const mix = [0, 0, 0];
  for (const a of node.actions) {
    if (!Object.hasOwn(firstAction, a.move)) throw Error("Unexpected action " + a.move);
    mix[firstAction[a.move]] += a.mix[i];
  }
  const total = mix.reduce((s, x) => s + x, 0);
  if (!(Math.abs(total - 1) < .0001 && mix.every(p => p >= 0))) throw Error("Invalid mix in " + node.id);
  return mix.map(p => p / total);
}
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
  return seatText(n.actor) + (n.defender ? " の判断" : " のオープン");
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
  if (tree.field) {
    const line = [];
    let folds = [];
    const flush = () => {
      if (folds.length) line.push(folds.join("・") + " フォールド");
      folds = [];
    };
    for (const {node, action} of previous(tree, n.id)) {
      if (action.move === "Fold") { folds.push(node.actor); continue; }
      flush();
      const amount = action.move === "Call" ? label(action) : action.move === "Squeeze" ?
        "SQ " + bb(action.to) : action.move === "Jam" ? label(action) : bb(action.to);
      line.push(node.actor + " " + amount);
    }
    flush();
    return line.map(seatText);
  }
  if (tree.caller) {
    const line = tree.solveOpen ? [] : [tree.opener + " " + bb(tree.nodes[0].facing)];
    for (const {node, action} of previous(tree, n.id)) {
      const move = action.move === "Jam" && comparison ? "All-in" : action.move === "Squeeze" ?
        "SQ " + bb(action.to) : ["Call", "Fold", "Jam"].includes(action.move) ? label(action) : bb(action.to);
      line.push(node.actor + " " + move);
    }
    return line.map(seatText);
  }
  return previous(tree, n.id).filter(e => e.action.move !== "Fold" || e.node.actor === "SB").map(e => {
    const a = e.action;
    const move = a.move === "Fold" ? label(a) : a.move === "Limp" ? "リンプ" : a.move === "Jam" && comparison ? jamName(n) :
      a.move === "Jam" || a.move === "Iso" ? label(a) : bb(a.to);
    return seatText(e.node.actor) + " " + move;
  });
}

export const groupKey = e => e.field ? e.opener + ".field" :
  e.caller ? [e.opener, e.caller, "BB"].join(".") + (e.solveOpen ? ".joint" : "") : e.opener;
// A first-in or a direct decision, with all intervening seats folding.
// The blinds-only game already includes every remaining player.
export function directId(lib, opener, actor = null, depth = lib.data.threeWay?.field?.stack ?? 100) {
  if (actor && !responders(opener).includes(actor)) return null;
  if (lib.has(depth, opener + ".field")) return opener + ".field" + (actor ? "-" + actor : "");
  if (opener === "BTN" && lib.has(depth, "BTN.SB.BB.joint"))
    return "BTN.SB.BB.joint" + (actor === "SB" ? "-o" : actor === "BB" ? "-o-f" : "");
  if (opener === "SB" && lib.has(depth, "SB")) return actor ? "SB-BB" : "SB";
  return null;
}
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
      const request = readJson("./data/" + seat + "-summary.bin")
        .then(rows => new Map(rows.map(t => [t.stack, t])))
        .catch(err => { this.overviews.delete(seat); throw err; });
      this.overviews.set(seat, request);
    }
    return this.overviews.get(seat);
  }
  async details(key, id) {
    const headers = await this.overview(key);
    if (!this.cache.has(id)) {
      // Only IDs supplied by the catalogue's navigation tree become file names.
      if (![...headers.values()].some(t => t.nodes.some(n => n.id === id))) throw new Error("Unknown decision");
      const promise = readJson("./data/" + id + "-hands.bin").then(rows => {
        const group = new Map();
        for (const row of rows) {
          const t = headers.get(row.stack);
          const entry = this.entries.get(row.stack + "/" + key);
          if (!t || !entry) continue;
          const index = t.nodes.findIndex(n => n.id === id);
          const n = t.nodes[index];
          if (t.opener !== entry.opener || t.nodes[0].id !== key || t.nodes.length !== entry.decisions ||
              !n || row.own.length !== 169 || n.actions.length !== row.actions.length)
            throw new Error("Mismatched scenario");
          const nodes = t.nodes.slice();
          const actions = n.actions.map((a, i) => {
            const values = row.actions[i];
            if (a.move !== values.move || values.ev.length !== 169 || values.mix.length !== 169 ||
                values.best && values.best.length !== 169)
              throw new Error("Mismatched action");
            return { ...a, ...values };
          });
          nodes[index] = { ...n, own: row.own, actions };
          if (row.squeezeStudy) nodes[index].squeezeStudy = row.squeezeStudy;
          if (row.replies) {
            const fold = row.replies.find(r => r.move === "Fold");
            if (!fold || row.replies.some(r => r.probability.length !== 169 || r.contribution.length !== 169))
              throw new Error("Mismatched BB responses");
            nodes[index].replies = row.replies;
            nodes[index].foldAfterRaise = fold.probability;
          }
          group.set(t.stack, { ...t, key, caller: entry.caller, solveOpen: entry.solveOpen, field: entry.field, nodes });
        }
        return group;
      }).catch(err => { this.cache.delete(id); throw err; });
      // One item is a decision across all stack depths; bound memory on phones.
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(id, promise);
    }
    return this.cache.get(id);
  }
  async get(stack, key, id) {
    if (!this.has(stack, key)) throw new Error("Missing scenario");
    const t = (await this.overview(key)).get(stack);
    const target = t.nodes.some(n => n.id === id) ? id : key;
    const tree = (await this.details(key, target)).get(stack);
    if (!tree) throw new Error("Incomplete scenario");
    return tree;
  }
}
export async function unpackResponse(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0]!==31 || bytes[1]!==139) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readJson(path) {
  const response = await fetchData(path);
  if (!response.ok) throw new Error(response.statusText);
  if (path.endsWith(".bin")) return JSON.parse(new TextDecoder().decode(await unpackResponse(response)));
  return response.json();
}
