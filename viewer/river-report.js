import { classes, combos, cards, parseBoard } from "./river-cards.js";
import { pct as percent, bb, ev, seatText } from "./strategy.js";

const handByName = new Map(combos.map(c => [c.name, c.hand]));
const colors = ["#c86c3f", "#c44155", "#ab3f7f", "#8853a7", "#674ba9"];

function describeActions(n) {
  let index = 0;
  return n.actions.map((a, i) => {
    const to = bb(a.to);
    const [title, short, color] = a.move === "Fold" ? ["フォールド", "Fold", "var(--fold)"] :
      a.move === "Check" ? ["チェック", "Check", "var(--call)"] :
      a.move === "Call" ? ["コール +" + bb(a.to - n.paid), "Call", "var(--call)"] :
      a.move === "Jam" ? ["オールイン " + to, "All-in", "var(--jam)"] :
      [(a.move === "Bet" ? "ベット " : "レイズ ") + to, to, colors[index++]];
    return { title, short, color, i, next:a.next, frequency:a.frequency };
  });
}

// Aggregate within a class using both players' reach and actual card removal,
// so a flush blocker and a non-blocker need not carry the same weight.
function aggregate(node, indices) {
  const weight = indices.reduce((sum, i) => sum + node.reach[i], 0);
  if (!(weight > 0)) return null;
  const mean = column => indices.reduce((sum, i) => sum + node.reach[i] * column[i], 0) / weight;
  const mix = node.actions.map(a => mean(a.mix));
  const actionEv = node.actions.map(a => mean(a.ev));
  let value = 0;
  for (const i of indices)
    for (const a of node.actions) value += a.mix[i] * a.ev[i] * node.reach[i] / weight;
  const own = Math.max(...indices.map(i => node.own[i]));
  return { weight, mix, actionEv, equity:mean(node.equity), value, own };
}

function gradient(labels, row) {
  const stops = [];
  let start = 0;
  for (const action of labels.slice().reverse()) {
    const end = start + 100 * row.mix[action.i];
    if (end > start) stops.push(action.color + " " + start + "% " + end + "%");
    start = end;
  }
  return stops.length ? "linear-gradient(to right," + stops.join(",") + ")" : "var(--empty)";
}

