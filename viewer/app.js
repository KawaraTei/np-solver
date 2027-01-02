import {
  Library, readJson, seats, steps, moves, pct, ev, bb, label, color, sortActions, active, comboCount,
  expected, responders, gradient, stage, previous, title, describe, jamName, actionLine, rare, actionOrder,
  groupKey, cutoff, reaches, threshold, minOwn, directId, comparisonSpots, profileFor, firstMix, seatText, decisionKey,
} from "./strategy.js";
import { defense, benchmark, compareToCall } from "./defense.js";
import { sizePanel, guidePanel } from "./sizes.js";

const $ = q => document.querySelector(q);
const main = $("main");
const dialog = $("dialog");
let lib, tree, node, hand, opponent = "BB", view = "strategy", focusAction = null;
let chartHand = false, chartVisible = false, chartGeneration = 0, request = 0, toastTimer;
const storageKey = "np-favorites";
let shownDepths, currentSeat;
let study = false, studyStack, listDeltas = true;
const studyTitle = () => bb(studyStack) + "詳細";

function el(name, cls, text) {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = seatText(text);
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
  $("#guideBack").hidden = true;
  $("#dialogTitle").textContent = seatText(name);
  $("#dialogBody").replaceChildren(...elements);
  if (!dialog.open) dialog.showModal();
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
  const [d, spot = (studyStack && directId(lib, "BTN")) || "BTN", name = "A5s", mode, tab] = location.hash.slice(1).split("/");
  const id = decisionKey(spot);
  const first = lib.data.entries[0];
  const stack = Number(d) || studyStack || 100;
  const ok = lib.has(stack, id.split("-")[0]);
  return { stack: ok ? stack : first.stack, id: ok ? id : groupKey(first), name, mode, study: tab === "study" };
}
function hash() {
  const mode = view === "ev" ? "ev" : focusAction || "";
  const shared = study && tree.opener === "SB";
  return "#" + tree.stack + "/" + node.id + "/" + lib.data.hands[hand] +
    (mode || shared ? "/" + mode : "") + (shared ? "/study" : "");
}
function syncUrl(replace = true) {
  const route = hash();
  if (location.hash !== route) history[replace ? "replaceState" : "pushState"](null, "", route);
  document.title = (study ? studyTitle() : tree.solveOpen ? "初手から3人" : tree.caller ? "オープン固定" : "基本") + " · " + describe(tree, node) + " · " + bb(tree.stack) + "｜NP Solver";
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
    study = !!loaded.field || (stack === studyStack &&
      (loaded.solveOpen && loaded.opener === "BTN" || loaded.opener === "SB" && (options.study ?? study)));
    tree = loaded;
    node = target || tree.nodes[0];
    if (!tree.caller && !tree.field && node.defender) opponent = node.defender;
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
    if (options.toMatch && !$("#match").hidden) $("#match").scrollIntoView({ block: "center" });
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
  const lines = lib.data.threeWay.lines.filter(l => (!l.stack || l.stack === tree.stack) &&
    !(tree.stack === studyStack && l.solveOpen && l.opener === "BTN"));
  const keep = node.id.slice(tree.key.length).replace(/^-o/, "");
  const pick = line => {
    if (groupKey(line) === tree.key) return;
    const suffix = !line.solveOpen && keep.startsWith("-f") ? "-c" : keep;
    go(tree.stack, groupKey(line) + (line.solveOpen ? "-o" : "") + suffix);
  };
  $("#seats").replaceChildren(...seats.filter(s => lines.some(l => l.opener === s)).map(s => {
    const choices = lines.filter(l => l.opener === s && lib.has(tree.stack, groupKey(l)));
    const b = button(s, () => pick(choices.find(l => groupKey(l) === tree.key) ||
      choices.find(l => l.solveOpen) || choices.find(l => l.caller === tree.caller) || choices[0]));
    b.disabled = !choices.length;
    return selected(b, s === tree.opener);
  }));
  const callers = lines.filter(l => l.opener === tree.opener);
  $("#responders").hidden = callers.length < 2;
  const pair = new Set(callers.map(l => l.caller)).size === 1;
  const option = pair ? "オープンレンジ" : "コール位置";
  $("#responders .field-title").textContent = option;
  $("#players").setAttribute("aria-label", option);
  $("#players").replaceChildren(...callers.map(line => {
    const caption = line.solveOpen ? "初手から計算" : "オープン固定";
    const choices = callers.filter(l => l.caller === line.caller).length;
    const b = button(pair ? caption : line.caller + (choices > 1 ? " · " + caption : ""), () => pick(line));
    b.disabled = !lib.has(tree.stack, groupKey(line));
    return selected(b, groupKey(line) === tree.key);
  }));
  const jumps = tree.solveOpen ? [
    ["", tree.opener + " 初手", tree.opener + " 初手"],
    ["-o", tree.caller + " 初手", tree.caller + " 初手"],
    ["-o-f", "SBフォールド後のBB", "Fold後 BB"],
    ["-o-c", "SBコール後のBB", "Call後 BB"],
    ["-o-c-r", "vs スクイーズ", "vs SQ"],
  ] : [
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
    const path = node.id.slice(tree.key.length);
    const match = jumps.filter(([key]) => path === key || path.startsWith(key + "-"))
      .sort(([a], [b]) => b.length - a.length)[0];
    return selected(b, match?.[0] === suffix && (path === suffix || suffix !== ""));
  }));
  branchControls();
}
function branchControls() {
  const parent = previous(tree, node.id).at(-1)?.node;
  const next = $("#branches");
  next.replaceChildren();
  if (parent) next.append(button("‹ 戻る", () => go(tree.stack, parent.id), "previous"));
  const options = node.actions.filter(a => a.next);
  next.classList.toggle("many", options.length >= 4);
  if (options.length) next.append(el("span", "", "次の局面"));
  for (const a of options) {
    const key = { Open: "Open", Fold: "Fold", Call: "Call", Squeeze: "SQ", Jam: "All-in",
      ThreeBet: "3bet", FourBet: "4bet", Limp: "リンプ", Iso: "アイソ" };
    const child = tree.nodes.find(n => n.id === a.next);
    const b = button(key[a.move] + "後", () => go(tree.stack, a.next));
    b.title = seatText(node.actor) + " " + label(a) + " → " + title(child);
    b.setAttribute("aria-label", b.title);
    next.append(b);
  }
}

