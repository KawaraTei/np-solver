import {bb,pct,readJson} from "./strategy.js";
import {symbol} from "./river-cards.js";
import {loadGroup} from "./board-data.js";
import {button,card,el,press} from "./board-ui.js";
import {rangeEquity} from "./range-equity.js";
import {getStudy,getTurn,turnRows,riverRows,studyRanges,regularPath,lineLabel} from "./runout-data.js";
import {types,representatives} from "./runout-types.js";
import {runoutNote} from "./runout-notes.js";
import {examplePanel,selector,metricPicker,metricValue,cardReport} from "./runout-examples.js";
import {points,grid,segments,turnNames,historyLabel,compareReport,chartReport,betsReport,handsReport,qualityReport} from "./runout-report.js";

const $=s=>document.querySelector(s),dialog=$("dialog");
const cache=new Map(),lastRiver=new Map();
let book,examples,ctx,request=0,copyTimer,page="study-chart",turnSide=1;
const state={mean:false,metric:"eq"},view={};
const mobile=matchMedia("(max-width:760px)");
function read(file) {
  if (!cache.has(file)) {
    if (cache.size>=7) cache.delete(cache.keys().next().value);
    cache.set(file,loadGroup(file).catch(e=>{cache.delete(file);throw e;}));
  }
  return cache.get(file);
}

function modal(title,...content) {
  $("#title").textContent=title;
  $("#body").replaceChildren(...content);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop=0;
}
$("#close").onclick=()=>dialog.close();
dialog.onclick=e=>{
  if (e.target!==dialog) return;
  const r=dialog.getBoundingClientRect();
  if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();
};

const url=(id,t,r,i=0)=>"#"+(r?[id,t,r,i]:t?[id,t]:[id]).join("/");
function go(...args) {
  if (dialog.open) dialog.close();
  const hash=url(...args);
  if (location.hash===hash) return;
  $("#copy").disabled=true;
  location.hash=hash;
  window.scrollTo(0,0);
}
$("#copy").onclick=async()=>{
  try {
    await navigator.clipboard.writeText(location.href);
    clearTimeout(copyTimer);
    $("#copied").textContent="コピーしました";
    copyTimer=setTimeout(()=>$("#copied").textContent="",1800);
  } catch {
    const field=el("input");
    field.type="url";field.value=location.href;field.readOnly=true;
    modal("比較のリンク",field);
    field.select();
  }
};

function pickFlop() {
  const list=el("div","flop-list");
  for (const b of examples) {
    const link=press(button("",()=>go(b.id,b.cards[3])),ctx.index.id===b.id);
    link.append(...b.cards.slice(0,3).map(c=>card(c,true)),el("span","",b.type));
    list.append(link);
  }
  modal("フロップを選択",list);
}

function pickStory(initial) {
  modal("フロップ別の実例",examplePanel({examples,ctx,read,go:showExample,initial}));
}

function pickCard(c,atRiver) {
  if (atRiver) ctx.jump(ctx.turn.board[3],c);
  else ctx.jump(c,ctx.river && c!==ctx.row.card?ctx.row.card:null);
}

function lineTable({book,index,turn,river}) {
  const root=el("div");
  const line=(street,l)=>{
    const label=el("span","",street);
    label.append(el("small","",lineLabel(l)));
    return [label,"Check",l.size==null?"Check":"Bet "+l.size+"%",l.size==null?"—":"Call"];
  };
  const rows=[line("フロップ",{size:index.cb})];
  if (river) for (const l of turn.lines) rows.push(line("ターン",l));
  root.append(el("p","preflop","BTN "+bb(book.open)+"　 SB Fold　 BB Call"),grid(["","BB","BTN","BB"],rows,"line-table"));
  return root;
}

