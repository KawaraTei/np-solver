import {
  Library, readJson, seats, steps, moves, pct, ev, bb, label, color, sortActions, active, comboCount,
  expected, responders, gradient, stage, previous, title, describe, jamName, actionLine, rare, actionOrder,
  groupKey, cutoff, reaches, threshold, minOwn,
} from "./strategy.js";

const $ = q => document.querySelector(q);
const main = $("main");
const dialog = $("dialog");
let lib, tree, node, hand, opponent = "BB", view = "strategy", focusAction = null;
let chartHand = false, chartVisible = false, chartGeneration = 0, request = 0, toastTimer;
const storageKey = "np-favorites";
let shownDepths, currentSeat;

function el(name, cls, text) {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(text, onClick, cls) {
  const b = el("button", cls, text);
  b.onclick = onClick;
  return b;
}
function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "#i-" + id);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}
function selected(b, isOn) { b.setAttribute("aria-pressed", isOn); return b; }
function showModal(name, ...elements) {
  $("#dialogTitle").textContent = name;
  $("#dialogBody").replaceChildren(...elements);
  dialog.showModal();
  dialog.scrollTop = 0;
}
function notify(text) {
  $("#toast").hidden = false;
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 2400);
}
$("#close").onclick = () => dialog.close();
dialog.onclick = e => {
  if (e.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
};

function urlState() {
  const [d, id = "BTN", name = "A5s", mode] = location.hash.slice(1).split("/");
  const first = lib.data.entries[0];
  const stack = Number(d) || 100;
  const ok = lib.has(stack, id.split("-")[0]);
  return { stack: ok ? stack : first.stack, id: ok ? id : first.opener, name, mode };
}
function hash() {
  return "#" + tree.stack + "/" + node.id + "/" + lib.data.hands[hand] +
    (view === "ev" ? "/ev" : focusAction ? "/" + focusAction : "");
}
function syncUrl(replace = true) {
  const route = hash();
  if (location.hash !== route) history[replace ? "replaceState" : "pushState"](null, "", route);
  document.title = (tree.caller ? "3人" : "基本") + " · " + describe(tree, node) + " · " + bb(tree.stack) + "｜NP Solver";
  refreshStar();
}
async function go(stack, id, options = {}) {
  const token = ++request;
  $("#toast").hidden = true;
  const opener = id.split("-")[0];
  main.setAttribute("aria-busy", "true");
  try {
    const loaded = await lib.get(stack, opener, id);
    if (token !== request) return;
    const target = loaded.nodes.find(n => n.id === id);
    if (!target) {
      if (tree && !options.restore) {
        notify(bb(stack) + "ではこのアクションを選べません");
        return;
      }
      notify("この局面がないため、オープンを表示します");
    }
    tree = loaded;
    node = target || tree.nodes[0];
    if (!tree.caller && node.defender) opponent = node.defender;
    if (!responders(tree.opener).includes(opponent)) opponent = "BB";
    const idx = lib.data.hands.indexOf(options.name);
    hand = idx >= 0 ? idx : hand ?? 9;
    if (options.restore) {
      view = options.mode === "ev" ? "ev" : "strategy";
      focusAction = node.actions.find(a => a.move === options.mode)?.move || null;
    } else if (options.keepFilter !== true || !node.actions.some(a => a.move === focusAction)) focusAction = null;
    if (dialog.open) dialog.close();
    main.hidden = false;
    $("#loading").hidden = true;
    syncUrl(!!options.restore);
    render();
    if (options.toTop) window.scrollTo({ top: 0, behavior: "instant" });
  } catch (e) {
    console.error(e);
    if (token !== request) return;
    if (tree) notify("読み込みに失敗しました。もう一度お試しください");
    else fail();
  } finally {
    if (token === request) main.removeAttribute("aria-busy");
  }
}
function restore() {
  if (dialog.open) dialog.close();
  const s = urlState();
  go(s.stack, s.id, { ...s, restore: true });
}
window.addEventListener("popstate", () => lib && restore());

function navigateSeat(seat, defender) {
  if (seat !== tree.opener && node.id.startsWith("SB-BB-l")) return go(tree.stack, seat);
  const suffix = node.id.split("-").slice(2).join("-");
  const id = node.level === 1 ? seat : [seat, defender, suffix].filter(Boolean).join("-");
  go(tree.stack, id);
}
function chooseAllIn() {
  const options = tree.nodes.filter(n => n.defender === opponent && n.id.endsWith("-j"));
  const list = el("div", "option-list");
  const split = tree.nodes[0].actions.some(a => a.move === "Limp");
  const limp = n => n.id.startsWith("SB-BB-l");
  if (split) options.sort((a, b) => Number(limp(a)) - Number(limp(b)) || a.level - b.level);
  for (const n of options) {
    const b = button(null, () => go(tree.stack, n.id));
    const path = el("span", "secondary trail");
    for (const text of actionLine(tree, n)) path.append(el("span", "", text));
    const prefix = split ? (limp(n) ? "リンプ後" : "レイズ後") + " · " : "";
    const heading = n.level === 2 ? "オールイン" : jamName(n);
    b.append(el("strong", "", prefix + n.actor + " vs " + heading), path);
    if (rare(n)) b.append(el("span", "hint", "到達率 0.01%未満"));
    list.append(selected(b, n === node));
  }
  showModal("オールインまでの経緯", list);
}
function sbControls() {
  const allIn = node.id.endsWith("-j");
  const limp = node.id.startsWith("SB-BB-l");
  const root = node.id === "SB";
  const menu = button("vs All-in", chooseAllIn);
  menu.setAttribute("aria-haspopup", "dialog");
  menu.append(icon("down"));
  $("#steps").replaceChildren(
    selected(button("SB 初手", () => go(tree.stack, "SB")), root),
    selected(button("レイズ後", () => go(tree.stack, "SB-BB")), !root && !limp && !allIn),
    selected(button("リンプ後", () => go(tree.stack, "SB-BB-l")), limp && !allIn),
    selected(menu, allIn));
  $("#responders").hidden = root || allIn;
  $("#responders .field-title").textContent = "局面";
  $("#players").setAttribute("aria-label", "局面");
  const path = limp ? ["vs Limp", "vs Iso", "vs 3bet", "vs 4bet"] : ["vs Open", "vs 3bet", "vs 4bet"];
  $("#players").replaceChildren(...path.map((name, i) => {
    const id = (limp ? "SB-BB-l" : "SB-BB") + "-r".repeat(i);
    const b = button(name, () => go(tree.stack, id));
    b.disabled = !tree.nodes.some(n => n.id === id);
    return selected(b, id === node.id);
  }));
}
function raiseControls(opening) {
  $("#responders").hidden = node.level === 1;
  const role = node.level === 2 ? "判断する席" : "3ベット位置";
  $("#responders .field-title").textContent = role;
  $("#players").setAttribute("aria-label", role);
  $("#players").replaceChildren(...responders(opening).map(s => selected(
    button(s, () => navigateSeat(opening, s)), s === opponent)));
  $("#steps").replaceChildren(...steps.map((s, i) => {
    const to = i === 0 ? opening : opening + "-" + opponent + s.suffix;
    const b = button(null, () => i === 4 ? chooseAllIn() : go(tree.stack, to));
    b.append(el("span", "wide", s.label), el("span", "narrow", s.short));
    if (i === 4) { b.append(icon("down")); b.setAttribute("aria-haspopup", "dialog"); }
    b.disabled = !tree.nodes.some(n => n.id === to);
    if (b.disabled) b.title = "このスタックではレイズがオールインになります";
    return selected(b, stage(node.id) === i);
  }));
}
function threeControls() {
  const lines = lib.data.threeWay.lines;
  const keep = node.id.slice(tree.key.length);
  const pick = line => go(tree.stack, groupKey(line) + keep);
  $("#seats").replaceChildren(...seats.filter(s => lines.some(l => l.opener === s)).map(s => {
    const choices = lines.filter(l => l.opener === s && lib.has(tree.stack, groupKey(l)));
    const b = button(s, () => pick(choices.find(l => l.caller === tree.caller) || choices[0]));
    b.disabled = !choices.length;
    return selected(b, s === tree.opener);
  }));
  const callers = lines.filter(l => l.opener === tree.opener);
  $("#responders").hidden = callers.length < 2;
  $("#responders .field-title").textContent = "コール位置";
  $("#players").setAttribute("aria-label", "コール位置");
  $("#players").replaceChildren(...callers.map(line => {
    const b = button(line.caller, () => pick(line));
    b.disabled = !lib.has(tree.stack, groupKey(line));
    return selected(b, line.caller === tree.caller);
  }));
  const jumps = [
    ["", tree.caller + " 初手", tree.caller + " 初手"],
    ["-c", "BB vs コール", "BB vs Call"],
    ["-c-r", "vs スクイーズ", "vs SQ"],
    ["-c-j", "vs オールイン", "vs All-in"],
  ];
  $("#steps").replaceChildren(...jumps.map(([suffix, label, short]) => {
    const id = tree.key + suffix;
    const b = button(null, () => go(tree.stack, id));
    b.append(el("span", "wide", label), el("span", "narrow", short));
    b.disabled = !tree.nodes.some(n => n.id === id);
    return selected(b, node.id === id || (suffix.length > 2 && node.id.startsWith(id + "-")));
  }));
  const parent = previous(tree, node.id).at(-1)?.node;
  const next = $("#branches");
  next.replaceChildren();
  if (parent) next.append(button("‹ 戻る", () => go(tree.stack, parent.id), "previous"));
  const options = node.actions.filter(a => a.next);
  if (options.length) next.append(el("span", "", "次の局面"));
  for (const a of options) {
    const key = { Fold: "Fold", Call: "Call", Squeeze: "SQ", Jam: "All-in", ThreeBet: "3bet", FourBet: "4bet" };
    const child = tree.nodes.find(n => n.id === a.next);
    const b = button(key[a.move] + "後", () => go(tree.stack, a.next));
    b.title = node.actor + " " + label(a) + " → " + title(child);
    b.setAttribute("aria-label", b.title);
    next.append(b);
  }
}

function controls() {
  const opening = tree.opener;
  $("#stack span").textContent = bb(tree.stack);
  const available = lib.data.entries.filter(e => e.caller && e.stack === tree.stack);
  $("#families").hidden = false;
  $("#multi").hidden = !lib.data.entries.some(e => e.caller);
  selected($("#basic"), !tree.caller).onclick = () => {
    if (tree.caller) go(tree.stack, opening);
  };
  const multi = selected($("#multi"), !!tree.caller);
  multi.disabled = !available.length;
  multi.onclick = () => {
    if (tree.caller) return;
    const line = available.find(e => e.opener === opening) || available[0];
    go(tree.stack, groupKey(line) + "-c");
  };
  const sb = tree.nodes[0].actions.some(a => a.move === "Limp");
  $("#responders").classList.toggle("subline", sb);
  $("#branches").hidden = !tree.caller;
  if (tree.caller) threeControls();
  else {
    $("#seats").replaceChildren(...seats.slice(0, 5).map(s => {
      const b = button(s, () => navigateSeat(s, responders(s).includes(opponent) ? opponent : "BB"));
      b.disabled = !lib.has(tree.stack, s);
      return selected(b, s === opening);
    }));
    if (sb) sbControls();
    else raiseControls(opening);
  }
  $("#heading").textContent = title(node);
  const story = $("#history");
  story.replaceChildren();
  if (node.defender) {
    const trail = el("div", "trail");
    for (const text of actionLine(tree, node)) trail.append(el("span", "", text));
    story.append(trail);
  }
  if (tree.caller) story.append(el("span", "arrival", "到達率 " + reaches(node)));
  story.append(el("span", "small-pot", "ポット " + bb(node.pot)));
  const empty = !node.own.some(x => x >= minOwn);
  const message = $("#message");
  message.hidden = !rare(node) && !empty;
  message.textContent = empty ? node.actor + "の全ハンドで残存率が" + pct(minOwn) + "未満のため、全体の頻度のみ表示します" :
    "到達率" + cutoff(node) + "のため、頻度とEVは参考値です";
}

$("#river").onclick = async () => {
  const list = el("div", "option-list river-list");
  const manual = button("レンジと金額を自分で入力", () => location.href = "./river.html#manual", "text-button");
  const note = el("p", "secondary", "2人でフロップへ進む経路を選びます。レンジと金額はリバーの画面で変更できます。" +
    (tree.caller ? "3人でフロップに進む場合は対象外です。" : ""));
  showModal("リバーに引き継ぐ局面", note, manual, list);
  try {
    const { endings } = await import("./river-source.js");
    if (!list.isConnected) return;
    const score = end => end.id === node.id ? 2 :
      end.path.some(e => e.node.id === node.id) ? 1 : 0;
    const candidates = endings(tree).sort((a, b) =>
      score(b) - score(a) || b.probability - a.probability);
    let others = false;
    for (const end of candidates) {
      if (!score(end) && !others) {
        list.append(el("h3", "secondary", "同じオープン位置の別の経路"));
        others = true;
      }
      const b = button(null, () => {
        location.href = "./river.html#" + [tree.stack, end.id, end.move, lib.data.hands[hand]].join("/");
      });
      const who = end.seats.join(" 対 ") + " · ポット " + bb(end.pot);
      b.append(el("strong", "", who));
      const line = el("span", "secondary trail");
      for (const text of end.line) line.append(el("span", "", text));
      b.append(line);
      if (end.probability < threshold(node)) b.append(el("small", "caution", "低到達率"));
      list.append(b);
    }
    if (!candidates.length) note.textContent = "この条件には2人でフロップへ進む経路がありません。";
  } catch { note.textContent = "引き継ぎ先を読み込めませんでした。もう一度お試しください。"; }
};

$("#stack").onclick = async () => {
  const grid = el("div", "depth-picker");
  const note = el("p", "secondary", "局面を確認しています…");
  const seat = tree.key, id = node.id;
  showModal("実効スタック", grid, note);
  let groups;
  try { groups = await lib.overview(seat); }
  catch { note.textContent = "一覧を読み込めませんでした。閉じてもう一度お試しください。"; return; }
  let missing = false, absent = false;
  for (const d of lib.depths) {
    const b = button(bb(d), () => go(d, id, { keepFilter: true }));
    b.disabled = !groups.get(d)?.nodes.some(n => n.id === id);
    if (!groups.has(d)) absent = true;
    else if (b.disabled) missing = true;
    grid.append(selected(b, tree.stack === d));
  }
  note.hidden = !missing && !absent;
  note.textContent = "グレーは" + [absent && "未収録", missing && "同じ局面がないスタック"].filter(Boolean).join("または") + "です。";
};

function situation() {
  const path = previous(tree, node.id);
  const statuses = new Map();
  const openerIndex = seats.indexOf(tree.opener);
  seats.forEach((seat, i) => statuses.set(seat, i < openerIndex ? "フォールド" :
    seat === "SB" ? "0.5bb" : seat === "BB" ? "1bb" : ""));
  if (tree.caller) {
    for (const seat of seats)
      if (![tree.opener, tree.caller, "BB"].includes(seat)) statuses.set(seat, "フォールド");
    statuses.set(tree.opener, bb(tree.nodes[0].facing));
  }
  for (const { node: n, action: a } of path)
    statuses.set(n.actor, a.move === "Fold" ? "フォールド" : bb(a.to));
  if (!tree.caller && node.level > 2) {
    for (const s of seats)
      if (s !== tree.opener && s !== node.defender) statuses.set(s, "フォールド");
  }
  $("#pot").replaceChildren(el("span", "", "ポット"), el("strong", "", bb(node.pot)));
  $("#places").replaceChildren(...seats.map(s => {
    const cls = s === node.actor ? "acting" : statuses.get(s) === "フォールド" ? "out" : "";
    const place = el("div", "place " + s + " " + cls);
    place.append(el("strong", "", s), el("span", "", statuses.get(s)));
    if (s === "BTN") place.append(el("i", "dealer", "D"));
    return place;
  }));
}

function render() {
  controls();
  situation();
  renderMatrix();
  detail();
  loadChart();
}

function paint(n, i, max) {
  if (!active(n, i)) return "var(--empty)";
  if (view === "ev") {
    const value = expected(n, i);
    return "color-mix(in srgb, var(--empty), var(--profit) " +
      (10 + 90 * Math.sqrt(Math.max(0, value) / max)) + "%)";
  }
  if (focusAction) {
    const a = n.actions.find(a => a.move === focusAction);
    return "color-mix(in srgb, var(--empty), " + color(a) + " " + a.mix[i] * 100 + "%)";
  }
  return gradient(sortActions(n), a => a.mix[i]);
}
function chooseHand(i, focus = false) {
  const cells = $("#grid").children;
  selected(cells[hand], false).tabIndex = -1;
  hand = i;
  selected(cells[i], true).tabIndex = 0;
  if (focus) cells[i].focus({ preventScroll: true });
  syncUrl();
  detail();
  drawChart();
}
function renderMatrix() {
  selected($("#strategy"), view === "strategy" && !focusAction);
  selected($("#ev"), view === "ev");
  const max = Math.max(.001, ...lib.data.hands.map((_, i) => active(node, i) ? expected(node, i) : 0));
  const actions = sortActions(node);
  const numeric = view === "ev" || !!focusAction;
  $("#grid").classList.toggle("numeric", numeric);
  const cells = lib.data.hands.map((name, i) => {
    const b = button(null, () => chooseHand(i), "cell");
    const inRange = active(node, i);
    b.classList.toggle("absent", !inRange);
    b.style.background = paint(node, i, max);
    b.append(el("span", "", name));
    const choices = actions.map(a => label(a) + " " + pct(a.mix[i])).join("、");
    b.setAttribute("aria-label", name + " " + (inRange ? choices + "、EV " + ev(expected(node, i)) : "レンジ外"));
    if (numeric && inRange) {
      const value = view === "ev" ? expected(node, i) : actions.find(a => a.move === focusAction).mix[i];
      const text = view === "ev" ? (Math.abs(value) < .005 ? 0 : value).toFixed(value >= 10 ? 1 : 2) : Math.round(value * 100);
      b.append(el("small", "", text));
    }
    selected(b, i === hand).tabIndex = i === hand ? 0 : -1;
    return b;
  });
  $("#grid").replaceChildren(...cells);
  const scale = $("#scale");
  scale.hidden = !numeric;
  if (numeric) {
    const a = actions.find(a => a.move === focusAction);
    const bar = el("div");
    bar.style.background = "linear-gradient(90deg, var(--empty), " + (a ? color(a) : "var(--profit)") + ")";
    scale.replaceChildren(el("span", "", a ? label(a) + " の頻度（%）" : "平均EV（bb）"), el("span", "", "0"), bar,
      el("span", "", a ? "100%" : max.toFixed(2)));
  }
  const totals = $("#totals");
  totals.replaceChildren(...actions.map(a => {
    const b = button(null, () => filter(a));
    b.title = label(a) + "の頻度だけを表示";
    b.style.setProperty("--key", color(a));
    b.append(el("i"), el("span", "", label(a)), el("strong", "", pct(a.frequency)));
    return selected(b, focusAction === a.move);
  }));
  totals.classList.toggle("many", actions.length > 2);
  totals.prepend(el("span", "overall", "全体"));
}
function filter(a) {
  focusAction = focusAction === a.move ? null : a.move;
  view = "strategy";
  syncUrl();
  renderMatrix();
  detail();
}
$("#grid").onkeydown = e => {
  const offset = { ArrowUp: -13, ArrowDown: 13, ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!offset) return;
  e.preventDefault();
  const i = hand + offset;
  if (i >= 0 && i < 169 && (Math.abs(offset) !== 1 || Math.floor(i / 13) === Math.floor(hand / 13)))
    chooseHand(i, true);
};
function setView(to) {
  view = to;
  focusAction = null;
  syncUrl();
  renderMatrix();
  detail();
}
$("#strategy").onclick = () => setView("strategy");
$("#ev").onclick = () => setView("ev");

function detail() {
  const name = lib.data.hands[hand];
  $("#hand").textContent = name;
  $("#oneDepth").textContent = name;
  $("#combos").textContent = comboCount(name) + "コンボ";
  const acted = (tree.caller && node.actor === tree.opener) || previous(tree, node.id).some(e => e.node.actor === node.actor);
  if (acted) $("#combos").append(el("span", "compact-own", "残存率 " + pct(node.own[hand])));
  $("#cards").replaceChildren(...[0, 1].map(i => {
    const red = i === 1 && !name.endsWith("s");
    const card = el("div", "playing-card" + (red ? " red" : ""));
    card.append(el("b", "", name[i]), el("span", "", red ? "♥" : "♠"));
    return card;
  }));
  const box = $("#own");
  box.replaceChildren();
  if (acted) {
    box.append(el("span", "", "ハンドの残存率"), el("strong", "", pct(node.own[hand])));
  }
  const detail = $("#detail");
  const inRange = active(node, hand);
  const primary = node.actions.reduce((best, a) => a.mix[hand] > best.mix[hand] ? a : best);
  const quick = $("#quick");
  quick.replaceChildren();
  if (rare(node)) quick.append(el("span", "caution", "※ 参考値"));
  if (inRange) {
    const summary = el("strong", "", moves[primary.move].name + " " + pct(primary.mix[hand]));
    summary.style.setProperty("--k", color(primary));
    quick.append(summary);
  } else quick.append(el("span", "", "レンジ外"));
  const table = el("table");
  const header = table.createTHead().insertRow();
  for (const s of ["アクション", "全体", name, "EV (bb)"]) header.append(el("th", "", s));
  const body = table.createTBody();
  for (const a of sortActions(node)) {
    const row = body.insertRow();
    const nameCell = row.insertCell();
    const swatch = el("i", "marker");
    swatch.style.background = color(a);
    const actionButton = selected(button(null, () => filter(a), "filter"), a.move === focusAction);
    actionButton.title = label(a) + "の頻度だけを表示";
    actionButton.append(swatch, a.move === "Call" || a.move === "Limp" ?
      moves[a.move].name + " +" + bb(a.to - node.paid) : label(a));
    nameCell.append(actionButton);
    row.insertCell().textContent = pct(a.frequency);
    const mix = row.insertCell();
    mix.textContent = inRange ? pct(a.mix[hand]) : "—";
    const value = row.insertCell();
    value.textContent = inRange ? ev(a.ev[hand]) : "—";
    if (inRange) {
      if (a.mix[hand] > .995) mix.classList.add("primary");
      if (a.ev[hand] > .0005) value.classList.add("profit");
      if (a.ev[hand] < -.0005) value.classList.add("loss");
    }
  }
  detail.replaceChildren(table);
  if (rare(node)) detail.append(el("p", "hint", "※ 到達率" + cutoff(node) + "の参考値"));
  if (!inRange) detail.append(el("p", "hint", "このハンドは前の判断でほぼレンジから外れます。"));
  else detail.append(el("div", "baseline", node.paid === node.facing ?
    "投入済みの1bbを除く、ここからのEV" : "フォールドを0bbとしたEV"));
}

function storage() {
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(rows) ? rows.filter(r => typeof r?.url === "string" && r.url.startsWith("#")) : [];
  } catch { return []; }
}
function writeStorage(rows) {
  try { localStorage.setItem(storageKey, JSON.stringify(rows)); return true; }
  catch { notify("このブラウザでは保存できません"); return false; }
}
function refreshStar() {
  const on = storage().some(r => r.url === hash());
  const b = selected($("#favorite"), on);
  b.title = on ? "お気に入りから削除" : "お気に入りに追加";
  b.setAttribute("aria-label", b.title);
}
$("#favorite").onclick = () => {
  const rows = storage();
  const display = view === "ev" ? "EV" : focusAction ? moves[focusAction].name + "頻度" : "戦略";
  const item = { url: hash(), name: describe(tree, node), info: bb(tree.stack) + " · " + lib.data.hands[hand] + " · " + display };
  const remove = rows.some(r => r.url === item.url);
  if (writeStorage(remove ? rows.filter(r => r.url !== item.url) : [item, ...rows])) {
    notify(remove ? "お気に入りから削除しました" : "お気に入りに追加しました");
    refreshStar();
  }
};
$("#saved").onclick = () => {
  const list = el("div", "option-list");
  for (const row of storage()) {
    const b = button(null, () => {
      dialog.close();
      if (location.hash === row.url) restore();
      else location.hash = row.url;
    });
    const category = row.url.split("/")[1]?.includes(".") ? "3人" : "基本";
    b.append(el("strong", "", category + " · " + row.info), el("span", "secondary", row.name));
    list.append(b);
  }
  if (!list.childElementCount) list.append(el("p", "", "局面名の横の星を押すと、このブラウザに保存できます。"));
  showModal("お気に入り", list);
};
$("#share").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    notify("局面のリンクをコピーしました");
  } catch {
    const input = el("input", "link-input");
    input.readOnly = true;
    input.value = location.href;
    showModal("局面のリンク", input);
    input.select();
  }
};