function comparisonSource() {
  const source = lib.data.comparison.source;
  const p = el("p", "secondary");
  const a = el("a", "", source.name);
  a.href = source.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  p.append(source.estimated ? "行動頻度は公開図の色幅から推定。出典 " : "出典 ", a);
  return p;
}
const mainSide = ["extra", "extra", "missing"];
const comboText = n => n > 0 && n < .05 ? "<0.1" : n.toFixed(1);
function studyList() {
  const rows = studyStack === 100 && lib.data.comparison?.report;
  const deltas = listDeltas && rows;
  const grid = el("div", "study-list");
  const heading = el("div", "study-row study-label");
  if (deltas) {
    heading.append(el("span", "", "コンボ数"), el("span", "", "降りすぎ"));
    for (const [action, suffix] of [["コール","しすぎ"], ["レイズ","不足"]]) {
      const t = el("span", "", action);
      t.append(el("small", "", suffix));
      heading.append(t);
    }
    grid.append(heading);
  } else if (rows) {
    const legend = el("span", "", "上段 計算値");
    legend.append(el("small", "", "下段 公開図"));
    heading.append(legend);
    for (const t of ["コール", "レイズ", "参加一致"]) heading.append(el("span", "", t));
    grid.append(heading);
  }
  let last = null;
  for (const spot of comparisonSpots) {
    const [opener, actor] = spot.split("-");
    const id = directId(lib, opener, actor);
    if (!id) continue;
    const row = rows && rows.find(r => r.id === id);
    const b = button(null, () => go(studyStack, id, { study: true, toTop: !deltas, toMatch: !!deltas }), "study-row");
    if (last !== opener) b.classList.add("first");
    last = opener;
    const caption = el("strong", "", actor ? opener + " → " + actor : opener + " 初手");
    if (opener === "SB" && actor) caption.append(el("small", "", "オープン後"));
    b.append(caption);
    if (row && deltas) {
      for (const [k, side] of mainSide.entries()) {
        const skip = k === 1 && !actor && opener !== "SB";
        b.append(el("span", "", skip ? "—" : comboText(row.byAction[k][side].combos)));
      }
    } else if (row) {
      for (const i of [1,2]) {
        const v = el("span", "");
        if (!actor && opener !== "SB" && i === 1) v.append("—");
        else v.append(pct(row.model[i]), el("small", "", pct(row.observed[i])));
        b.append(v);
      }
      b.append(el("strong", "score", pct(row.scores[1])));
    }
    grid.append(selected(b, id === node.id));
  }
  const body = [];
  if (rows) {
    const tabs = el("div", "segments study-tabs");
    for (const [t, mode] of [["アクション別の差", true], ["頻度と一致度", false]]) {
      tabs.append(selected(button(t, () => {
        listDeltas = mode;
        studyList();
        $(".study-tabs [aria-pressed=true]").focus({ preventScroll: true });
      }), listDeltas === mode));
    }
    body.push(tabs);
  }
  if (deltas) body.push(el("p", "secondary", "全1,326コンボを均等に集計。各ハンドで公開図より多く降りる分、多くコールする分、レイズが少ない分を合計し、逆方向の差は引きません。"));
  else body.push(el("p", "secondary", "オープン後、応答する席まで全員フォールド。BBまで全員が降りるとBBがポットを獲得します。"));
  if (rows) body.push(el("p", "secondary", "SBのリンプはコール、オープンとオールインはレイズに含めます。"));
  body.push(grid);
  if (rows) body.push(el("p", "secondary", deltas ?
    "応答はオープン後、手番まで全員が降りた場合です。" :
    "全1,326コンボを均等に集計。参加一致はフォールドを除き、同じ手で同じ行動を取る量を両表の平均参加量で割った値です。"), comparisonSource());
  showModal(bb(studyStack) + " · 初手と応答", ...body);
  $("#dialogBody").scrollTop = 0;
}
function matchLine(...items) {
  const p = el("div", "match-line");
  for (const t of items) p.append(el("span", "", t));
  return p;
}
function squeezeTable(parent, caption, values) {
  const { sizes } = node.squeezeStudy;
  const root = node.level === 1;
  const head = matchLine(caption, "フォールド", "コール", "レイズ");
  head.classList.add("match-head");
  parent.replaceChildren(head);
  for (const [i, row] of values.entries()) {
    const name = sizes[i] == null ? ["5倍", "現行 ＋1人分"][i] : (i ? "現行 " : "") + bb(sizes[i]);
    parent.append(matchLine(name, ...row.map((p, j) => root && j === 1 ? "—" : pct(p))));
  }
}
function squeezeHand() {
  const t = $("#squeezeHand");
  if (t && node.squeezeStudy)
    squeezeTable(t, lib.data.hands[hand], [node.squeezeStudy.controlMix[hand], firstMix(node, hand)]);
}
function drawSqueeze(box, collapse) {
  const { frequencies, tv, sizes } = node.squeezeStudy;
  const details = el("details", "squeeze");
  details.open = !collapse;
  const totals = el("div", "");
  const selected = el("div", "");
  selected.id = "squeezeHand";
  squeezeTable(totals, "1,326コンボ", frequencies);
  const price = sizes[0] == null ? "この局面のベット額は同じです。" :
    "この局面では" + bb(sizes[0]) + "から" + bb(sizes[1]) + "に変わります。";
  details.append(el("summary", "", "スクイーズ額の影響"),
    el("p", "secondary", "コール後のスクイーズ額をオープンの5倍から、直接の3ベット額＋コール1人分に変えて再計算。" + price),
    totals, selected, el("p", "secondary", "2つの金額設定で行動の配分が重ならない割合は、全1,326コンボの平均で" +
      pct(tv) + "です。レイズにはオールインを含みます。"));
  box.append(details);
  squeezeHand();
}
function drawMatch() {
  const box = $("#match");
  const row = study && tree.stack === 100 && lib.data.comparison?.report.find(r => r.id === node.id);
  const prices = study && node.squeezeStudy;
  box.hidden = !row && !prices;
  box.replaceChildren();
  if (row) drawReference(box, row);
  if (prices) drawSqueeze(box, !!row);
}
function actionNames(row) {
  if (row.spot.includes("-")) return ["フォールド", "コール", "3ベット"];
  return ["フォールド", row.spot === "SB" ? "リンプ" : null, "オープン"];
}
function spotName(row) {
  return row.spot.includes("-") ? row.spot.replace("-", " → ") : row.spot + " 初手";
}
function actionButtons(row) {
  const wrap = el("div", "action-deltas");
  wrap.append(el("p", "", "公開図との差（コンボ）"));
  const buttons = el("div", "delta-buttons");
  for (const [k, action] of actionNames(row).entries()) {
    if (!action) continue;
    const side = mainSide[k];
    const prompt = ["降りすぎ", action + "しすぎ", action + "不足"][k];
    const b = button(prompt, () => actionExamples(row, k, side));
    b.setAttribute("aria-haspopup", "dialog");
    b.append(el("strong", "", comboText(row.byAction[k][side].combos)));
    buttons.append(b);
  }
  wrap.append(buttons, el("p", "secondary", "逆方向の差は引かずに集計。各項目で該当ハンドと逆方向の差を確認できます。"));
  return wrap;
}
function actionExamples(row, k, side) {
  const names = actionNames(row);
  const panel = el("div", "delta-examples");
  const tabs = el("div", "segments");
  for (const [key, name] of [["extra", "計算が多い"], ["missing", "計算が少ない"]]) {
    const b = button(name, () => {
      actionExamples(row, k, key);
      $(".delta-examples [aria-pressed=true]").focus({ preventScroll: true });
    });
    b.append(el("strong", "", comboText(row.byAction[k][key].combos) + " コンボ"));
    tabs.append(selected(b, key === side));
  }
  panel.append(el("p", "", describe(tree, node) + " · " + bb(tree.stack)));
  if (k === 2) panel.append(el("p", "secondary", names[k] + "の頻度と差にはオールインを含みます。"));
  panel.append(tabs);
  const { examples } = row.byAction[k][side];
  const who = side === "extra" ? "公開図" : "計算";
  if (examples.length) {
    const head = el("div", "delta-row secondary");
    for (const t of ["ハンド", "計算頻度", "差（コンボ）", who + "で多い"]) head.append(el("span", "", t));
    panel.append(head);
    for (const { hand: h, delta, other } of examples) {
      const index = lib.data.hands.indexOf(h);
      const b = button(null, () => {
        dialog.close();
        chooseHand(index, true);
        $("#handBox").scrollIntoView({ block: "center" });
      }, "delta-row");
      b.append(el("strong", "", h), el("span", "", pct(firstMix(node, index)[k])),
        el("span", "", delta.toFixed(1)), el("span", "", names[other]));
      panel.append(b);
    }
    panel.append(el("p", "secondary", "差が0.1コンボ以上の上位" + examples.length +
      "ハンドです。右端は、代わりに" + who + "で最も増える行動です。ハンドを選ぶと計算した頻度とEVを表示します。"));
  } else panel.append(el("p", "secondary", "差が0.1コンボ以上のハンドはありません。"));
  panel.append(el("p", "secondary", "合計には0.1コンボ未満の差も含みます。"), comparisonSource());
  showModal(spotName(row) + " · " + names[k] + "の差", panel);
}
function drawReference(box, row) {
  const head = el("div", "chart-head");
  head.append(el("h2", "", spotName(row) + " · 公開図との比較"), button("局面一覧", studyList, "text-button"));
  const pair = el("div", "score-pair");
  for (const [i, t] of ["全体", "参加一致"].entries()) {
    const p = el("div", "");
    p.append(t, el("strong", "", pct(row.scores[i])));
    pair.append(p);
  }
  box.append(head, actionButtons(row), pair);
  const root = node.level === 1;
  const heading = matchLine("1,326コンボ", "フォールド", root && tree.opener === "SB" ? "リンプ" : "コール", "レイズ");
  heading.classList.add("match-head");
  box.append(heading);
  for (const [k, label] of [["model", "計算値"], ["observed", "公開図"]])
    box.append(matchLine(label, ...row[k].map((v,i) => i === 1 && root && tree.opener !== "SB" ? "—" : pct(v))));
  const help = button("集計方法と分類別の一致度", () => {
    const d = el("div", "explanation");
    d.append(el("h3", "", "全体と参加一致"),
      el("p", "", "全体は各ハンドでフォールド・コール・レイズの配分が重なる割合を、コンボ数で平均します。参加一致はコールとレイズで重なる量を、両方の表の平均参加量で割ります。オールインはレイズに含めます。"),
      el("h3", "", "分類ごとの全体一致"),
      el("p", "", ["ペア", "スーテッド", "オフスート"].map((t,i) => t + " " + pct(row.byClass[i])).join("、")),
      el("h3", "", "参加したアクションごとの一致"),
      el("p", "", [root ? "リンプ" : "コール", "レイズ"].map((t,i) =>
        t + " " + (row.scores[i+2] == null ? "対象外" : pct(row.scores[i+2]))).join("、")),
      el("h3", "", "比較条件"),
      el("p", "", "NL50・6人卓・100bb。手札の詳細欄の「到達時」は局面への到達率で加重します。公開図との比較には全1,326コンボを使います。フロップ以降の手札分類やベット額、参加人数の制限による差があります。"),
      el("p", "", "BBの内訳が参照する公式記事と公開図では、BTN対BBの頻度に最大約0.5ポイントの差があります。"), comparisonSource());
    showModal("一致度の見方", d);
  }, "text-button");
  box.append(el("p", "secondary", "全1,326コンボを均等に集計。レイズにはオールインを含みます。"), help, comparisonSource());
}