function definitions() {
  const root=el("div","conditions");
  root.append(grid(["タイプ","条件"],[
    [types.over,"最高ランクを更新"],
    [types.brick,"ほかの変化を伴わない9以下"],
    [types.flush,"同じスートの3〜5枚目"],
    [types.straight,"新たにストレートになる手がある"],
    [types.pair,"同じランクの2〜4枚目"],
    [types.draw,"ターンで同じスートが2枚"],
    [types.high,"最高ランク未満の未出のT〜K"]
  ]),el("p","caption","複数に当てはまるカードは各タイプに集計。代表は重複が最も少ないカードのうち、BTNのEQ・両者のベット率がタイプ平均に最も近い1枚。"));
  return root;
}

function pickFromDeck(atRiver,kind="") {
  const rows=atRiver?ctx.rows:turnRows(ctx.index);
  const current=atRiver?ctx.row.card:ctx.turn.board[3];
  const holder=el("div","deck-options"),list=el("div","deck-list"),headers=el("div","deck-head");
  const kinds=Object.fromEntries(Object.entries(types).filter(([key])=>rows.some(r=>r.flags.includes(key))));
  const filter=selector("カードのタイプ",{"":"全タイプ",...kinds});
  const metric=metricPicker(true);
  filter.value=kind;
  metric.value=state.metric;
  const labels=atRiver?["カード",...turnNames(ctx.turn),"差 (pt)"]:["カード","BTN EQ","BB ベット","BTN ベット"];
  let sort=0,order=1;
  function redraw() {
    const value=metricValue(metric.value);
    const selected=rows.flatMap((r,i)=>{
      if (filter.value && !r.flags.includes(filter.value)) return [];
      const nums=atRiver?[value(r),value(r.other),value(r.other)-value(r)]:[r.eq,r.lead,r.bet];
      return [{r,vals:[i,...nums]}];
    }).sort((a,b)=>order*(a.vals[sort]-b.vals[sort]));
    headers.replaceChildren(...labels.map((title,i)=>{
      const b=button(title+(sort===i?(order===1?"↑":"↓"):""),()=>{
        order=sort===i?-order:i?-1:1;sort=i;redraw();
      });
      b.setAttribute("aria-label",title+"で並べ替え");
      return b;
    }));
    list.replaceChildren(...selected.map(({r,vals})=>{
      const b=press(button("",()=>pickCard(r.card,atRiver)),r.card===current);
      b.append(card(r.card,true),...vals.slice(1).map((v,i)=>el("span","",atRiver&&i===2?points(v).slice(0,-2):pct(v))));
      return b;
    }));
    list.scrollTop=0;
  }
  filter.onchange=metric.onchange=redraw;
  if (atRiver) holder.append(metric);
  holder.append(filter);
  redraw();
  modal((atRiver?"リバー":"ターン")+"を選択",holder,headers,list);
}

function defaultRiver({example,turn}) {
  if (!turn.board.includes(example.cards[4])) return example.cards[4];
  const reps=representatives(riverRows(turn));
  return (reps.find(r=>r.key==="brick")||reps[0]).choice.card;
}

