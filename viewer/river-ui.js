import { Library, readJson, bb, rare, reaches, seats, seatText } from "./strategy.js";
import { cards, combos, byClass, parseRange, parseBoard, symbol, formatRange, blocks } from "./river-cards.js";
import { transfer } from "./river-source.js";
import { defaultTree, withDefaults, validate } from "./river-solver.js";
import { renderReport } from "./river-report.js";

const $ = s => document.querySelector(s);
const dialog = $("dialog");
const stash = "np-river-settings";
let board, source, ranges, initial, last, worker, hand;
let player = 0, brush = null;
const changes = [];
const positions = ["OOP", "IP"];
const fields = ["pot", "stack", "cap", "target", "iterations"];
const full = w => w >= .999999;
const frequency = w => w > 0 && w < .001 ? "<0.1%" : +(w * 100).toFixed(1) + "%";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function button(text, action, cls = "text-button") {
  const b = el("button", cls, text);
  b.onclick = action;
  return b;
}
function press(b, on) {
  b.setAttribute("aria-pressed", on);
  return b;
}
function fail(node, message = "") {
  node.textContent = message;
  node.hidden = !message;
}
function note(text) {
  const msg = el("p", "saved-note", text);
  msg.setAttribute("role", "status");
  $("#dialogBody .saved-note")?.remove();
  $("#dialogBody").prepend(msg);
  dialog.scrollTop = 0;
}
function modal(title, ...contents) {
  fail($("#dialogError"));
  $("#dialogTitle").textContent = title;
  $("#dialogBody").replaceChildren(...contents);
  dialog.className = "";
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function checked(action) {
  return async () => {
    try { await action(); }
    catch (e) { fail(dialog.open ? $("#dialogError") : $("#error"), e.message); }
  };
}
function actions(...children) {
  const row = el("div", "dialog-actions");
  row.append(...children);
  return row;
}
function inputText(value, label) {
  const field = el("input");
  field.type = "text";
  field.setAttribute("aria-label", label);
  field.value = value;
  field.spellcheck = false;
  return field;
}
function close() { dialog.close(); }
$("#close").onclick = close;
dialog.addEventListener("close", () => {
  worker?.terminate();
  worker = null;
  $("#solve").disabled = false;
});

function card(name, compact = false) {
  const s = symbol(name);
  if (compact) return el("span", "mini-card card-" + name[1], s);
  const c = el("span", "playing-card card-" + name[1], s[0]);
  c.append(el("span", "", s.slice(1)));
  return c;
}
function boardRow(row, values, choose, current = -1) {
  row.replaceChildren(...values.map((id, i) => {
    const b = button(id == null ? "+" : "", () => choose(i), "");
    if (id != null) b.append(card(cards[id]));
    b.setAttribute("aria-label", (i < 3 ? "フロップ" + (i+1) : i === 3 ? "ターン" : "リバー") +
      (id == null ? "を選択" : " " + cards[id]));
    return press(b, current === i);
  }));
}
function setBoard(next) {
  board = next;
  boardRow($("#board"), board, chooseBoard);
  renderRange();
  fail($("#error"));
}
function chooseBoard(position) {
  const pending = board.slice();
  const preview = el("div", "board");
  const deck = el("div", "deck-cards");
  let cursor = position;
  function draw() {
    boardRow(preview, pending, i => { cursor = i; draw(); }, cursor);
    deck.replaceChildren();
    for (let suit = 0; suit < 4; suit++) {
      const row = el("div", "deck-suit");
      for (let i = suit; i < 52; i += 4) {
        const b = button("", () => {
          const old = pending.indexOf(i);
          if (old >= 0) {
            cursor = old;
            pending[cursor] = null;
          } else {
            pending[cursor] = i;
            const unfilled = pending.indexOf(null);
            cursor = unfilled < 0 ? (cursor + 1) % 5 : unfilled;
          }
          draw();
        }, "");
        b.append(card(cards[i]));
        b.setAttribute("aria-label", cards[i]);
        row.append(press(b, pending.includes(i)));
      }
      deck.append(row);
    }
  }
  draw();
  modal("ボードを選択", preview, deck,
    actions(button("クリア", () => { pending.fill(null); cursor = 0; draw(); }),
      button("決定", () => { setBoard(pending); close(); }, "primary")));
  dialog.className = "deck";
}
$("#typeBoard").onclick = () => {
  const field = inputText(board.filter(i => i != null).map(i => cards[i]).join(" "), "ボード5枚");
  const done = checked(() => { setBoard(parseBoard(field.value)); close(); });
  modal("ボードを入力", field, el("p", "secondary", "例　Ks 9h 5s 2d 8c"), actions(button("反映", done, "primary")));
  field.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) done(); };
  field.select();
};