export function renderReport(solution, { card, el, button, press }) {
  const $ = text => document.querySelector(text);
  const { input, status, hands, nodes } = solution;
  const group = new Map(classes.map(name => [name, []]));
  hands.forEach((hand, i) => group.get(handByName.get(hand)).push(i));
  const names = input.source?.seats.map(seatText) || ["OOP", "IP"];
  const seats = ["OOP", "IP"].map((s, i) => input.source ? s + " · " + names[i] : s);
  const reached = input.target > 0 && status.percent <= input.target;
  const gapText = "改善幅 " + status.percent.toFixed(4) + "%";
  const state = input.target > 0 && !reached ? "反復上限に到達" : reached ? "目標以下" : "反復完了";
  $("#outBoard").replaceChildren(...parseBoard(input.board).map(i => card(cards[i])));
  $("#metrics").replaceChildren(el("span", "", status.iteration.toLocaleString("ja") + "回 · " +
    solution.seconds.toFixed(2) + "秒"), el("span", "", gapText),
    el("span", reached ? "profit" : "caution", state));
  const stats = $("#qualityInfo");
  stats.replaceChildren(...seats.map((name, i) => el("p", "secondary", name + "  EV " + ev(status.ev[i]) +
    "bb　改善幅 " + status.gain[i].toFixed(5) + "bb")),
    el("p", "secondary", "初期ポット " + bb(input.pot) + " · 残り " + bb(input.stack) +
      " · レーキ " + +(input.rake * 100).toFixed(4) + "%（上限" + bb(input.cap) + "）"),
    el("p", "secondary", "片側ずつ相手の戦略を固定して最適に応答した場合のEV増分の合計は " +
      status.gap.toFixed(5) + "bb。初期ポットの" + status.percent.toFixed(4) + "%です。" +
      (input.target ? "目標は" + input.target + "%です。" : "")),
    el("p", "secondary", "上のEVはリバー開始時点からの収支です。エクイティは相手の現在のレンジに対する取り分で、同着は半分として数えます。"));
  let current, labels, rows, selected, suit = null, valueMode = false;
  const chosenBySeat = [];
  let byHand = false;
  $("#allMix").onclick = () => { byHand = false; actionBar(); };
  $("#handMix").onclick = () => { byHand = true; actionBar(); };
  $("#strategy").onclick = () => { valueMode = false; grid(); };
  $("#showEv").onclick = () => { valueMode = true; grid(); };

  function show(id, pick, message="") {
    const returning = current && $("#path").getBoundingClientRect().top < 0;
    current = nodes[id];
    labels = describeActions(current);
    rows = new Map();
    for (const [name, indices] of group) {
      const stats = aggregate(current, indices);
      if (stats) rows.set(name, stats);
    }
    selected = handByName.get(pick) ?? pick ?? chosenBySeat[current.actor] ?? selected;
    const exact = handByName.has(pick);
    const i = exact ? hands.indexOf(pick) : -1;
    suit = i>=0 && current.reach[i]>0 ? i : null;
    if (pick && (!rows.has(selected) || (exact && suit==null)))
      message="選んだ手札は再計算後のこの判断に残っていません。";
    if (suit!=null) byHand=true;
    $("#restoreNote").hidden=!message;
    $("#restoreNote").textContent=message;
    if (!rows.has(selected))
      selected = [...rows].sort((a,b) => b[1].weight - a[1].weight)[0]?.[0];
    chosenBySeat[current.actor] = selected;
    const path = $("#path");
    path.replaceChildren();
    const trail = [];
    for (let n = current; n.parent != null; n = nodes[n.parent]) {
      const parent = nodes[n.parent];
      trail.unshift([parent.actor, describeActions(parent)[n.via].title, n.id]);
    }
    if (current.parent != null) path.append(button("‹ 戻る", () => show(current.parent), ""));
    path.append(current.id ? button("最初から", () => show(0), "") : el("span", "", "リバー開始"));
    for (const [actor, title, to] of trail) {
      const text = names[actor] + " " + title;
      path.append(el("i", "", "›"), to === id ? el("span", "", text) : button(text, () => show(to), ""));
    }
    $("#actor").textContent = seats[current.actor] + " の判断";
    $("#potNow").textContent = "ポット " + bb(current.pot);
    grid();
    details();
    if (returning) $("#outBoard").scrollIntoView({block:"start", behavior:"instant"});
  }

  function actionBar() {
    press($("#allMix"), !byHand);
    const pick = press($("#handMix"), byHand);
    pick.disabled = !selected;
    pick.replaceChildren(suit == null ? selected || "選択" : card(hands[suit].slice(0,2), true));
    if (suit != null) pick.append(" ", card(hands[suit].slice(2), true));
    const entry = byHand && selected ? suit == null ? rows.get(selected) : aggregate(current, [suit]) : null;
    const risk = $("#riverRisk");
    risk.hidden = current.probability >= .001 && (!entry || entry.own >= .005);
    if (!risk.hidden) risk.textContent = current.probability < .001 ?
      "リバー開始後の到達率が0.1%未満のため参考値です。" :
      "選択した手札は残存率0.5%未満のため参考値です。";
    const bar = $("#actionBar");
    bar.replaceChildren(...labels.map(a => {
      const next = a.next != null && nodes[a.next].probability > 0;
      const b = button("", () => show(a.next), "");
      b.setAttribute("aria-label", a.title + (next ? "後の判断" : "で終了"));
      b.disabled = !next;
      b.style.setProperty("--k", a.color);
      b.title = a.title;
      b.append(el("span", "", a.short + (next ? " ›" : "")), el("strong", "", percent(entry ? entry.mix[a.i] : a.frequency)));
      return b;
    }));
  }

  function grid() {
    press($("#strategy"), !valueMode);
    press($("#showEv"), valueMode);
    const matrix = $("#resultGrid");
    matrix.classList.toggle("numeric", valueMode);
    const max = Math.max(.01, ...Array.from(rows.values(), r => r.value));
    matrix.replaceChildren(...classes.map(name => {
      const r = rows.get(name);
      const cell = button(name, () => {
        const previous = matrix.querySelector('[aria-pressed="true"]');
        if (previous) press(previous, false);
        selected = chosenBySeat[current.actor] = name;
        suit = null;
        press(cell, true);
        details();
      }, "");
      cell.disabled = !r;
      if (r) {
        const intensity = Math.sqrt(Math.max(0, r.value) / max);
        cell.style.background = valueMode ?
          "color-mix(in srgb,var(--empty),var(--profit) " + (8 + 92 * intensity) + "%)" : gradient(labels, r);
        if (valueMode) cell.append(el("small", "", Math.abs(r.value) < .05 ? "0.0" : r.value.toFixed(Math.abs(r.value) < 10 ? 1 : 0)));
        cell.classList.toggle("faint", r.own < .005);
        cell.title = name + "  EV " + ev(r.value) + "bb";
      }
      return press(cell, name === selected);
    }));
    $("#gridNote").textContent = (valueMode ? "平均EV（bb）　" : "") + "薄いマスは残存率0.5%未満";
  }

  function details() {
    actionBar();
    const tableBox = $("#actionTable"), suits = $("#suits");
    if (!selected) {
      tableBox.replaceChildren(el("p", "secondary", "この判断に到達する組み合わせがありません。"));
      suits.replaceChildren();
      return;
    }
    const stats = suit == null ? rows.get(selected) : aggregate(current, [suit]);
    const title = el("div", "choice-head");
    const which = el("h2", "", names[current.actor] + " · ");
    which.append(suit == null ? selected : pair(suit));
    title.append(which,
      el("span", "secondary", "エクイティ " + percent(stats.equity) + "　EV " + ev(stats.value) + "bb"));
    const table = el("table"), head = el("tr");
    for (const s of ["アクション", "全体", suit == null ? selected : "選択", "EV (bb)"]) head.append(el("th", "", s));
    table.append(head);
    for (const a of labels.slice().reverse()) {
      const row = el("tr");
      const first = el("td");
      const dot = el("span", "marker");
      dot.style.background = a.color;
      const link = a.next != null && nodes[a.next].probability > 0;
      first.append(dot, link ? button(a.title + " ›", () => show(a.next), "") : el("span", "", a.title));
      const v = stats.actionEv[a.i];
      row.append(first, el("td", "", percent(a.frequency)), el("td", "", percent(stats.mix[a.i])),
        el("td", v > .0005 ? "profit" : v < -.0005 ? "loss" : "", ev(v)));
      table.append(row);
    }
    tableBox.replaceChildren(title, table, el("p", "baseline", "この判断からのEV。› で次の判断に進みます。"));
    if (stats.own < .005) tableBox.append(el("p","hint", "残存率0.5%未満のため参考値です。"));
    const members = group.get(selected).filter(i => current.reach[i] > 0);
    const header = el("div", "choice-head");
    header.append(el("h2", "", selected + " · " + members.length + "コンボ"),
      suit == null ? el("span", "secondary", "戦略 / EV (bb)") :
        button(selected + " 全体に戻る", () => { suit = null; details(); }));
    suits.replaceChildren(header);
    for (const i of members) {
      const entry = aggregate(current, [i]);
      const b = button("", () => { suit = suit === i ? null : i; details(); }, "combo-line");
      const mix = el("span", "mix");
      mix.style.background = gradient(labels, entry);
      b.append(pair(i), mix, el("span", "value", ev(entry.value)));
      b.classList.toggle("faint", entry.own < .005);
      b.setAttribute("aria-label", hands[i] + " EV " + ev(entry.value) + "bb");
      suits.append(press(b, suit === i));
    }
    if (members.some(i => current.own[i] < .005)) suits.append(el("p", "hint", "※ 残存率0.5%未満の参考値"));
    function pair(i) {
      const p = el("span", "pair");
      p.append(card(hands[i].slice(0,2), true), " ", card(hands[i].slice(2), true));
      return p;
    }
  }
  // A user can change bet sizes or the effective stack before solving.
  // Follow the actual moves and amounts, never the old action indices.
  let start=0;
  const path=input.source?.river;
  if (Array.isArray(path)) for (const step of path) {
    const move=nodes[start].actions.find(a=>a.move===step?.move && a.to===step?.to);
    if (move?.next==null || !nodes[move.next].probability) {
      show(0,null,"元の手順がこの条件にないため、リバー開始時を表示しています。");
      return;
    }
    start=move.next;
  }
  show(start,input.hand);
}