function renderDeck() {
  const {river,turn,index,row,board,jump}=ctx;
  const toRiver=()=>{
    const last=lastRiver.get(turn.source+turn.board[3]);
    if (last) go(index.id,turn.board[3],last.card,last.path);
    else jump(turn.board[3],defaultRiver(ctx));
  };
  $("#turn").onclick=()=>{if (river) jump(turn.board[3]);};
  $("#river").onclick=()=>{if (!river) toRiver();};
  press($("#turn"),!river);press($("#river"),river);
  $("#spot").replaceChildren(el("strong","","BTN vs BB"),el("span","","SRP "+book.stack+"bb"));
  const group=(id,label,on,cards)=>{
    const b=button("",on,"street");
    b.id=id;
    b.setAttribute("aria-label",label);
    b.setAttribute("aria-haspopup","dialog");
    b.title=label;
    b.append(...cards.map(c=>card(c)),el("span","arrow","▾"));
    return b;
  };
  const flop=group("flop","フロップを変更",pickFlop,index.flop);
  const fourth=group("turn-card","ターン "+symbol(board[3])+"を変更",()=>pickFromDeck(false),[board[3]]);
  let fifth;
  if (river) {
    fifth=group("river-card","リバー "+symbol(board[4])+"を変更",()=>pickFromDeck(true),[board[4]]);
  } else {
    fifth=button("＋",()=>pickFromDeck(true),"add-card");
    fifth.id="river-card";
    fifth.setAttribute("aria-label","リバーを選択");
    fifth.setAttribute("aria-haspopup","dialog");
  }
  (river?fifth:fourth).classList.add("active-card");
  const line=historyLabel({size:index.cb}),tags=el("div","tags");
  for (const k of row.flags) {
    if (k==="high" && row.flags.length>1) continue;
    let label=types[k];
    if (k==="straight") label=(row.straightRanks.join("・")||"ボード")+"でストレート";
    if (k==="flush") label=symbol(row.card).slice(-1)+board.filter(c=>c[1]===row.card[1]).length+"枚目";
    if (k==="draw") label=symbol(row.card).slice(-1)+"のFD";
    const tag=el("span","",label);
    tag.title=row.notes.join("、");
    tags.append(tag);
  }
  const history=button("",()=>modal("アクション履歴",lineTable(ctx)),"history");
  history.append(line);
  history.setAttribute("aria-label","アクション履歴 "+line.textContent);
  history.setAttribute("aria-haspopup","dialog");
  $("#board").replaceChildren(flop,fourth,fifth,history,tags);
  $("#examples").replaceChildren(cardReport(ctx,state,pickCard,pickFromDeck));
  $("#flop-table").href="./boards.html#"+index.id+"/"+index.path.slice(0,-1);
  $("#quality").onclick=()=>modal("計算条件",qualityReport(ctx),definitions());
}

function updateLinks() {
  const {turn,index,board,river,example,path}=ctx;
  const sameTurn=board[3]===example.cards[3];
  const sameRiver=sameTurn && river && board[4]===example.cards[4];
  const normal=sameRiver?regularPath(index,turn,path):sameTurn?index.path:"";
  $("#normal").href="./boards.html#"+index.id+"/"+normal;
  if (river) {
    lastRiver.set(turn.source+turn.board[3],{card:board[4],path});
    history.replaceState(null,"",url(index.id,board[3],board[4],path));
  }
}

function showPage(next) {
  page=next==="examples"&&!mobile.matches?"study-chart":next;
  for (const tab of document.querySelectorAll("#tabs button")) {
    press(tab,tab.dataset.page===page);
    $("#"+tab.dataset.page).hidden=tab.dataset.page!==page &&
      (tab.dataset.page!=="examples" || mobile.matches);
  }
}

function inspectHand(seat,combo) {
  return ()=>{
    ctx.selection.seat=seat;
    ctx.selection.combos[seat]=combo;
    $("#hands").replaceChildren(handsReport(ctx,modal));
    showPage("hands");
    const select=$("#hands select");
    select.focus({preventScroll:true});
    const r=select.getBoundingClientRect();
    if (r.y<0 || r.bottom+120>innerHeight) select.scrollIntoView({block:"center"});
  };
}

function showSide(i) {
  if (ctx.river) ctx.path=i;
  else turnSide=i;
  $("#screen").dataset.side=i;
  updateLinks();
}

function renderDetails() {
  const {river,turn,board}=ctx;
  $("#study-chart").replaceChildren(chartReport(ctx,inspectHand,view));
  $("#bets").replaceChildren(betsReport(ctx,inspectHand));
  $("#hands").replaceChildren(handsReport(ctx,modal));
  const labels=river?turnNames(turn):["フロップ","ターン "+symbol(board[3])];
  const side=river?ctx.path:turnSide;
  const chooser=segments(labels,side,showSide,river?"ターンのアクション":"ストリート");
  chooser.classList.add("which-side");
  $(".which-side")?.remove();
  $("#tabs").after(chooser);
  $("#screen").dataset.street=river?"river":"turn";
  showSide(side);
  showPage(page);
}
for (const tab of document.querySelectorAll("#tabs button")) tab.onclick=()=>showPage(tab.dataset.page);
mobile.addEventListener("change",()=>showPage(page));

