import {bb,pct,readJson} from "./strategy.js";
import {symbol} from "./river-cards.js";
import {loadGroup} from "./board-data.js";
import {button,card,el,press} from "./board-ui.js";
import {rangeEquity} from "./range-equity.js";
import {getStudy,getTurn,turnRows,riverRows,studyRanges,regularPath,lineLabel} from "./runout-data.js";
import {strategyPanel} from "./runout-actions.js";
import {types,representatives} from "./runout-types.js";
import {runoutNote} from "./runout-notes.js";
import {examplePanel,selector,metricPicker,metricValue,cardReport} from "./runout-examples.js";
import {points,grid,segments,turnNames,historyLabel,compareReport,chartReport,betModes,betsReport,handsReport,qualityReport} from "./runout-report.js";

const $=s=>document.querySelector(s),dialog=$("dialog");
const cache=new Map(),lastRiver=new Map();
let book,examples,ctx,request=0,copyTimer,page="overview",turnSide=1;
const state={mean:false,metric:"eq"},view={};
const mobile=matchMedia("(max-width:800px)");
let panel=mobile.matches?"play":page,trail=[],dismiss;
const strategy=strategyPanel($("#play"),{
  read,detail:showHand,clear:hideHand,advance:i=>openRiver(i),
  remember(moves){trail=moves;updateLinks();}
});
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

const url=(id,t,r,i=0,moves=[])=>"#"+(r?[id,t,r,i]:t?[id,t]:[id]).join("/")+
  (moves.length?"?act="+moves.join("-"):"");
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

function lineTable({book,index,board,turn,river,path}) {
  const root=el("div","line-table");
  const line=(street,cards,actions)=>{
    const head=el("h3","",street);
    head.append(...cards.map(c=>card(c,true)));
    const steps=el("ol");
    for (const [seat,move] of actions) {
      const step=el("li");
      step.append(el("small","",seat),el("strong",move==="手番"?"to-act":"",move));
      steps.append(step);
    }
    root.append(head,steps);
  };
  const called=size=>[["BB","Check"],["BTN","Bet "+size+"%"],["BB","Call"]];
  line("プリフロップ",[],[["BTN",bb(book.open)],["SB","Fold"],["BB","Call"]]);
  line("フロップ",index.flop,called(index.cb));
  if (river) {
    const {size}=turn.lines[path];
    line("ターン",[board[3]],size==null?[["BB","Check"],["BTN","Check"]]:called(size));
  }
  line(river?"リバー":"ターン",[board.at(-1)],strategy.history());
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

function openRiver(line) {
  const {index,turn}=ctx,t=turn.board[3];
  const last=lastRiver.get(turn.source+t);
  go(index.id,t,last?.card||defaultRiver(ctx),line??last?.path??0);
}

function renderDeck() {
  const {river,turn,index,row,board,jump}=ctx;
  $("#turn").onclick=()=>{if (river) jump(turn.board[3]);};
  $("#river").onclick=()=>{if (!river) openRiver();};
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
  $("#board").replaceChildren(flop,fourth,fifth);
  const history=button("",()=>modal("アクション履歴",lineTable(ctx)),"history");
  history.append(el("span","street-name","フロップ"),historyLabel({size:index.cb}));
  history.setAttribute("aria-label","アクション履歴 "+lineLabel({size:index.cb}));
  history.setAttribute("aria-haspopup","dialog");
  const lines=$("#lines");
  lines.replaceChildren(history);
  if (river) {
    const control=el("div","line-choice");
    control.append(el("span","street-name","ターン"),segments(turnNames(turn),ctx.path,i=>selectLine(i),"ターンのアクション"));
    lines.append(control);
  }
  const tags=el("div","tags");
  tags.append(card(row.card,true));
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
  $("#texture").replaceChildren(tags);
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
  }
  let hash=url(index.id,board[3],board[4],path,trail);
  if (panel==="bets" || panel==="picked" && page==="bets")
    hash+=(trail.length?"&":"?")+"bets="+betModes[view.replyMode??0];
  if (hash!==location.hash) history.replaceState(null,"",hash);
  const sequence=trail.join("-");
  for (const item of document.querySelectorAll("#bets button.response-link")) {
    const action=item.dataset.action;
    const active=Number(item.dataset.path)===path && (sequence===action || sequence.startsWith(action+"-"));
    if (active) item.setAttribute("aria-current","step");
    else item.removeAttribute("aria-current");
  }
}