function studyControls() {
  const opening = tree.opener;
  $("#responders").hidden = true;
  const direct = responders(opening).find(s => directId(lib, opening, s) === node.id);
  $("#seats").replaceChildren(...seats.slice(0,5).map(s => {
    const id = directId(lib, s, direct) || directId(lib, s);
    const b = button(s, () => go(studyStack, id, { study: true, keepFilter: true }));
    b.disabled = !id;
    return selected(b, s === opening);
  }));
  const choices = [[directId(lib, opening), opening + " 初手"], ...responders(opening).map(s =>
    [directId(lib, opening, s), opening === "SB" ? "BB vs Open" : s])];
  if (opening === "SB" && tree.nodes.some(n => n.id === "SB-BB-l")) choices.push(["SB-BB-l", "BB vs リンプ"]);
  $("#steps").replaceChildren(...choices.map(([id, name]) => {
    const b = button(name, () => go(studyStack, id, { study: true }));
    if (seats.includes(name)) b.title = seatText(opening) + " オープン → " + name + " の判断";
    b.disabled = !tree.nodes.some(n => n.id === id);
    return selected(b, node.id === id);
  }));
  branchControls();
}

function controls() {
  const opening = tree.opener;
  const list = study;
  $("#guide").hidden = !lib.data.sizeGuide;
  $("#boards").hidden = !lib.data.boardCount;
  $("#stack span").textContent = list ? "局面一覧" : bb(tree.stack);
  $("#stack").querySelector("use").setAttribute("href", list ? "#i-bars" : "#i-stack");
  const available = lib.data.entries.filter(e => e.caller && e.stack === tree.stack &&
    !(e.stack === studyStack && e.solveOpen && e.opener === "BTN"));
  $("#families").hidden = false;
  $("#field").hidden = !studyStack;
  selected($("#field"), study).onclick = () => {
    if (study) return studyList();
    const actor = node.level === 2 && !tree.caller && node.id === opening + "-" + node.actor ? node.actor : null;
    const id = directId(lib, opening, actor) || directId(lib, opening) || directId(lib, "BTN") ||
      groupKey(lib.data.entries.find(e => e.field));
    go(studyStack, id, { study: true, keepFilter: !!actor });
  };
  $("#multi").hidden = !lib.data.entries.some(e => e.caller && !(e.solveOpen && e.opener === "BTN" && e.stack === studyStack));
  $("#basic").disabled = !lib.has(tree.stack, opening);
  selected($("#basic"), !study && !tree.caller).onclick = () => {
    if (!tree.caller && !study) return;
    const suffix = node.id.slice(tree.key.length);
    const direct = tree.solveOpen && suffix.startsWith("-o-f");
    const actor = responders(opening).find(s => directId(lib, opening, s) === node.id);
    const id = study && opening === "SB" ? node.id : direct ? opening + "-BB" + suffix.slice(4) :
      study && actor ? opening + "-" + actor : opening;
    go(tree.stack, id, { study: false, keepFilter: direct || !!actor });
  };
  const multi = selected($("#multi"), !!tree.caller && !study);
  multi.disabled = !available.length;
  multi.onclick = () => {
    if (tree.caller && !study) return;
    const line = available.find(e => e.opener === opening && e.solveOpen) ||
      available.find(e => e.opener === opening) || available[0];
    const direct = line.solveOpen && node.id.startsWith(opening + "-BB") && line.opener === opening;
    const target = direct ? "-o-f" + node.id.slice(opening.length + 3) : line.solveOpen ? "-o-c" : "-c";
    go(tree.stack, groupKey(line) + target, { keepFilter: direct });
  };
  const sb = tree.nodes[0].actions.some(a => a.move === "Limp");
  $("#responders").classList.toggle("subline", sb);
  $("#branches").hidden = !tree.caller && !study;
  if (study) studyControls();
  else if (tree.caller) threeControls();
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
  $("#defense").hidden = !node.foldAfterRaise;
  const story = $("#history");
  story.replaceChildren();
  if (node.defender) {
    const trail = el("div", "trail");
    for (const text of actionLine(tree, node)) trail.append(el("span", "", text));
    story.append(trail);
  }
  if ((tree.caller || study) && node.level > 1) story.append(el("span", "arrival", "到達率 " + reaches(node)));
  story.append(el("span", "small-pot", "ポット " + bb(node.pot)));
  const empty = !node.own.some(x => x >= minOwn);
  const message = $("#message");
  message.hidden = !rare(node) && !empty;
  message.textContent = empty ? seatText(node.actor) + "の全ハンドで残存率が" + pct(minOwn) + "未満のため、全体の頻度のみ表示します" :
    "到達率" + cutoff(node) + "のため、頻度とEVは参考値です";
}