$("#model").onclick = () => {
  if (!tree) return;
  const m = lib.data, p = tree.history.at(-1), a = m.accuracy, s = m.sizing;
  const details = el("div", "explanation");
  function section(name, text) {
    details.append(el("h3", "", name), el("p", "", text));
  }
  const evNote = "選択後も自分と相手は計算時の平均戦略を使います。ほぼ選ばないアクションのEVは、その後の打ち方により大きく変わります。";
  section(m.name + " · 6-max · " + bb(tree.stack), "ブラインドは0.5 / 1bb、アンティなし。フロップを見た場合のレーキは" +
    +(m.rake * 100).toFixed(2) + "%、上限は" + bb(m.cap) + "です。");
  section("ベットサイズ", "オープンは" + s.opens.map((size, i) => seats[i] + " " + bb(size)).join("、") + "。3ベットはIPで" +
    s.threeIp + "倍、SBで" + s.threeSb + "倍、OOPのBBで" + s.threeBb + "倍。4ベットはIPで" + s.fourIp + "倍、OOPで" + s.fourOop + "倍です。レイズ額には投入済みのチップを含みます。");
  if (tree.caller) {
    const cfg = m.threeWay, t = cfg.accuracy;
    const trio = tree.opener + "・" + tree.caller + "・BB";
    section("コールドコールとスクイーズ", "基本モデルの" + tree.opener + "のオープンレンジを固定し、" +
      trio + "の3人で計算しています。他の席はフォールド固定です。" + tree.caller +
      "がコールした後のBBのレイズ（SQ）は、オープンの" + cfg.squeeze + "倍です。");
    section("配札と勝率", "3人の6枚は重複しないように配り、途中で降りた人の手札も考慮します。配れる手札の組み合わせごとに" +
      cfg.samples.toLocaleString("ja") + "回ボードを抽選し、同着時はポットを等分します。");
    section("コール後の近似", "フロップとリバーでポットの50%、80%をベットできます。2人なら各ラウンドで1回までレイズできます。3人でフロップを見た場合、ベットに対してはコールかフォールドです。ターン単独の判断は省略します。");
    section("頻度とEV", "全体はこの局面に来たレンジでの頻度、残存率はその手札で自分がここまでの行動を取る確率です。残存率" + pct(minOwn) + "未満をレンジ外とします。コールの金額は追加分です。EVはここで降りたときとの差です。" + evNote);
    section("到達率と精度", tree.opener + "の初手からこの局面に進む確率は" + reaches(node) +
      "です。到達率" + cutoff(node) + "の頻度・EVは参考値です。コール後の価値を固定すると、各席が単独で戦略を変えて得られる改善幅の合計は、オープン1回あたり" +
      p.gain.toFixed(5) + "bbです。抽選誤差や省略した分岐の影響は含みません。");
    section("反復", p.round + "回の更新で、プリフロップは各" + t.warmup + "回、最後は" +
      t.preflop.toLocaleString("ja") + "回反復しました。最後の更新で" + tree.caller +
      "の初手の配分は平均" + (100 * p.rangeDelta).toFixed(2) + "ポイント変化しました。");
    showModal("計算条件", details);
    return;
  }
  if (s.sbIsolation) section("SBのリンプ", "SBは追加0.5bbでリンプできます。BBはチェック、合計" +
    bb(s.sbIsolation) + "のアイソレイズ、オールインを選べます。チェックできる局面のEVは、投入済みのブラインドを除いた今後の収支です。");
  section("基本モデルの範囲", "オープンにコールできるのはBBだけです。1人が参加した後の判断は、オープンした人とその相手に限ります。手札の重複はオープンした人と各相手の間だけで考慮します。" +
    (m.threeWay ? "3人の分岐は「コールドコール・スクイーズ」で別に計算しています。" : ""));
  section("コール後の近似", "オールインの勝率は全ボードから集計。通常のコール後は、フロップで手札を" + m.chance.flops +
    "組、リバーで8段階に分け、対戦の組合せをサンプリングします。ベットはフロップでポットの50%、リバーで80%。各ラウンドのレイズは1回までで、ターン単独の判断は省いています。");
  section("頻度とEVの読み方", "「全体」はこの局面に来たレンジでの頻度です。残存率は、その手札で自分がここまでのアクションを選ぶ確率です。" + pct(minOwn) + "未満のハンドは暗く表示します。コール額は追加で支払う額です。アクション名を押すと、その頻度だけを表示できます。フォールドできる局面では、ここで降りたときとの差をEVで示します。" + evNote);
  const reach = reaches(node);
  section("反復と到達率", "初手からこの局面に進む確率は" + reach + "です。レンジを" + p.round + "回更新し、各回でプリフロップを" +
    a.preflop.toLocaleString("ja") + "回、コール後を" + a.postflop.toLocaleString("ja") + "回反復しました。直近の更新で" +
    tree.opener + "のオープン頻度はハンド別に平均" + (100 * p.rangeDelta).toFixed(2) + "ポイント変わりました。");
  section("精度の目安", "コール後の価値を固定したとき、各プレイヤーが単独で戦略を変えて得られる改善幅の合計は、1配札あたり" +
    p.gain.toFixed(5) + "bbです。省略した局面や手札の分類による誤差は含みません。");
  showModal("計算条件", details);
};

