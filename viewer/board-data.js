import { combos, formatRange } from "./river-cards.js";
import { bb } from "./strategy.js";

export const streets = ["フロップ", "ターン", "リバー"];
export const players = ["BB", "BTN"];
export const rareReach = .001;

export async function loadGroup(name) {
  if (!/^b-[0-9a-f]{24}\.bin$/.test(name)) throw Error("計算ファイル名を確認してください");
  const res = await fetch("./data/" + name);
  if (!res.ok) throw Error("アクション表を読み込めませんでした");
  const bytes = new Uint8Array(await res.arrayBuffer());
  const raw = new Blob([bytes]).stream();
  const stream = bytes[0] === 31 && bytes[1] === 139 ? raw.pipeThrough(new DecompressionStream("gzip")) : raw;
  return new Response(stream).json();
}

function reader(data) {
  const s = atob(data);
  let i = 0;
  function byte() {
    if (i === s.length) throw Error("手札のデータが途中で切れています");
    return s.charCodeAt(i++);
  }
  function word() { return byte() | byte() << 8; }
  let scratch;
  function float() {
    scratch ??= new DataView(new ArrayBuffer(4));
    scratch.setUint16(0,word(),true);
    scratch.setUint16(2,word(),true);
    return scratch.getFloat32(0,true);
  }
  function end() { if (i !== s.length) throw Error("手札のデータが一致しません"); }
  return {byte, word, float, end, size:s.length};
}

export function entryRange(data,floatWeights) {
  const {word, float, size, end} = reader(data);
  const hands = Array.from({length:size/(floatWeights?6:4)}, () =>
    ({combo:combos[word()], weight:floatWeights?float():word()/65535}));
  end();
  return hands;
}

// A node stores its own conditional mass, so rounding the strategy of a
// previous bet cannot make a rare but valid response disappear.
export function decodeRows(street, node, folds) {
  const {byte,word,float,end} = reader(node.table);
  const hands = entryRange(street.ranges[node.actor],street.floatWeights);
  const rows = [];
  let sum = 0;
  for (const {combo} of hands) {
    const mass = word();
    if (!mass) {
      if (node.actions[0].move==="Fold") {
        const fold=word()/65535;
        if (folds) folds[combo.id]=fold;
      }
      continue;
    }
    const flags = byte();
    let left = 65535;
    const mix = node.actions.map((_,i) => {
      if (!(flags & (1 << i))) return 0;
      const n = flags >> (i+1) ? word() : left;
      left -= n;
      return n/65535;
    });
    const ev = node.actions.map(a => a.move === "Fold" ? 0 : street.floatEv ? float() : ((word() << 16) >> 16) / 100);
    if (folds) folds[combo.id]=mix[0];
    const weight = mass * mass;
    rows.push({combo, weight, mix, ev});
    sum += weight;
  }
  end();
  for (const row of rows) row.weight /= sum;
  return rows;
}

export function opponentRange(street,node,action) {
  const other=street.nodes[action.next];
  if (!other || other.actions[0].move!=="Fold") throw Error("ベットまたはレイズを選んでください。");
  const weights=entryRange(street.ranges[other.actor],street.floatWeights);
  const folds=new Float64Array(combos.length);
  decodeRows(street,other,folds);
  const prior=node.opponent && reader(node.opponent);
  const result=weights.map(({combo,weight})=>({combo,fold:folds[combo.id],
    weight:!prior?weight:street.floatWeights?prior.float():(prior.word()/65535)**2}));
  prior?.end();
  return result;
}

export function handRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const name = r.combo.hand;
    if (!groups.has(name)) groups.set(name, {
      name, weight:0, mixes:[], mix:r.mix.map(()=>0), ev:r.ev.map(()=>0), value:0,
    });
    const group = groups.get(name);
    group.mixes.push(r);
    group.weight += r.weight;
    for (const [i,p] of r.mix.entries()) {
      group.mix[i] += r.weight * p;
      group.ev[i] += r.weight * r.ev[i];
      group.value += r.weight * p * r.ev[i];
    }
  }
  for (const g of groups.values()) {
    g.mix = g.mix.map(x => x/g.weight);
    g.ev = g.ev.map(x => x/g.weight);
    g.value /= g.weight;
  }
  return groups;
}

export function label(a, node, short = false) {
  if (a.move === "Fold") return short ? "Fold" : "フォールド";
  if (a.move === "Check") return short ? "Check" : "チェック";
  if (a.move === "Call") return short ? "Call" : "コール +" + bb(a.to - node.paid);
  if (a.move === "Jam") return short ? "All-in" : "オールイン " + bb(a.to);
  return (short ? a.move==="Raise" ? "R" : "" : a.move === "Bet" ? "ベット " : "レイズ ") + a.pct + "%";
}

// A URL encodes the action index within each successive decision. Only
// load a street after the user has reached it (also for deep links).
export async function follow(example, moves, read = loadGroup) {
  let street = await read(example.file), depth = 0, node = 0;
  const trail = [];
  let end, rareEntry=false;
  for (const [i,index] of moves.entries()) {
    const n = street.nodes[node];
    const a = n?.actions[index];
    if (!a || end) throw Error("指定された手順を開けません");
    trail.push({depth, actor:n.actor, action:a, paid:n.paid, i});
    if (a.next != null) node = a.next;
    else if (a.advance != null) {
      street = await read(street.children[a.advance]);
      if (!street) throw Error("次のストリートを読み込めませんでした");
      rareEntry ||= street.reach<rareReach;
      depth++;
      node = 0;
    } else end = a.move === "Fold" ? "Fold" : a.to === street.stack ? "All-in" : "Showdown";
  }
  return {depth,street,node:street.nodes[node],trail,end,rare:rareEntry || street.nodes[node].reach<rareReach};
}

export function riverInput(book, example, state, hand) {
  const {street,trail,depth} = state;
  if (depth !== 2 || street.board.length !== 5) throw Error("リバーまで進んでください");
  const [oop,ip] = street.ranges.map(data => {
    const weights = new Float64Array(combos.length);
    for (const {combo,weight} of entryRange(data,street.floatWeights)) weights[combo.id] = weight;
    return formatRange(weights);
  });
  const line = ["BTN " + bb(book.open), "SB フォールド", "BB コール"];
  for (const d of [0,1]) {
    line.push(streets[d] + " " + trail.filter(t=>t.depth===d).map(t =>
      players[t.actor]+" "+label(t.action,t,true)).join(" → "));
  }
  return {...book.menu, pot:street.pot, stack:street.stack, rake:book.rake, cap:book.cap,
    board:street.board.join(" "), oop,ip,hand,
    source:{boardId:example.id, stack:book.stack, seats:players, line}};
}