$("#guide").onclick = () => {
  const controls = {el,button,selected,shared:lib.data.seatGuide};
  const title = "サイズ早見表 · 100bb";
  const panel = guidePanel(lib.data.sizeGuide,tree.opener,node.actor,controls,(row,trigger,startThree) => {
    const offset = dialog.scrollTop;
    const details = sizePanel(row.opener,row.defender,lib.data.hands[hand],hand,controls,startThree);
    showModal(row.opener + " · 100bb",details);
    const back = $("#guideBack");
    back.hidden = false;
    back.focus({preventScroll:true});
    back.onclick = () => {
      showModal(title,panel);
      dialog.scrollTop = offset;
      trigger.focus({preventScroll:true});
    };
  });
  showModal(title,panel);
};
$("#boards").onclick = () => { location.href = "./boards.html"; };
$("#river").onclick = async () => {
  const list = el("div", "option-list river-list");
  const manual = button("レンジと金額を自分で入力", () => location.href = "./river.html#manual", "text-button");
  const note = el("p", "secondary", "2人でフロップへ進む経路を選びます。レンジと金額はリバーの画面で変更できます。" +
    (tree.caller || tree.field ? "3人でフロップに進む場合は対象外です。" : ""));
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
  if (study) return studyList();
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
    if (!tree.solveOpen) statuses.set(tree.opener, bb(tree.nodes[0].facing));
  }
  for (const { node: n, action: a } of path)
    statuses.set(n.actor, a.move === "Fold" ? "フォールド" : bb(a.to));
  if (tree.field) {
    const entered = new Set(path.filter(e => e.action.move !== "Fold").map(e => e.node.actor));
    if (entered.size === 3) for (const s of seats)
      if (!entered.has(s)) statuses.set(s, "フォールド");
  } else if (!tree.caller && node.level > 2) {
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
  $("#depthBox").hidden = study;
  if (!study) loadChart();
  drawMatch();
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
  squeezeHand();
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
  totals.prepend(el("span", "overall", "到達時"));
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
  const studies = tree.stack === 100 && lib.data.studies?.[tree.opener];
  const sizes = $("#sizes");
  const direct = study ? directId(lib, tree.opener, node.actor === tree.opener ? null : node.actor) :
    tree.opener + (node.actor === tree.opener ? "" : "-" + node.actor);
  sizes.hidden = !studies || node.id !== direct;
  if (!sizes.hidden) {
    sizes.querySelector("span").textContent = studies.length > 1 ? "オープン・3ベット・4ベット額を比較" :
      studies[0] === "opens" ? "オープン額を比較" : "3ベット・4ベット額を比較";
    sizes.onclick = () => {
      const panel = sizePanel(tree.opener, node.actor, name, hand, { el, button, selected });
      showModal(tree.opener + "のサイズ比較 · 100bb", panel);
    };
  }
  $("#hand").textContent = name;
  $("#oneDepth").textContent = name;
  $("#combos").textContent = comboCount(name) + "コンボ";
  const acted = (tree.caller && !tree.solveOpen && node.actor === tree.opener) ||
    previous(tree, node.id).some(e => e.node.actor === node.actor);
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
  for (const s of ["アクション", "到達時", name, "EV (bb)"]) header.append(el("th", "", s));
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
  else {
    const base = el("div", "baseline", node.paid === node.facing ?
      "投入済みの1bbを除く、ここからのEV" : "フォールドを0bbとしたEV");
    if (study && node.actions.every(a => a.best))
      base.append(button("後続の判断とEV", showContinuation, "text-button"));
    detail.append(base);
  }
}