$("#allDepths").onclick = () => { chartHand = false; loadChart(); };
$("#oneDepth").onclick = () => { chartHand = true; loadChart(); };

function detailsFor(seat) {
  return lib.details(seat, node.id);
}

async function loadChart() {
  if (!chartVisible) return;
  const ticket = ++chartGeneration;
  const seat = tree.key;
  selected($("#allDepths"), !chartHand);
  selected($("#oneDepth"), chartHand);
  currentSeat = null;
  $("#chart").replaceChildren(el("span", "secondary", "比較データを読み込んでいます…"));
  $("#compare").replaceChildren();
  try {
    const group = chartHand ? await detailsFor(seat) : await lib.overview(seat);
    if (ticket !== chartGeneration) return;
    currentSeat = seat;
    shownDepths = group;
    drawChart();
  } catch (e) {
    if (ticket !== chartGeneration) return;
    console.error(e);
    $("#chart").replaceChildren(button("比較データを再読み込み", loadChart, "text-button"));
  }
}
function chooseDepth(d) {
  go(d, node.id, { keepFilter: true, toTop: true });
}
function drawChart() {
  if (!chartVisible || currentSeat !== tree.key) return;
  const chart = $("#chart");
  chart.replaceChildren();
  let caution = false, missing = false, absent = false, out = false;
  for (const d of lib.depths) {
    const n = shownDepths.get(d)?.nodes.find(n => n.id === node.id);
    const b = selected(button(null, () => chooseDepth(d)), d === tree.stack);
    const bar = el("span", "column");
    if (n && (!chartHand || active(n, hand))) {
      const value = a => chartHand ? a.mix[hand] : a.frequency;
      const actions = sortActions(n);
      bar.style.background = gradient(actions, value, "top");
      b.title = bb(d) + "  " + actions.map(a => label(a) + " " + pct(value(a))).join("、");
    } else {
      bar.classList.add("unavailable");
      b.title = bb(d) + (n ? " レンジ外" : shownDepths.has(d) ? " 該当する局面なし" : " 未収録");
      b.disabled = !n;
      if (n) out = true;
      else if (shownDepths.has(d)) missing = true;
      else absent = true;
    }
    if (n && rare(n)) {
      caution = true;
      b.classList.add("rare");
      b.title += "（到達率" + cutoff(n) + "）";
    }
    b.setAttribute("aria-label", b.title);
    b.append(bar, el("small", "", d));
    chart.append(b);
  }
  const info = $("#compare");
  const ref = el("div");
  ref.append(el("span", "", "単位 bb"));
  if (caution) ref.append(el("span", "caution", "※ 到達率" + cutoff(node)));
  const hatched = [out && "レンジ外", missing && "該当なし", absent && "未収録"].filter(Boolean);
  if (hatched.length) ref.append(el("span", "", "斜線は" + hatched.join("・")));
  info.replaceChildren(ref, button("数値を比較", () => compare(chartHand ? "hand" : "all"), "text-button"));
}
async function compare(mode) {
  const controls = el("div", "segments small compare-tabs");
  const caption = el("p", "secondary trail");
  for (const text of [...actionLine(tree, node, true), title(node)]) caption.append(el("span", "", text));
  const handName = lib.data.hands[hand];
  const panel = el("div", "compare-list");
  for (const [id, text] of [["all", "全体"], ["hand", handName + " 頻度"], ["ev", handName + " EV"]])
    controls.append(selected(button(text, () => compare(id)), mode === id));
  showModal("スタック比較", caption, controls, panel);
  panel.textContent = "読み込み中…";
  let group;
  try { group = await (mode === "all" ? lib.overview(tree.key) : detailsFor(tree.key)); }
  catch { panel.textContent = "読み込みに失敗しました。項目を選び直してください。"; return; }
  if (!panel.isConnected) return;
  panel.replaceChildren();
  const series = lib.depths.map(d => ({ d, n: group.get(d)?.nodes.find(n => n.id === node.id) }));
  const actions = actionOrder
    .filter(move => series.some(({ n }) => n?.actions.some(a => a.move === move)));
  const header = el("div", "compare-row compare-label");
  header.append(el("span", "", "bb"));
  for (const m of actions) {
    const label = el("span", "", m === "Jam" ? "All-in" : m === "Squeeze" ? "SQ" : moves[m].name);
    const values = new Set(series.map(({ n }) => n?.actions.find(a => a.move === m)?.to).filter(v => v != null));
    if (values.size === 1 && !["Jam", "Fold", "Call", "Check", "Limp"].includes(m)) label.append(el("small", "", bb([...values][0])));
    header.append(label);
  }
  panel.append(header);
  const notes = el("div", "compare-notes");
  if (series.some(({ n }) => n && rare(n))) notes.append(el("span", "caution", "※ 到達率" + cutoff(node) + "の参考値"));
  if (mode === "ev") notes.append(el("span", "", actions.includes("Check") ?
    "投入済みの1bbを除くEV（bb）" : "EVの単位はbb。フォールドは0bb。"));
  if (actions.includes("Jam")) notes.append(el("span", "", "All-inは各行のスタック全額"));
  if (notes.childElementCount) controls.after(notes);
  for (const { d, n } of series) {
    const b = selected(button(null, () => chooseDepth(d), "compare-row"), tree.stack === d);
    b.disabled = !n;
    const depth = el("strong", "", d);
    if (n && rare(n)) depth.append(el("i", "caution", "※"));
    b.append(depth);
    if (!n || (mode !== "all" && !active(n, hand))) {
      b.classList.add("unavailable");
      b.append(el("span", "", n ? "レンジ外" : group.has(d) ? "該当なし" : "未収録"));
    } else {
      for (const m of actions) {
        const a = n.actions.find(act => act.move === m);
        b.append(el("span", "", !a ? "—" : mode === "ev" ? ev(a.ev[hand]) : pct(mode === "all" ? a.frequency : a.mix[hand])));
      }
    }
    panel.append(b);
  }
}
const observer = new IntersectionObserver(events => {
  chartVisible = events[0].isIntersecting;
  if (tree && chartVisible) loadChart();
}, { rootMargin: "500px 0px" });
observer.observe($("#depthBox"));

function fail() {
  const notice = $("#loading");
  notice.hidden = false;
  notice.replaceChildren(el("p", "", "局面を読み込めませんでした。"), button("再読み込み", () => location.reload(), "selector"));
}
try {
  lib = new Library(await readJson("./data/index.json"));
  $("#game").replaceChildren(lib.data.name, el("span", "", " · 6-max"));
  restore();
} catch (e) { console.error(e); fail(); }
