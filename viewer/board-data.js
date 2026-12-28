import { combos, formatRange } from "./river-cards.js";
import { bb } from "./strategy.js";
import { unpackBoard } from "./board-transfer.js";

export const streets = ["フロップ", "ターン", "リバー"];
export const players = ["BB", "BTN"];
export const rareReach = .001;

// The rate of a size is conditional on the bettor's decision. Its reach
// also includes the preceding BB check in the CB table.
export function comparedBet(flop,vsCbet,pct) {
  const actions=vsCbet?flop.ip:flop.lead;
  const replies=vsCbet?flop.facingCbet:flop.facingLead;
  let choice;
  for (const reply of replies) {
    if (pct!=null && reply.pct!==pct) continue;
    const frequency=actions[reply.move].frequency;
    if (!choice || frequency>choice.frequency) choice={...reply,frequency};
  }
  return choice;
}

export async function loadGroup(name) {
  if (!/^b-[0-9a-f]{24}\.bin$/.test(name)) throw Error("計算ファイル名を確認してください");
  const res = await fetch("./data/" + name);
  if (!res.ok) throw Error("アクション表を読み込めませんでした");
  const bytes = new Uint8Array(await res.arrayBuffer());
  const raw = new Blob([bytes]).stream();
  const stream = bytes[0] === 31 && bytes[1] === 139 ? raw.pipeThrough(new DecompressionStream("gzip")) : raw;
  return unpackBoard(new Uint8Array(await new Response(stream).arrayBuffer()));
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
  function real(bytes) {
    scratch ??= new DataView(new ArrayBuffer(8));
    for (let offset=0; offset<bytes; offset+=2) scratch.setUint16(offset,word(),true);
    return bytes===8 ? scratch.getFloat64(0,true) : scratch.getFloat32(0,true);
  }
  function end() { if (i !== s.length) throw Error("手札のデータが一致しません"); }
  return {byte, word, float:()=>real(4), double:()=>real(8), end, size:s.length};
}

// Only river entry ranges become inputs to a new solve. Keep their
// normalized weights bit-for-bit, even for very small mixed frequencies.
export function rangeStride(board,floatWeights) {
  return board.length===5 ? 10 : floatWeights ? 6 : 4;
}

function entryRange(data,{board,floatWeights}) {
  const {word, float, double, size, end} = reader(data);
  const stride=rangeStride(board,floatWeights);
  const weight=stride===10 ? double : floatWeights ? float : ()=>word()/65535;
  const hands = Array.from({length:size/stride}, () =>
    ({combo:combos[word()], weight:weight()}));
  end();
  return hands;
}

// A node stores its own conditional mass, so rounding the strategy of a
// previous bet cannot make a rare but valid response disappear.
export function decodeRows(street, node, folds) {
  const {byte,word,float,end} = reader(node.table);
  const hands = entryRange(street.ranges[node.actor],street);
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

function priorRange(street,node) {
  const weights=entryRange(street.ranges[1-node.actor],street);
  const prior=node.opponent && reader(node.opponent);
  const result=weights.map(({combo,weight})=>({combo,
    weight:!prior?weight:street.floatWeights?prior.float():(prior.word()/65535)**2}));
  prior?.end();
  return result;
}

export function opponentRange(street,node,action) {
  const other=street.nodes[action.next];
  if (!other || other.actions[0].move!=="Fold") throw Error("ベットまたはレイズを選んでください。");
  const folds=new Float64Array(combos.length);
  decodeRows(street,other,folds);
  return priorRange(street,node).map(r=>({...r,fold:folds[r.combo.id]}));
}

// The previous actor's opponent is the current actor. The two independent
// reach vectors go into the showdown calculation before card removal.
// decodeRows().weight is already a joint marginal and cannot be used here.
export function nodeRanges(street,node) {
  const prior=n=>{
    const index=street.nodes.indexOf(n);
    const parent=street.nodes.find(p=>p.actions.some(a=>a.next===index));
    if (!parent) throw Error("直前の判断が見つかりません。");
    return parent;
  };
  const own=n=>n===street.nodes[0]?entryRange(street.ranges[n.actor],street):priorRange(street,prior(n));
  const ranges=[new Float64Array(combos.length),new Float64Array(combos.length)];
  for (const {combo,weight} of own(node)) ranges[node.actor][combo.id]=weight;
  const opponent=ranges[1-node.actor];
  if (node.opponent || node===street.nodes[0]) {
    for (const {combo,weight} of priorRange(street,node)) opponent[combo.id]=weight;
  } else {
    // A decision facing a shove only has fold/call and no stored prior.
    const parent=prior(node);
    const index=parent.actions.findIndex(a=>street.nodes[a.next]===node);
    const mix=new Float64Array(combos.length);
    for (const row of decodeRows(street,parent)) mix[row.combo.id]=row.mix[index];
    for (const {combo,weight} of own(parent)) opponent[combo.id]=weight*mix[combo.id];
  }
  return ranges;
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
    for (const {combo,weight} of entryRange(data,street)) weights[combo.id] = weight;
    return formatRange(weights);
  });
  const line = ["BTN " + bb(book.open), "SB フォールド", "BB コール"];
  for (const d of [0,1]) {
    line.push(streets[d] + " " + trail.filter(t=>t.depth===d).map(t =>
      players[t.actor]+" "+label(t.action,t,true)).join(" → "));
  }
  // Carry the river history as a display destination only. The solver
  // must still receive the ranges and pot from the start of the street.
  const river=trail.filter(t=>t.depth===2).map(({action:{move,to}})=>({move,to}));
  return {...book.menu, pot:street.pot, stack:street.stack, rake:book.rake, cap:book.cap,
    board:street.board.join(" "), oop,ip,hand,
    source:{boardId:example.id, stack:book.stack, seats:players, line, river}};
}