function showContinuation() {
  const panel = el("div", "defense-panel future-ev");
  panel.append(el("p", "secondary", describe(tree, node) + " · " + bb(tree.stack)));
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const t of ["EV (bb)", "平均戦略", "最適化後", "改善幅"]) head.append(el("th", "", t));
  const body = table.createTBody();
  for (const a of sortActions(node)) {
    const tr = body.insertRow();
    const current = a.ev[hand], best = a.best[hand];
    tr.insertCell().textContent = label(a);
    tr.insertCell().textContent = ev(current);
    tr.insertCell().textContent = ev(best);
    const delta = tr.insertCell();
    delta.textContent = ev(best - current);
    if (best - current >= .0005) delta.classList.add("profit");
  }
  panel.append(table,
    el("p", "secondary", "手札欄のEVと、各行の行動後に自分がプリフロップで最善の判断を続けた場合のEVを比べます。"),
    el("p", "secondary", "相手の戦略とフロップ以降の評価は固定です。まれな分岐では反復不足や丸めの影響が大きくなります。"));
  const row = tree.stack === 100 && lib.data.comparison?.report.find(r => r.id === node.id);
  if (row?.differences) {
    const title = el("h3", "", "公開図と異なる部分 · 全ハンド");
    title.append(el("strong", "", pct(1 - row.scores[0])));
    const gaps = el("div", "gap-list");
    for (const [i, name] of ["0.02bb以下", "0.02bb超〜0.10bb", "0.10bb超"].entries()) {
      const cell = el("div", "", name);
      cell.append(el("strong", "", pct(row.differences[i])));
      gaps.append(cell);
    }
    panel.append(title, el("p", "secondary", "EVはすべてNP Solverで計算しています。公開図での頻度が高い分を最適化後の最高EVとの差で分類しました。全1,326コンボが分母で、レイズはオールインを含みます。"), gaps);
    if (row.differences[3] > .00001) panel.append(el("p", "secondary", "選択肢にない行動 " + pct(row.differences[3])));
    panel.append(comparisonSource());
  }
  showModal(lib.data.hands[hand] + " · 後続の判断とEV", panel);
}