function replaceRange(next) {
  changes.push([player, ranges[player]]);
  if (changes.length > 32) changes.shift();
  ranges[player] = next;
  renderRange();
  fail($("#error"));
}
function editClass(name) {
  const list = byClass.get(name);
  const next = ranges[player].slice();
  if (brush != null) {
    for (const c of list) if (!blocks(c, board)) next[c.id] = brush;
    replaceRange(next);
    return;
  }
  const fields = new Map();
  const pairs = el("div", "pair-inputs");
  const presets = el("div", "segments small");
  for (const w of [0, 25, 50, 75, 100])
    presets.append(button(w + "%", () => {
      for (const field of fields.values()) {
        field.value = w;
        field.dataset.changed = "1";
      }
    }, ""));
  for (const c of list) {
    const name = c.name;
    const label = el("label");
    label.append(card(name.slice(0,2), true), card(name.slice(2), true));
    const box = el("span", "box");
    const f = el("input");
    f.inputMode = "decimal";
    f.setAttribute("aria-label", name + "の頻度（%）");
    f.disabled = blocks(c, board);
    if (!f.disabled) {
      f.value = +(next[c.id] * 100).toFixed(3);
      f.oninput = () => f.dataset.changed = "1";
      fields.set(c.id, f);
    } else { f.value = "除外"; label.style.opacity = .5; }
    box.append(f, el("b", "", f.disabled ? "" : "%"));
    label.append(box);
    pairs.append(label);
  }
  modal(positions[player] + " · " + name + " の頻度", presets, pairs, actions(button("反映", checked(() => {
    for (const [id, f] of fields) {
      if (!f.dataset.changed) continue;
      const value = Number(f.value);
      if (!f.value.trim() || !(value >= 0 && value <= 100)) throw Error("0～100%で指定してください");
      next[id] = value / 100;
    }
    replaceRange(next);
    close();
  }), "primary")));
}
function renderRange() {
  const tabs = ranges.map((r, i) => {
    let count = 0;
    for (const c of combos) if (!blocks(c, board)) count += r[c.id];
    const b = button(positions[i] + (source ? " · " + seatText(source.seats[i]) : ""), () => {
      player = i;
      brush = null;
      renderRange();
    }, "");
    b.append(el("small", "", +count.toFixed(1) + " コンボ"));
    return press(b, player === i);
  });
  $("#ranges").replaceChildren(...tabs);
  $("#brushes").replaceChildren(...[null, 0, .25, .5, .75, 1].map(value => {
    const b = button(value == null ? "個別" : frequency(value), () => {
      brush = value;
      renderRange();
    }, "");
    return press(b, value === brush);
  }));
  const grid = $("#editGrid");
  if (!grid.childElementCount)
    for (const name of byClass.keys()) grid.append(button(name, () => editClass(name), ""));
  let i = 0;
  for (const [name, list] of byClass) {
    const b = grid.children[i++];
    const remaining = list.filter(c => !blocks(c, board));
    const freq = remaining.reduce((sum, c) => sum + ranges[player][c.id], 0) / (remaining.length || 1);
    b.disabled = remaining.length === 0;
    b.className = b.disabled ? "blocked" : freq < .005 ? "empty" : "";
    const fill = 100 * freq + "%";
    b.style.background = !freq ? "" : full(freq) ? "var(--call)" :
      "linear-gradient(to right,var(--call) " + fill + ",var(--empty) " + fill + ")";
    b.title = name + " " + (b.disabled ? "ボードと重複" : frequency(freq));
    b.setAttribute("aria-label", b.title);
  }
  $("#undo").disabled = !changes.length;
  $("#editHint").textContent = brush == null ? "マスを押してスート別に編集。上の頻度を選ぶと、マス単位でまとめて変更できます。" :
    "マスを押すと" + frequency(brush) + "に変更します。ボードと重なる手札は除外されます。";
}
$("#undo").onclick = () => {
  const [p, r] = changes.pop();
  ranges[p] = r;
  player = p;
  renderRange();
};
$("#resetRange").onclick = () => replaceRange(initial[player].slice());
$("#textRange").onclick = () => {
  const field = el("textarea");
  field.value = formatRange(ranges[player]);
  field.setAttribute("aria-label", positions[player] + "のレンジ");
  field.spellcheck = false;
  modal(positions[player] + " のレンジ", field, el("p", "secondary",
    "例　TT+, AJs+, KQo, A5s-A2s:50%, AhKh:0.25　同じ手札は後の指定が優先されます。"),
    actions(button("クリア", () => field.value = ""), button("全手札", () => field.value = "random"),
      button("コピー", checked(async () => { await navigator.clipboard.writeText(field.value); note("レンジをコピーしました"); })),
      button("反映", checked(() => { replaceRange(parseRange(field.value)); close(); }), "primary")));
};

