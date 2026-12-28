// Shared by the browser UI, Web Worker and local Node CLI. A combo is an unordered
// pair of physical cards. Indices are internal and are never read from a range file.
const ranks = "AKQJT98765432", suits = "shdc", symbols = "♠♥♦♣";
export const cards = [...ranks].flatMap(r => [...suits].map(s => r + s));
export const classes = [...ranks].flatMap((r, i) => [...ranks].map((s, j) =>
  i === j ? r + r : i < j ? r + s + "s" : s + r + "o"));
export const byClass = new Map(classes.map(name => [name, []]));
export const combos = [];
for (let a = 0; a < cards.length; a++) {
  for (let b = a + 1; b < cards.length; b++) {
    const x = cards[a][0], y = cards[b][0];
    const hand = x + y + (x === y ? "" : a % 4 === b % 4 ? "s" : "o");
    const combo = { a, b, id: combos.length, name: cards[a] + cards[b], hand };
    combos.push(combo);
    byClass.get(hand).push(combo);
  }
}
const byName = new Map(combos.map(c => [c.name, c]));
export const blocks = (c, board) => board.includes(c.a) || board.includes(c.b);
export const clashes = (x, y) => x.a === y.a || x.a === y.b || x.b === y.a || x.b === y.b;
export const symbol = name => name[0] + symbols[suits.indexOf(name[1])];

export function normalizeCards(text) {
  return text.replace(/[♠♥♦♣]/gu, s => suits[symbols.indexOf(s)]).replace(/[\uFE0E\uFE0F]/gu, "")
    .replace(/10(?=[shdc])/gi, "T").replace(/([akqjt2-9])([shdc])/gi, (_, x, y) => x.toUpperCase() + y.toLowerCase());
}

export function parseBoard(text) {
  if (typeof text !== "string") throw Error("ボードを入力してください");
  const s = normalizeCards(text).replace(/[\s,、，]/gu, "");
  if (s.length !== 10) throw Error("ボードは5枚です。例 Ks 9h 5s 2d 8c");
  const board = s.match(/../g).map(name => {
    const i = cards.indexOf(name);
    if (i < 0) throw Error("カードを確認してください " + name);
    return i;
  });
  if (new Set(board).size !== 5) throw Error("ボードに同じカードが2枚あります");
  return board;
}

function expand(spec) {
  if (/^(random|all|\*)$/i.test(spec)) return combos;
  const name = normalizeCards(spec);
  if (name.length === 4) {
    const order = [name.slice(0, 2), name.slice(2)].sort((a, b) => cards.indexOf(a) - cards.indexOf(b));
    const exact = byName.get(order.join(""));
    if (exact) return [exact];
  }
  const pattern = /^([AKQJT2-9])([AKQJT2-9])([so]?)(\+|-[AKQJT2-9]{2}[so]?)?$/i;
  const parts = pattern.exec(spec);
  const bad = () => { throw Error("手札の表記を確認してください " + spec); };
  if (!parts) bad();
  const [, first, last, subtype, tail] = parts;
  const top = ranks.indexOf(first.toUpperCase()), bottom = ranks.indexOf(last.toUpperCase());
  const pair = top === bottom, type = subtype.toLowerCase();
  if (top > bottom || pair && type) bad();
  let end = bottom;
  if (tail === "+") end = pair ? 0 : top + 1;
  else if (tail) {
    const [, x, y, suited] = pattern.exec(tail.slice(1));
    const high = ranks.indexOf(x.toUpperCase());
    end = ranks.indexOf(y.toUpperCase());
    if (type !== suited.toLowerCase() || (pair ? high !== end : high !== top || end <= top)) bad();
  }
  const list = [];
  for (let i = Math.min(bottom, end); i <= Math.max(bottom, end); i++) {
    const prefix = ranks[pair ? i : top] + ranks[i];
    if (pair || type) list.push(...byClass.get(prefix + type));
    else list.push(...byClass.get(prefix + "s"), ...byClass.get(prefix + "o"));
  }
  return list;
}

export function parseRange(text) {
  if (typeof text !== "string") throw Error("レンジを入力してください");
  const result = new Float64Array(combos.length);
  const source = text.trim().replace(/\s*:\s*/g, ":");
  if (source.length > 100000) throw Error("レンジの入力が長すぎます");
  for (const token of source.split(/[,\s;、，]+/u).filter(Boolean)) {
    const parts = token.split(":");
    const value = parts[1] ?? "1";
    if (parts.length > 2 || !/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(value))
      throw Error("頻度を確認してください " + token);
    const weight = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
    if (!(weight >= 0 && weight <= 1)) throw Error("頻度は0～1または0～100%です " + token);
    for (const c of expand(parts[0])) result[c.id] = weight;
  }
  return result;
}

export function formatRange(weights) {
  const fields = [];
  const add = (name, weight) => {
    if (!(weight>0)) return;
    // Number's shortest round-tripping representation, expanded to the
    // plain decimal syntax accepted by the editable range field.
    const [digits,exponent] = String(weight).split("e-");
    const decimal = exponent ? "0."+"0".repeat(Number(exponent)-1)+digits.replace(".","") : digits;
    fields.push(name + (weight === 1 ? "" : ":" + decimal));
  };
  for (const [name, list] of byClass) {
    const first = weights[list[0].id];
    if (list.every(c => weights[c.id] === first)) add(name, first);
    else for (const c of list) add(c.name, weights[c.id]);
  }
  return fields.join(", ");
}

// Lexicographic rank of the best five cards. Consecutive rank bits include the
// low ace at bit 1. Categories and five kickers each occupy one nibble.
export function strength(board, combo) {
  const counts = new Int8Array(15), suitMasks = new Int32Array(4);
  let mask = 0;
  for (const c of [...board, combo.a, combo.b]) {
    const rank = 14 - (c >> 2);
    counts[rank]++;
    mask |= 1 << rank;
    suitMasks[c & 3] |= 1 << rank;
  }
  function straight(m) {
    m |= (m >> 13) & 2;
    return 31 - Math.clz32(m & (m << 1) & (m << 2) & (m << 3) & (m << 4));
  }
  function top(m, n) {
    let result = 0;
    for (let i = 0; i < n; i++) {
      const high = 31 - Math.clz32(m);
      if (high < 0) return -1;
      result = result * 16 + high;
      m ^= 1 << high;
    }
    return result;
  }
  let flush = -1;
  for (const s of suitMasks) {
    const run = straight(s);
    if (run > 0) return (8 << 20) + run;
    flush = Math.max(flush, top(s, 5));
  }
  let quad = 0, trip = 0, pair = 0, second = 0;
  for (let r = 14; r >= 2; r--) {
    if (counts[r] === 4) quad = r;
    else if (counts[r] >= 3 && !trip) trip = r;
    else if (counts[r] >= 2 && !pair) pair = r;
    else if (counts[r] >= 2 && !second) second = r;
  }
  if (quad) return (7 << 20) + 16 * quad + top(mask ^ (1 << quad), 1);
  if (trip && pair) return (6 << 20) + 16 * trip + pair;
  if (flush >= 0) return (5 << 20) + flush;
  const run = straight(mask);
  if (run > 0) return (4 << 20) + run;
  if (trip) return (3 << 20) + 256 * trip + top(mask ^ (1 << trip), 2);
  if (second) return (2 << 20) + 256 * pair + 16 * second + top(mask ^ (1 << pair) ^ (1 << second), 1);
  if (pair) return (1 << 20) + 4096 * pair + top(mask ^ (1 << pair), 3);
  return top(mask, 5);
}