function replyDetails(current, raise) {
  const details = el("details", "reply-detail");
  details.append(el("summary", "", "応答別のEV寄与とBBのコール比較"));
  const comparison = compareToCall(node, current);
  const name = current.hand;
  const table = el("table");
  table.createCaption().textContent = "BBが" + name + "で" + bb(raise.to) + "に3ベット";
  const head = table.createTHead().insertRow();
  for (const text of [tree.opener + "の応答", "確率", "EV寄与 (bb)"]) head.append(el("th", "", text));
  const body = table.createTBody();
  for (const r of node.replies) {
    const tr = body.insertRow();
    tr.insertCell().textContent = r.move === "FourBet" ? label(r) : moves[r.move].name;
    tr.insertCell().textContent = pct(r.probability[hand]);
    const value = r.contribution[hand];
    const cell = tr.insertCell();
    cell.textContent = ev(value);
    cell.className = value > 0 ? "profit" : value < 0 ? "loss" : "";
  }
  const total = table.createTFoot().insertRow();
  total.insertCell().textContent = "3ベットEV";
  total.insertCell();
  total.insertCell().textContent = ev(current.ev);
  details.append(table, el("p", "secondary", "EV寄与は応答時の平均損益に確率を掛けた値です。コール分は合計から逆算し、差は丸め前に求めます。"));
  const line = el("div", "reply-gap");
  const delta = comparison.delta;
  line.append("BBのコールEV " + ev(comparison.call) + " bb",
    el("strong", "", Math.abs(delta) < .0005 ? "EV差 0.001 bb未満" :
      (delta > 0 ? "3ベット" : "コール") + "が" + Math.abs(delta).toFixed(3) + " bb高い"));
  details.append(line);
  if (comparison.equalFold != null) {
    const p = el("p", "secondary", "相手が続行したときの平均損益を固定すると、");
    p.append(el("strong", "", tree.opener + "のフォールド率 " + pct(comparison.equalFold)), " で3ベットとコールが同じEVになります。");
    details.append(p);
  }
  return details;
}