function accuracy() {
  $("#accuracy").textContent = $("#rake").value + "% / 上限" + $("#cap").value + "bb · 目標" + $("#target").value + "%";
}
for (const id of ["rake", "cap", "target"]) $("#" + id).oninput = accuracy;
let raiseValues;
function showRaises() {
  const key = $("#raiseUnit").value;
  $("#raises").value = raiseValues[key];
  $("#raiseSuffix").textContent = key === "raisePot" ? "%" : "倍";
  $("#raiseHint").textContent = key === "raisePot" ? "コール後のポットの指定割合を上乗せします。" :
    "相手のベット額に倍率を掛けた総額まで上げます。";
}
$("#raises").oninput = () => { raiseValues[$("#raiseUnit").value] = $("#raises").value; };
$("#raiseUnit").onchange = showRaises;
function fill(s) {
  const parsed = [parseRange(s.oop), parseRange(s.ip)];
  const selected = s.board ? parseBoard(s.board) : Array(5).fill(null);
  const from = s.source;
  if (from && (!Array.isArray(from.seats) || from.seats.length !== 2 || !Array.isArray(from.line) ||
      !Number.isFinite(from.stack) || from.line.some(t => typeof t !== "string") ||
      !from.seats.every(s => seats.includes(s))))
    throw Error("引き継ぎ元の形式が正しくありません");
  source = from || null;
  hand = byClass.has(s.hand) || combos.some(c=>c.name===s.hand) ? s.hand : null;
  ranges = parsed;
  initial = parsed.map(r => r.slice());
  changes.length = 0;
  last = null;
  player = 0;
  brush = null;
  $("#restoreResult").hidden = true;
  const chain = $("#source");
  chain.hidden = !source;
  $("#carryNote").hidden = !source;
  if (source) {
    chain.replaceChildren(el("span", "caption", "引き継ぎ元 · " + bb(source.stack)),
      ...source.line.map(t => el("span", "part", seatText(t))));
    if (typeof source.id === "string" && Number.isFinite(source.probability) && rare(source))
      chain.append(el("span", "caution", "プリフロップ到達率 " + reaches(source) + "（参考）"));
    $("#carryNote").textContent = source.boardId ?
      "リバー開始時のポットと両レンジです。頻度は各席で最大のコンボが100%になるよう換算しています。"+
      (source.river?.length?"計算後はボード表で選んだ判断を開きます。":"") :
      "引き継ぎ元はプリフロップ終了時です。フロップ・ターンの経過に合わせてレンジと金額を変更してください。" +
      (source.field ? " 途中で降りた席による手札の偏りは省略します。" :
        source.three ? " 降りた3人目の手札による偏りは省略します。" : "");
  }
  for (const key of fields) $("#" + key).value = s[key] ?? "";
  $("#rake").value = +(s.rake * 100).toFixed(6);
  $("#bets").value = s.bets.join(", ");
  raiseValues = {raisePot:(s.raisePot ?? defaultTree.raisePot).join(", "), raises:(s.raises ?? [3]).join(", ")};
  $("#raiseUnit").value = s.raisePot === undefined ? "raises" : "raisePot";
  showRaises();
  $("#jam").checked = s.jam;
  setBoard(selected);
  accuracy();
  showSetup();
}
function setting() {
  function numeric(key) {
    const value = $("#" + key).value.trim();
    return value ? Number(value) : NaN;
  }
  function sizes(key) {
    return $("#" + key).value.trim().split(/[,\s、，]+/u).filter(Boolean).map(Number);
  }
  const s = { board: board.map(i => cards[i] ?? "").join(" "), oop: formatRange(ranges[0]), ip: formatRange(ranges[1]),
    rake: numeric("rake") / 100, bets: sizes("bets"), [$("#raiseUnit").value]: sizes("raises"), jam: $("#jam").checked, source, hand };
  for (const key of fields) s[key] = numeric(key);
  parseBoard(s.board);
  validate(s);
  if (!s.oop || !s.ip) throw Error("OOPとIPの両方にレンジを指定してください");
  return s;
}
function showSetup() {
  $("#setup").hidden = false;
  $("#result").hidden = true;
  $("#restoreResult").hidden = !last;
  $("#solve").disabled = false;
  window.scrollTo(0, 0);
}
function showResult() {
  $("#setup").hidden = true;
  $("#result").hidden = false;
  renderReport(last, { card, el, button, press });
  window.scrollTo(0,0);
}
$("#goEdit").onclick = showSetup;
$("#restoreResult").onclick = showResult;