let requestedStory;
function showExample(...args) {
  requestedStory=url(...args);
  showPage("study-chart");
  if (requestedStory===location.hash) {
    dialog.close();
    showSummary();
    window.scrollTo(0,0);
  } else go(...args);
}

function showSummary() {
  const out=$("#comparison"),note=runoutNote(ctx.example);
  out.replaceChildren(compareReport(ctx));
  if (ctx.river && note && ctx.board[3]===note.turn && ctx.board[4]===note.river) {
    const story=el("details","insight");
    story.append(el("summary","",note.title),el("p","",note.text));
    story.open=requestedStory===location.hash;
    out.append(story);
  }
  requestedStory=null;
}

async function refresh() {
  const token=++request;
  if (dialog.open) dialog.close();
  $("#problem").hidden=true;
  $("#copy").disabled=true;
  $("#screen").setAttribute("aria-busy","true");
  const timer=setTimeout(()=>{$("#loading").hidden=false;},200);
  try {
    const [id,chosen,r,path="0",extra]=location.hash.slice(1).split("/");
    const example=id?examples.find(b=>b.id===id):examples[0];
    if (!example) throw Error("このフロップの比較は未収録です。");
    if (extra!=null || !["0","1"].includes(path) || !r && path!=="0")
      throw Error("経路を確認してください。");
    const index=await getStudy(example,read);
    const t=chosen||example.cards[3],river=!!r;
    const [turn,counts]=await Promise.all([getTurn(index,t,read),river?null:read(example.equityFile)]);
    if (token!==request) return;
    const board=river?[...turn.board,r]:turn.board;
    const rows=river?riverRows(turn):turnRows(index);
    const row=rows.find(v=>v.card===(r||t));
    if (!row) throw Error("リバーはボードにない1枚を選んでください。");
    const ranges=(river?turn.lines:[index.start]).map(studyRanges);
    const priors=ranges.map(pair=>rangeEquity(board.slice(0,-1),pair,counts));
    const profiles=ranges.map(pair=>rangeEquity(board,pair));
    const jump=(t,r)=>go(id||index.id,t,r,river?ctx.path:0);
    const selection=ctx?.index.id===index.id?ctx.selection:{seat:1,combos:[]};
    ctx={book,example,index,turn,board,river,rows,row,profiles,priors,selection,
      reps:representatives(rows),path:+path,jump};
    history.replaceState(null,"",url(index.id,t,r,ctx.path));
    document.title=board.map(symbol).join(" ")+"｜ターン・リバー比較";
    renderDeck();
    showSummary();
    renderDetails();
    $("#copy").disabled=false;
    $("#screen").hidden=false;
  } catch(e) {
    if (token===request) failure(e);
  } finally {
    clearTimeout(timer);
    if (token===request) {
      $("#loading").hidden=true;
      $("#screen").removeAttribute("aria-busy");
    }
  }
}

function failure(e) {
  $("#loading").hidden=$("#screen").hidden=true;
  $("#problem").hidden=false;
  $("#problem").replaceChildren(el("p","",e.message),button("再読み込み",()=>location.reload(),"text-action"));
  if (examples?.length) $("#problem").append(button("最初のフロップに戻る",()=>go(examples[0].id),"text-action"));
}

async function init() {
  book=await readJson("./data/boards.json");
  examples=book.boards.filter(b=>b.runoutFile);
  if (!examples.length) throw Error("ターン・リバーの比較は未収録です。");
  $("#stories").hidden=false;
  $("#stories").onclick=()=>pickStory();
  addEventListener("hashchange",refresh);
  await refresh();
}
init().catch(failure);