function showPage(next) {
  if (next!=="play" && next!=="picked") page=next;
  panel=next==="play"&&!mobile.matches?page:next;
  for (const tab of document.querySelectorAll("#tabs button")) {
    const id=tab.dataset.page;
    press(tab,id===panel);
    $("#"+id).hidden=id!==panel && (id!=="play" || mobile.matches);
  }
  $("#details").hidden=panel==="play";
  $("#picked").hidden=panel!=="picked";
}

function hideHand() {
  if (!dismiss) return;
  dismiss=null;
  if (dialog.open && $("#body .play-hand")) dialog.close();
  if (panel==="picked") showPage(page);
  $("#picked").replaceChildren();
}
function showHand(title,body,close) {
  dismiss=close;
  if (mobile.matches) return modal(title,body);
  const head=el("div","pick-head");
  head.append(el("h2","",title),button("閉じる",close,"text-action"));
  $("#picked").replaceChildren(head,body);
  showPage("picked");
}
dialog.addEventListener("close",()=>{if (!dialog.open && $("#body .play-hand")) dismiss?.();});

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

function selectLine(i,moves) {
  if (ctx.path!==i) {
    ctx.path=i;
    $("#screen").dataset.side=i;
    [...document.querySelectorAll(".line-choice button")].forEach((b,j)=>press(b,i===j));
    if (moves) trail=moves;
    updateLinks();
    strategy.show(ctx,trail,!moves);
  } else if (moves) strategy.path(moves);
}

function responseTable(i,seat,size) {
  const moves=seat?["X"]:[];
  moves.push(size==="All-in"?"J":"B"+size);
  selectLine(i,moves);
  if (mobile.matches) {
    showPage("play");
    updateLinks();
  }
  window.scrollTo(0,0);
}

function renderDetails() {
  const {river,board}=ctx;
  $("#study-chart").replaceChildren(chartReport(ctx,inspectHand,view));
  $("#bets").replaceChildren(betsReport(ctx,inspectHand,responseTable,view,updateLinks));
  $("#hands").replaceChildren(handsReport(ctx,modal));
  $("#details>.which-side")?.remove();
  if (!river) {
    const chooser=segments(["フロップ","ターン "+symbol(board[3])],turnSide,i=>{
      turnSide=i;
      $("#screen").dataset.side=i;
    },"ストリート");
    chooser.classList.add("which-side");
    $("#details").prepend(chooser);
  }
  $("#screen").dataset.street=river?"river":"turn";
  $("#screen").dataset.side=river?ctx.path:turnSide;
  updateLinks();
  showPage(panel);
}
for (const tab of document.querySelectorAll("#tabs button")) tab.onclick=()=>{
  dismiss?.();
  showPage(tab.dataset.page);
  updateLinks();
};
mobile.addEventListener("change",()=>{
  dismiss?.();
  showPage(mobile.matches?"play":page);
  if (ctx) updateLinks();
});

let requestedStory;
function showExample(...args) {
  requestedStory=url(...args);
  dismiss?.();
  showPage("overview");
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
  strategy.cancel();
  dismiss?.();
  if (dialog.open) dialog.close();
  $("#problem").hidden=true;
  $("#copy").disabled=true;
  $("#screen").setAttribute("aria-busy","true");
  const timer=setTimeout(()=>{$("#loading").hidden=false;},200);
  try {
    const [route,query]=location.hash.slice(1).split("?");
    const params=new URLSearchParams(query);
    const moves=params.get("act"),mode=betModes.indexOf(params.get("bets"));
    const [id,chosen,r,path="0",extra]=route.split("/");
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
    const jump=(t,r)=>go(index.id,t,r,river?ctx.path:0,river===!!r?trail:[]);
    const selection=ctx?.index.id===index.id?ctx.selection:{seat:1,combos:[]};
    ctx={book,example,index,turn,board,river,rows,row,profiles,priors,selection,
      reps:representatives(rows),path:+path,jump};
    trail=moves?moves.split("-"):[];
    if (mode>=0) {
      view.replyMode=mode;
      panel=page="bets";
    }
    document.title=board.map(symbol).join(" ")+"｜ターン・リバー比較";
    renderDeck();
    showSummary();
    renderDetails();
    strategy.show(ctx,trail);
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
