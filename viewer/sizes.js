import { bb, ev, pct, readJson, responders } from "./strategy.js";

const cache = new Map();
function load(opener) {
  if (!cache.has(opener))
    cache.set(opener, readJson("./data/" + opener + "-sizes.json").then(report => {
      if (report.opener !== opener || report.stack !== 100) throw Error("Mismatched opener");
      return report;
    }).catch(e => { cache.delete(opener); throw e; }));
  return cache.get(opener);
}

export function sizePanel(opener, actor, name, hand, { el, button, selected }) {
  const box = el("div", "size-panel");
  let defender = actor === opener ? "BB" : actor;
  let individual = false;
  const note = text => el("p", "secondary", text);
  function tabs(title, rows, active, change) {
    const group = el("div", "segments");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", title);
    for (const [id,label] of rows) group.append(selected(button(label, () => {
      if (id === active) return;
      change(id);
      box.querySelector('[aria-label="' + title + '"] [aria-pressed="true"]')?.focus({preventScroll:true});
    }), active === id));
    return group;
  }
  function table(title, headings, rows) {
    const grid = el("table");
    grid.setAttribute("aria-label", title);
    const head = grid.createTHead().insertRow();
    for (const h of headings) head.append(el("th","",h));
    const body = grid.createTBody();
    for (const {values, base} of rows) {
      const tr = body.insertRow();
      if (base) tr.className = "standard";
      for (const value of values) {
        const cell = tr.insertCell();
        if (value != null) cell.append(value);
      }
    }
    return grid;
  }
  function showOpens(data) {
    const { opens } = data;
    const positions = responders(opener);
    const standard = opens.find(r => r.baseline);
    const hasLimp = opener === "SB";
    const redraw = () => showOpens(data);
    const pick = seat => ({details}) => {
      const r = details[seat];
      return { call: individual ? r.call[hand] : r.shares[1],
        raise: individual ? r.raise[hand] : r.shares[2],
        value: individual ? r.handEv[hand] : r.ev, to:r.to, four:r.four };
    };
    const first = pick(opener);
    const reply = pick(defender);
    const start = row => bb(row.amount) + (row.baseline ? " *" : "");
    const head = el("div","size-title");
    head.append(el("h3","",opener + "の初手"), tabs("頻度とEVの対象", [[false,"到達時"], [true,name]],
      individual, id => { individual = id; redraw(); }));
    const open = table(opener + "の初手", ["額","オープン",...(hasLimp ? ["リンプ"] : []),"EV (bb)","EV差"],
      opens.map(row => {
        const { raise, call, value } = first(row);
        return { base:row.baseline, values:[start(row),pct(raise),...(hasLimp ? [pct(call)] : []),
          ev(value),row.baseline ? "—" : ev(value - first(standard).value)] };
      }));
    const action = el("div","size-title");
    action.append(el("h3","",defender + "の応答" + (individual ? " · " + name : "")));
    const select = positions.length > 1 ? tabs("応答する席",positions.map(s => [s,s]),defender,
      seat => { defender = seat; redraw(); }) : null;
    const response = table(defender + "の応答", ["初手","3B / 4B","コール","3B率","EV (bb)"],
      opens.map(row => {
        const { to, four, call, raise, value } = reply(row);
        return { base:row.baseline, values:[start(row), to + " / " + four,
          defender === "BB" ? pct(call) : "—",pct(raise),ev(value)] };
      }));
    const rule = defender === "BB" ? (hasLimp ? "SBのオープンに対するBBの判断です。" :
      "間の席は全員フォールド。コールできるのはBBのみ。") :
      "基本表で" + defender + "はコールを選べません。3ベットすると後ろの席の参加は終了します。";
    const info = el("details");
    info.append(el("summary","","計算条件とEVの基準"), note(
      "オープンに合わせて3ベット額、次に4ベット額を同じ倍率で動かし、各段階で0.1bbに丸めます。"
      + (hasLimp ? "リンプ後のアイソレイズは固定です。" : "")
      + "各額で基本表を初手から別々に解きました。"),
      note("各席でフォールドを0bbとします。到達時は、その局面に来たハンドで重み付けします。"));
    box.replaceChildren(head, open, note("両表のEVは行動前の期待値です。フォールドを含む全行動を集計し、EV差は標準額（*）と比較します。"),
      note("基本表で3ベット・4ベットの倍率を維持。"),
      action, ...(select ? [select] : []), response, note("3B / 4B は合計額（bb）。3B率はオールインを含みます。"),
      note(rule), ...(individual ? [note(name + "を持つ場合を各席で別々に集計しています。")] : []), info);
  }
  function fetchData() {
    box.replaceChildren(note("比較を読み込んでいます…"));
    load(opener).then(showOpens).catch(() => {
      box.replaceChildren(note("サイズ比較を読み込めませんでした。"), button("再試行", fetchData, "text-button"));
    });
  }
  fetchData();
  return box;
}