$("#solve").onclick = checked(() => {
  const input = setting();
  fail($("#error"));
  const status = el("p", "secondary", "手札の組み合わせを集計中…");
  const bar = el("progress");
  bar.max = input.iterations;
  modal("リバーを計算中", bar, status, actions(button("停止", close, "selector")));
  $("#solve").disabled = true;
  const started = performance.now();
  const task = worker = new Worker(new URL("./river-worker.js", import.meta.url), { type:"module" });
  function stopWith(message) {
    close();
    fail($("#error"), message);
  }
  task.onerror = e => stopWith(e.message || "計算処理を起動できませんでした。再読み込みしてください。");
  task.onmessage = ({data}) => {
    if (task !== worker || !dialog.open) return;
    if (data.error) return stopWith(data.error);
    if (data.status) {
      const {iteration, percent} = data.status;
      bar.value = iteration;
      status.textContent = iteration + " / " + input.iterations + "回　改善幅 " + percent.toFixed(4) + "%";
    } else {
      last = data.result;
      last.seconds = (performance.now() - started) / 1000;
      close();
      showResult();
    }
  };
  task.postMessage(input);
});

function filePrompt() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(stash) || "[]"); }
  catch { saved = null; }
  const load = s => {
    const input = withDefaults(s);
    validate(input);
    parseBoard(input.board);
    fill(input);
    close();
    history.replaceState(null, "", location.pathname + "#manual");
  };
  function store() { localStorage.setItem(stash, JSON.stringify(saved)); }
  const current = () => $("#setup").hidden ? last.input : setting();
  const name = inputText("", "保存名");
  name.placeholder = "保存名（省略可）";
  const save = button("この端末に保存", checked(() => {
    const s = current();
    const title = name.value.trim() || (s.source ? s.source.seats.map(seatText).join(" 対 ") + " · " + s.board : s.board);
    saved.unshift({ title, input:s });
    store();
    filePrompt();
    note("条件を保存しました");
  }), "primary");
  if (!saved) save.disabled = name.disabled = true;
  const download = button("JSONを保存", checked(() => {
    const s = current();
    const url = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], {type:"application/json"}));
    const a = el("a");
    a.href = url;
    a.download = "river-" + parseBoard(s.board).map(i => cards[i]).join("") + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }));
  const picker = el("input");
  picker.type = "file";
  picker.accept = ".json,application/json";
  picker.onchange = checked(async () => {
    const file = picker.files[0];
    if (!file) return;
    if (file.size > 512 * 1024) throw Error("計算条件のJSONを選んでください");
    const text = await file.text();
    let value;
    try { value = JSON.parse(text); }
    catch { throw Error("JSONの形式を確認してください"); }
    load(value);
  });
  const upload = button("JSONを開く", () => picker.click());
  const list = el("div");
  for (const [i, entry] of (saved || []).entries()) {
    const row = el("div", "save-line");
    const open = button("", checked(() => load(entry.input)), "");
    open.append(el("strong", "", entry.title), el("span", "secondary", entry.input.board + " · ポット " +
      bb(entry.input.pot) + " · 残り " + bb(entry.input.stack)));
    const remove = button("削除", () => {
      modal("保存した条件を削除", el("p", "", entry.title), actions(button("戻る", filePrompt),
        button("削除する", checked(() => { saved.splice(i, 1); store(); filePrompt(); }), "selector")));
    }, "");
    row.append(open, remove);
    list.append(row);
  }
  modal("条件の保存・読込", el("p", "secondary",
    saved ? "ボード、レンジ、金額と計算条件を保存します。読み込むと現在の入力を置き換えます。" :
      "このブラウザでは端末への保存を利用できません。JSONを利用してください。"),
    name, actions(upload, download, save), list);
}
$("#files").onclick = filePrompt;

