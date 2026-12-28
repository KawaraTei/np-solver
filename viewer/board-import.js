import { historyLimit, readHands } from "./hand-history.js";
import { closestBoards } from "./history-match.js";
import { decisions, preflopDifference } from "./history-line.js";
import { players, streets } from "./board-data.js";
import { symbol } from "./river-cards.js";
import { bb } from "./strategy.js";

// Keep only parsed cards, positions and amounts, until cleared or unloaded.
// Neither file contents nor names are included in links, storage or requests.
export function handImport({book,dialog,modal,read,card,el,button,go,back}) {
  const conditions="BTN "+bb(book.open)+" → SBフォールド → BBコール・"+bb(book.stack);
  let batch, hand, current, active, last;
  const strip=names=>{
    const out=el("span","sample");
    out.append(...names.map(c=>card(c,true)));
    return out;
  };
  function describe(match) {
    if (!match.length) return "近いフロップ";
    const street=streets[match.length-3];
    return street+(match.length>3?"まで":"")+(match.same?"一致":"同型");
  }
  function open() {
    if (batch) show(hand,current);
    else input();
  }
  function context(example) {
    back.hidden=active?.match.example.id!==example.id;
    if (!back.hidden) {
      back.replaceChildren(strip(active.hand.board),el("span","",active.different?"別条件の表":describe(active.match)),
        el("strong","","履歴に戻る ›"));
    }
  }
  function clear() {
    batch=hand=current=last=active=null;
    back.hidden=true;
    back.replaceChildren();
    input();
  }
  function input() {
    const form=el("div","history-input");
    const caption=el("label","","PokerStarsの英語履歴を貼り付け");
    const text=el("textarea");
    caption.htmlFor=text.id="historyText";
    text.placeholder="*** FLOP *** [Kh 9h 4s]";
    text.spellcheck=false;
    text.autocomplete="off";
    text.setAttribute("autocapitalize","off");
    const file=el("input");
    file.type="file";
    file.accept=".txt,text/plain";
    file.hidden=true;
    const error=el("p","history-error");
    error.setAttribute("role","alert");
    const actions=el("div","history-controls");
    const browse=button("ファイルを選ぶ",()=>file.click(),"selector");
    const submit=button("表を探す",()=>parse(text.value),"history-primary");
    function parse(value) {
      try {
        const parsed=readHands(value);
        text.value="";
        batch=parsed;
        show(parsed.hands[0]);
      } catch (e) { error.textContent=e.message; }
    }
    file.onchange=async()=>{
      const f=file.files[0];
      if (!f) return;
      file.value="";
      if (f.size>historyLimit) { error.textContent="ファイルを2MB以内に分けてください。"; return; }
      try {
        browse.disabled=submit.disabled=true;
        const value=await f.text();
        if (dialog.open && form.isConnected) parse(value);
      } catch { error.textContent="ファイルを開けませんでした。履歴を貼り付けてください。"; }
      finally { browse.disabled=submit.disabled=false; }
    };
    text.oninput=()=>{error.textContent="";};
    actions.append(browse,submit);
    form.append(caption,text,el("p","secondary","ボード3〜5枚だけでも検索できます。例 K♥ 9♥ 4♠"),
      file,actions,error,el("p","secondary","テキストファイルはUTF-8・2MBまで。履歴はこの端末内で読み取り、本文とプレイヤー名は保存・送信しません。"));
    modal("ハンド履歴",form);
    dialog.addEventListener("close",()=>{text.value="";file.value="";},{once:true});
  }
  function candidate(hit) {
    const title=el("span","history-candidate");
    title.append(strip(hit.example.cards),el("span","",hit.example.type));
    return title;
  }
  function show(selected,chosen) {
    hand=selected;
    const ranked=closestBoards(book.boards,hand.board).slice(0,3);
    current=ranked.find(r=>r.example===chosen?.example)??ranked[0];
    const root=el("div","history-result");
    const bar=el("div","history-controls");
    const {hands,skipped}=batch;
    if (hands.length>1) {
      const select=el("select");
      select.setAttribute("aria-label","履歴のハンド");
      for (const h of hands) {
        const option=el("option","","#"+h.number+"　"+h.board.slice(0,3).map(symbol).join("")+(h.hole?"　"+h.hole.map(symbol).join(""):""));
        option.selected=h===hand;
        select.append(option);
      }
      select.onchange=()=>{last=null;show(hands[select.selectedIndex]);};
      bar.append(select);
    } else bar.append(el("strong","","読み取ったボード"));
    bar.append(button("履歴を消す",clear));
    root.append(bar);
    if (skipped.length) root.append(el("p","secondary",hands.length+"件を表示・"+skipped.length+"件はフロップなし、または読取不可"));
    const original=el("div","history-original");
    original.append(strip(hand.board));
    if (hand.hole) original.append(el("span","",players[hand.hero]||"手札"),strip(hand.hole));
    root.append(original);
    const result=el("section","history-match");
    const alternate=el("details","history-other");
    const title=el("div","history-controls");
    title.append(el("strong","",describe(current)),el("span","",current.example.type));
    result.append(title,strip(current.example.cards));
    if (!current.length) result.append(el("p","",current.differences.join("。")+"。履歴の手札は選択しません。"));
    else if (!current.same) result.append(el("p","","スートを置き換えると一致します。"));
    alternate.append(el("summary","","ほかの候補"));
    for (const hit of ranked) {
      if (hit===current) continue;
      const action=button("",()=>{last=null;show(selected,hit);});
      action.append(candidate(hit),el("span","","選択 ›"));
      alternate.append(action);
    }
    const terms=el("p","history-conditions");
    terms.append(el("span","","収録条件"),el("span","",conditions));
    root.append(result,alternate,terms);
    const line=el("div","history-line");
    root.append(line);
    modal("ハンド履歴",root);
    const hit=current;
    function visit(row) {
      active={hand:selected,match:hit,different:!!(reason && (selected.line || selected.unsupported))};
      last=row.path.join("");
      go(row.path,hit.example.id,row.pick);
    }
    function fallback(reason) {
      const title=selected.line || selected.unsupported?"別条件の表を開く（フロップ・BB）":"収録表を開く（フロップ・BB）";
      line.replaceChildren(el("p","history-notice",reason),button(title,()=>visit({path:[]}),"history-primary"));
    }
    const reason=preflopDifference(selected,book);
    if (reason) { fallback(reason); return; }
    line.textContent="手順を照合しています…";
    decisions(selected,hit,book,read).then(({rows,stop})=>{
      if (!dialog.open || !line.isConnected) return;
      if (!rows.length) { fallback(stop);return; }
      line.replaceChildren(el("h3","","履歴のアクション"),
        el("p","secondary","各行から、その行動を選ぶ直前の表を開けます。"));
      if (stop) line.append(el("p","history-notice",stop));
      let depth;
      for (const row of rows) {
        if (row.depth!==depth) {
          depth=row.depth;
          line.append(el("h4","",streets[depth]));
        }
        const action=button("",()=>visit(row),"history-step");
        const info=el("span","",row.actual);
        if (row.size) info.append(el("small","","表 "+row.size));
        const label=el("strong","",row.seat);
        if (row.hero) label.className="history-hero";
        const detail=el("span","",row.outside?"レンジ外":"");
        if (row.pick) detail.append(strip(row.pick.match(/../g)));
        action.append(label,info,detail,"›");
        if (last===row.path.join("")) action.setAttribute("aria-current","true");
        line.append(action);
      }
      if (rows.some(r=>r.outside)) line.append(el("p","secondary","レンジ外の行は、手札を指定せずに表を開きます。"));
      if (last!=null) line.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
    }).catch(()=>{
      if (line.isConnected) line.replaceChildren(el("p","history-error","手順を読み込めませんでした。"),
        button("もう一度照合",()=>show(selected,hit),"history-primary"));
    });
  }
  back.onclick=()=>{ if (active) show(active.hand,active.match); };
  return {open,context};
}