$("#defense").onclick = () => {
  const stats = defense(lib.data.hands, node);
  if (!stats) return;
  const ref = benchmark(lib.data, tree, node);
  const panel = el("div", "defense-panel");
  const caption = actionLine(tree, node).join(" / ") + " · " + (study ? studyTitle() : tree.solveOpen ? "初手から3人" : "基本");
  panel.append(el("p", "secondary", caption));
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const title of ["BB", "到達時", "全1,326", ...(ref ? ["公開例"] : ["コンボ"])])
    head.append(el("th", "", title));
  const body = table.createTBody();
  for (const a of stats.actions) {
    const tr = body.insertRow();
    const dot = el("i", "marker");
    dot.style.background = color(a);
    tr.insertCell().append(dot, moves[a.move].name);
    tr.insertCell().textContent = pct(a.frequency);
    tr.insertCell().textContent = pct(a.share);
    tr.insertCell().textContent = !ref ? a.combos.toFixed(1) :
      ref.shares[a.move] == null ? "—" : pct(ref.shares[a.move]);
  }
  panel.append(table, el("p", "secondary", "到達時は相手の行動とカードの重複を考慮した頻度です。全1,326は全コンボを等しく集計します。"));
  if (ref) {
    const source = el("a", "", ref.name + "の公開例");
    source.href = ref.url;
    source.target = "_blank";
    source.rel = "noopener noreferrer";
    const note = el("p", "secondary");
    note.append(source, "はNL50、" + bb(ref.stack) + "、3ベット" + bb(ref.threeBet) +
      "、4ベット" + bb(ref.fourBet) + "。表示コンボの合計は約1,326です。");
    if (!ref.sizesMatch) note.append("この表とはサイズが異なります。");
    panel.append(note);
  }
  const current = stats.rows[hand], name = current.hand;
  const heading = el("h3");
  heading.append(name + "で" + bb(stats.raise.to) + "に3ベット", el("strong", "", pct(current.rate)));
  panel.append(heading);
  if (current.p != null) {
    const split = el("table", "split");
    const header = split.createTHead().insertRow();
    for (const title of [tree.opener + "の応答", "確率", "応答時の平均損益"]) header.append(el("th", "", title));
    const body = split.createTBody();
    const row = (text, rate, value) => {
      const tr = body.insertRow();
      tr.insertCell().textContent = seatText(text);
      tr.insertCell().textContent = rate == null ? "" : pct(rate);
      const cell = tr.insertCell();
      cell.textContent = value == null ? "—" : ev(value) + " bb";
      cell.className = value > 0 ? "profit" : value < 0 ? "loss" : "";
    };
    row(tree.opener + "が降りる", current.p, node.pot);
    row(tree.opener + "が続行", 1 - current.p, current.continued);
    row("3ベットのEV", null, current.ev);
    panel.append(split, el("p", "secondary", "BBが降りた場合を0bbとした収支。続行にはコールと再レイズを含みます。"));
    panel.append(replyDetails(current, stats.raise));
  }
  const tabs = el("div", "segments small defense-tabs");
  const headingList = el("h3", "", "3ベットする手札");
  const expl = el("p", "secondary");
  const list = el("div", "defense-rows");
  function fill(index) {
    const all = stats.rows.filter(r => r.rate >= .01);
    const call = stats.actions.find(a => a.move === "Call");
    const rows = all.filter(r => index === 0 || (index === 1 ? r.continued != null && r.continued < 0 : call.ev[r.i] <= 0));
    rows.sort((a, b) => b.rate - a.rate || a.i - b.i);
    const combos = rows.reduce((sum, r) => sum + r.combos, 0);
    expl.textContent = "3ベット率1%以上の" + rows.length + "種類、" + combos.toFixed(1) +
      "コンボ。EVはBB側、単位はbbです。";
    tabs.replaceChildren(...["すべて", "相手続行で赤字", "コールEV≦0"].map((s, i) =>
      selected(button(s, () => fill(i)), i === index)));
    const header = el("div", "defense-row defense-head");
    for (const s of ["手札", "BBの\n3ベット率", "BBの\nコールEV", "3ベット後\n相手続行時EV"]) header.append(el("span", "", s));
    list.replaceChildren(header);
    for (const r of rows) {
      const b = selected(button(null, () => {
        dialog.close();
        chooseHand(r.i, true);
        $("#grid").scrollIntoView({ block: "nearest" });
      }, "defense-row"), r.i === hand);
      b.append(el("strong", "", r.hand), el("span", "", pct(r.rate)), el("span", "", ev(call.ev[r.i])),
        el("span", "", r.continued == null ? "—" : ev(r.continued)));
      list.append(b);
    }
  }
  fill(0);
  panel.append(headingList, tabs, expl, list);
  showModal("BBの内訳 · " + bb(tree.stack), panel);
};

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
    const id = row.url.split("/")[1];
    const category = id?.includes(".field") || row.url.endsWith("/study") || (studyStack && id?.startsWith("BTN.SB.BB.joint") && row.url.startsWith("#" + studyStack + "/")) ?
      bb(Number(row.url.slice(1).split("/")[0])) + "詳細" : id?.includes(".joint") ? "初手から3人" : id?.includes(".") ? "オープン固定" : "基本";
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
  const m = profileFor(lib.data, tree.stack), p = tree.history.at(-1), a = m.accuracy, s = m.sizing;
  const details = el("div", "explanation");
  function section(name, text) {
    details.append(el("h3", "", name), el("p", "", text));
  }
  const evNote = "選択後も自分と相手は計算時の平均戦略を使います。ほぼ選ばないアクションのEVは、その後の打ち方により大きく変わります。";
  section(m.name + " · 6-max · " + bb(tree.stack), "ブラインドは0.5 / 1bb、アンティなし。フロップを見た場合のレーキは" +
    +(m.rake * 100).toFixed(2) + "%、上限は" + bb(m.cap) + "です。");
  const lines = s.direct?.stack === tree.stack ? s.direct.lines.filter(l => l.opener === tree.opener) : [];
  section("ベットサイズ", "オープンは" + s.opens.map((size, i) => seats[i] + " " + bb(size)).join("、") + "。" +
    (lines.length ? tree.opener + "への直接の3ベットは" + lines.map(l => l.defender + " " + bb(l.threeBet) +
      (l.fourBet ? "（4ベット " + bb(l.fourBet) + "）" : "")).join("、") + "です。その他の" : "") +
    "3ベットはIPで" + s.threeIp + "倍、SBで" + s.threeSb + "倍、OOPのBBで" + s.threeBb +
    "倍。4ベットは個別指定がなければIPで" + s.fourIp + "倍、OOPで" + s.fourOop + "倍です。レイズ額には投入済みのチップを含みます。");
  const headsUp = "2人でフロップに進む場合、手札をフロップで" + m.chance.flops + "組、" +
    (m.chance.turns ? "ターンで各" + m.chance.turns + "組、" : "") +
    "リバーで8段階に分けます。" + (m.chance.publicFlops ?
      "両者が見るフロップは" + (m.chance.flopSignal === "Distribution" ? "手札の強さの分布" : "最高ランク") +
        "で" + m.chance.publicFlops + "組に分けます。" : "") +
    (m.chance.strengthDraws > 1 ? "強さの分類では、相手の手を" + m.chance.strengthDraws + "回引いて最強の手を残す分布を使います。" : "") +
    (m.chance.rangeGrouping === "All" || m.chance.rangeGrouping === "River" ?
      "プリフロップ終了時のレンジで" + (m.chance.rangeGrouping === "All" ? "全ストリート" : "リバー") + "の分類を更新します。" : "") +
    (m.chance.rangeGrouping === "Opponent" ?
      "プリフロップ終了時のレンジで全ストリートを分類し、リバーでは相手の強さ別の勝敗分布を使います。" : "") +
    (m.chance.rangeGrouping === "Outcomes" ?
      "プリフロップ終了時のレンジを使い、フロップから相手の最終的な手の強さ別の勝敗分布も分類に反映します。" : "") +
    (m.chance.riverSignal === "Flush" ? "リバーで同じスートが3枚以上あるかを区別します。" :
      m.chance.riverSignal === "FourStraight" ? "リバーでストレートに使えるランクが4つ以上あるかを区別します。" : "") +
    "ベット額はフロップでポットの50%、" +
    (m.chance.turns ? "ターンで75%、" : "") + "リバーで80%です。レイズは各ストリート1回までです。" +
    (m.chance.turns ? "" : "ターン単独の判断は省略します。");
  if (tree.caller || tree.field) {
    const cfg = m.threeWay, t = cfg.accuracy;
    const trio = tree.opener + "・" + tree.caller + "・BB";
    const scope = tree.solveOpen ? trio + "の3人を" + tree.opener + "の初手から同時に計算します。" +
      tree.caller + "が降りた後もBBに手番が回ります。" :
      "基本モデルの" + tree.opener + "のオープンレンジを固定し、" + trio + "の3人で計算します。";
    const squeeze = (tree.field || tree.solveOpen) && cfg.squeezePlusCallStack === tree.stack ?
      "スクイーズは直接の3ベット額にオープン額1人分を足します。" : "スクイーズはオープンの" + cfg.squeeze + "倍です。";
    if (tree.field) section("後続席の判断", tree.opener + "の初手から後ろの席を順に計算します。2人が応じると残りの未参加席はフォールド固定です。先行フォールドは、参加済みの1人または2人の手札を条件に独立と近似します。" + squeeze);
    else section("コールドコールとスクイーズ", scope + "他の席はフォールド固定です。" + squeeze);
    section("配札と勝率", "3人の6枚は重複しないように配り、途中で降りた人の手札も考慮します。配れる手札の組み合わせごとに" +
      cfg.samples.toLocaleString("ja") + "回ボードを抽選し、同着時はポットを等分します。");
    section("コール後の近似", headsUp + "3人でフロップを見た場合、ベット額はフロップでポットの50%、リバーで80%です。応答はコールとフォールドです。");
    section("頻度とEV", "到達時はこの局面に来たレンジでの頻度、残存率はその手札で自分がここまでの行動を取る確率です。残存率" + pct(minOwn) + "未満をレンジ外とします。コールの金額は追加分です。EVはここで降りたときとの差です。" + evNote);
    section("到達率と精度", tree.opener + "の初手からこの局面に進む確率は" + reaches(node) +
      "です。到達率" + cutoff(node) + "の頻度・EVは参考値です。コール後の価値を固定すると、各席が単独で戦略を変えて得られる改善幅の合計は、" +
      (tree.solveOpen || tree.field ? "1配札あたり" : "オープン1回あたり") +
      p.gain.toFixed(5) + "bbです。抽選誤差や省略した分岐の影響は含みません。");
    section("反復", p.round + "回の更新で、プリフロップは各" + t.warmup + "回、最後は" +
      t.preflop.toLocaleString("ja") + "回反復しました。最後の更新で" + (tree.solveOpen || tree.field ? tree.opener : tree.caller) +
      "の初手の配分は平均" + (100 * p.rangeDelta).toFixed(2) + "ポイント変化しました。");
    showModal("計算条件", details);
    return;
  }
  if (s.sbIsolation) section("SBのリンプ", "SBは追加0.5bbでリンプできます。BBはチェック、合計" +
    bb(s.sbIsolation) + "のアイソレイズ、オールインを選べます。チェックできる局面のEVは、投入済みのブラインドを除いた今後の収支です。");
  section("基本モデルの範囲", "オープンにコールできるのはBBだけです。1人が参加した後の判断は、オープンした人とその相手に限ります。手札の重複はオープンした人と各相手の間だけで考慮します。" +
    (m.threeWay ? "3人の分岐は「コールドコール・スクイーズ」で別に計算しています。" : ""));
  section("コール後の近似", "オールインの勝率は全ボードから集計します。" + headsUp);
  section("頻度とEVの読み方", "「到達時」はこの局面に来たレンジでの頻度です。残存率は、その手札で自分がここまでのアクションを選ぶ確率です。" + pct(minOwn) + "未満のハンドは暗く表示します。コール額は追加で支払う額です。アクション名を押すと、その頻度だけを表示できます。フォールドできる局面では、ここで降りたときとの差をEVで示します。" + evNote);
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
  const configured = lib.data.threeWay?.field?.stack;
  studyStack = lib.data.entries.find(e => e.field ||
    e.stack === configured && groupKey(e) === "BTN.SB.BB.joint")?.stack;
  if (studyStack) $("#field").textContent = studyTitle();
  $("#game").replaceChildren(lib.data.name, el("span", "", " · 6-max"));
  restore();
} catch (e) { console.error(e); fail(); }