async function initialize() {
  $("#files").disabled = true;
  const [d, id, move, hand, path] = location.hash.slice(1).split("/");
  const catalog = await readJson("./data/index.json");
  const library = new Library(catalog);
  $("#toBoards").hidden=!catalog.boardCount;
  const pre = d && d !== "manual";
  const example = !d && library.has(100, "BTN");
  const manual = {...defaultTree, board:"", pot:null, stack:null, oop:"", ip:"", rake:catalog.rake, cap:catalog.cap};
  const open = s => {
    fill(s);
    $("#loading").hidden = true;
    $("main").hidden = false;
    $("#files").disabled = false;
  };
  if (d==="runout") {
    try {
      const {getStudy,getTurn,studyRiverInput}=await import("./runout-data.js");
      const book=await readJson("./data/boards.json");
      const index=await getStudy(book.boards.find(b=>b.id===id));
      const turn=await getTurn(index,move);
      if (!/^[01]$/.test(path)) throw Error("ターンの経路を確認してください。");
      const data=studyRiverInput(book,index,turn,hand,Number(path));
      $("#toBoards").href="./runouts.html#"+[id,move,hand,path].join("/");
      $("#toBoards").textContent="カード比較";
      $("#back").href="./#"+book.stack+"/"+book.opening+"-o-f/A5s";
      open(withDefaults(data));
    } catch (err) {
      open(manual);
      fail($("#error"),"引き継ぎに失敗しました。"+err.message);
    }
  } else if (d==="boards") {
    try {
      const {follow,riverInput} = await import("./board-data.js");
      const book = await readJson("./data/boards.json");
      const b=book.boards.find(b=>b.id===id);
      if (!b || !/^[0-7]{4,15}$/.test(move)) throw Error("ボードまたは手順を確認してください。");
      const state = await follow(b,[...move].map(Number));
      if (state.end || state.depth!==2) throw Error("リバーの判断を指定してください。");
      $("#toBoards").href="./boards.html#"+id+"/"+move+(hand?"/"+encodeURIComponent(hand):"");
      $("#toBoards").textContent="‹ ボード表";
      $("#back").href="./#"+book.stack+"/"+book.opening+"-o-f/A5s";
      open(withDefaults(riverInput(book,b,state,hand)));
    } catch (err) {
      open(manual);
      fail($("#error"), "引き継ぎに失敗しました。"+err.message);
    }
  } else if (pre || example) {
    const origin = pre ? id : "BTN-BB", depth = pre ? Number(d) : 100;
    try {
      const s = await transfer(library, depth, origin, pre ? move : "Call");
      const selected = catalog.hands.includes(hand) ? hand : "A5s";
      $("#back").href = "./#" + depth + "/" + origin + "/" + selected;
      open({...s, hand:selected});
    } catch (err) {
      open(manual);
      fail($("#error"), "引き継ぎに失敗しました。" + err.message);
    }
  } else open(manual);
}
initialize().catch(() => {
  $("#loading").replaceChildren(el("p","","計算データを開けませんでした。"),
    button("再読み込み", () => location.reload()));
});
