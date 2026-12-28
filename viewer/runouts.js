import {pct,readJson} from "./strategy.js";
import {symbol} from "./river-cards.js";
import {loadGroup} from "./board-data.js";
import {button,card,el,press} from "./board-ui.js";
import {rangeEquity} from "./range-equity.js";
import {getStudy,getTurn,turnRows,riverRows,studyRanges,regularPath} from "./runout-data.js";
import {types,representatives} from "./runout-types.js";
import {runoutNote} from "./runout-notes.js";
import {points,grid,segments,compareReport,guideReport,chartReport,betsReport,handsReport,qualityReport} from "./runout-report.js";

const $=s=>document.querySelector(s),dialog=$("dialog");
const cache=new Map(),lastRiver=new Map();
let book,examples,ctx,request=0,copyTimer;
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
    $("#copy").textContent="コピー済";
    copyTimer=setTimeout(()=>$("#copy").textContent="リンク",1800);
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

function pickStory() {
  const list=el("div","flop-list stories");
  for (const b of examples) {
    const note=runoutNote(b);
    if (!note) continue;
    const link=button("",()=>go(b.id,note.turn,note.river));
    const line=el("span");
    line.append(...[...b.cards.slice(0,3),note.turn,note.river].map(c=>card(c,true)));
    link.append(line,el("strong","",note.title));
    list.append(link);
  }
  modal("実例と解説",list);
}

function explain() {
  const note=runoutNote(ctx.example);
  const guide=$("#study-guide");
  guide.replaceChildren(guideReport(ctx));
  if (!note) return;
  const story=el("div","insight");
  if (ctx.river && ctx.turn.board[3]===note.turn && ctx.row.card===note.river) {
    story.append(el("h2","",note.title),el("p","",note.text));
  } else {
    story.append(el("h2","","このフロップの実例"),el("p","",note.title),
      button(symbol(note.turn)+" → "+symbol(note.river)+" を開く",
        ()=>ctx.jump(note.turn,note.river),"text-action"));
  }
  guide.prepend(story);
}

function pickCard(c,atRiver) {
  if (atRiver) ctx.jump(ctx.turn.board[3],c);
  else ctx.jump(c,ctx.river && c!==ctx.row.card?ctx.row.card:null);
}

const categories={
  over:"今のボードの最高ランクを超えるカードです。",
  brick:"9以下で、ほかの変化がどれも起きないカードです。特定の手を強くする場合はあります。",
  flush:"同じスートの3枚目、4枚目、5枚目です。必要な同スートの手札が1枚ずつ減ります。",
  straight:"この1枚で新たにストレートになる手札があります。Aは最上位と最下位の両方で判定します。",
  pair:"ボードにすでにあるランクです。3枚目と4枚目も含みます。",
  draw:"ターンに同じスートが2枚になり、新たにフラッシュドローが生じます。",
  high:"最高ランクより下で、ボードにまだないT・J・Q・Kです。"
};
function showCategories() {
  const {reps,river,turn}=ctx;
  const intro=el("div","explanation");
  intro.append(el("p","","1枚に複数のタイプが当てはまることがあります。完成できる役はボードの形で判定します。「強い手の内訳」では、実際のレンジのうち勝率80%以上の手を役別に確認できます。"),
    el("p","","各タイプで、ほかの変化との重複が最も少ないカードから、下の3項目が平均に近い1枚を選びます。リバーでは両経路での差を合わせます。"),
    el("p","","各カードの出現確率で加重した平均です。BTNのベット率にはBBのチェック率も反映します。"));
  if (river) intro.append(el("p","","① ターン両者チェック　② BTN "+turn.lines[1].size+"%にBBコール"));
  for (const [key,label] of Object.entries(types)) {
    if (river && key==="draw") continue;
    const rep=reps.find(r=>r.key===key);
    const title=el("div","section-title");
    title.append(el("h3","",label+"　"+(rep?.members.length||0)+"枚"));
    intro.append(title,el("p","caption",categories[key]));
    if (!rep) continue;
    const pick=button("代表例 ",()=>pickCard(rep.choice.card,river),"text-action");
    pick.append(card(rep.choice.card,true));
    title.append(pick);
    const lines=[[river?"①":"平均",...rep.center.map(pct)]];
    if (river) lines.push(["②",...rep.other.map(pct)]);
    intro.append(grid(["","BTN勝率","BB先打ち","BTNベット"],lines));
  }
  modal("タイプ別の集計と分類方法",intro);
}

function selectControl(name,options) {
  const box=el("select");
  box.setAttribute("aria-label",name);
  for (const [value,text] of Object.entries(options)) box.add(new Option(text,value));
  return box;
}

function pickFromDeck(atRiver) {
  const rows=atRiver?ctx.rows:turnRows(ctx.index);
  const current=atRiver?ctx.row.card:ctx.turn.board[3];
  const holder=el("div","deck-options"),list=el("div","deck-list"),headers=el("div","deck-head");
  const kinds=Object.fromEntries(Object.entries(types).filter(([key])=>rows.some(r=>r.flags.includes(key))));
  const filter=selectControl("カードのタイプ",{"":"全タイプ",...kinds});
  const metric=selectControl("比較する値",{eq:"BTN勝率",lead:"BB先打ち",bet:"BTNベット",btn:"BTN 80%以上",bb:"BB 80%以上",chance:"出現率"});
  const values={eq:r=>r.eq,lead:r=>r.lead,bet:r=>r.bet,btn:r=>r.strong[1],bb:r=>r.strong[0],chance:r=>r.chance};
  const labels=atRiver?["カード","①","②","差 (pt)"]:["カード","BTN勝率","BB先打ち","BTNベット"];
  let sort=0,order=1;
  function redraw() {
    const value=values[metric.value];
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
  const hint=atRiver?"ターン① 両者チェック　② "+ctx.turn.lines[1].size+"%にコール。差は②−①です。":
    ctx.river?"リバーは固定です。リバーと同じカードを選ぶとターンに戻ります。":"BTNベットはBBチェック後の頻度です。";
  redraw();
  modal((atRiver?"リバー":"ターン")+"を選択",holder,el("p","caption",hint),headers,list);
}

function defaultRiver({example,turn}) {
  if (!turn.board.includes(example.cards[4])) return example.cards[4];
  const reps=representatives(riverRows(turn));
  return (reps.find(r=>r.key==="brick")||reps[0]).choice.card;
}

function renderDeck() {
  const {river,example,turn,index,row,board,rows,reps,jump}=ctx;
  $("#flop").replaceChildren(...index.flop.map(c=>card(c,true)),el("span","","▾"));
  $("#flop").setAttribute("aria-label",example.type+"　フロップを選択");
  $("#flop").onclick=pickFlop;
  $("#turn").onclick=()=>river?jump(turn.board[3]):pickFromDeck(false);
  const toRiver=()=>{
    const last=lastRiver.get(turn.source+turn.board[3]);
    if (last) go(index.id,turn.board[3],last.card,last.path);
    else jump(turn.board[3],defaultRiver(ctx));
  };
  $("#river").onclick=()=>river?pickFromDeck(true):toRiver();
  press($("#turn"),!river);press($("#river"),river);
  $("#spot").replaceChildren(el("span","","BTN vs BB ・ SRP "+book.stack+"bb"),
    el("span","","フロップ固定　BBチェック → BTN "+index.cb+"% → BBコール"));
  const line=$("#board");
  line.replaceChildren(...index.flop.map(c=>card(c)));
  for (const [i,name] of [[3,"ターン"],[4,"リバー"]]) {
    const c=board[i];
    const b=button(c?"":name,c?()=>pickFromDeck(i===4):toRiver);
    if (c) b.append(card(c));
    b.setAttribute("aria-label",c?name+" "+symbol(c)+"を変更":name+"へ");
    if (i===board.length-1) b.classList.add("active-card");
    line.append(b);
  }
  $("#tags").replaceChildren(...row.flags.map(k=>el("span","tag",types[k])));
  $("#card-note").textContent=row.notes.join("。");
  $("#all").textContent="全"+rows.length+"枚から選ぶ";
  $("#all").onclick=()=>pickFromDeck(river);
  $("#examples").replaceChildren(...reps.map(r=>{
    const c=r.choice.card;
    const b=press(button("",()=>pickCard(c,river)),row.card===c);
    b.append(card(c,true),el("span","",types[r.key]));
    return b;
  }));
  $("#categories").onclick=showCategories;
}

function showBets(i) {
  const {turn,river,index,row,board,example}=ctx;
  const sameTurn=board[3]===example.cards[3];
  const sameRiver=sameTurn && river && board[4]===example.cards[4];
  const normal=sameRiver?regularPath(index,turn,i):sameTurn?index.path:"";
  $("#normal").href="./boards.html#"+index.id+"/"+normal;
  if (river) {
    ctx.path=i;
    lastRiver.set(turn.source+turn.board[3],{card:row.card,path:i});
    history.replaceState(null,"",url(index.id,turn.board[3],row.card,i));
    $("#bets").replaceChildren(betsReport(ctx));
    const tabs=segments(["① 両者チェック","② "+turn.lines[1].size+"%にコール"],i,j=>{
      $("#study-chart > .segments").children[j].click();
    },"ベット表の経路");
    $("#bets .caption").after(tabs);
  } else $("#bets").replaceChildren(betsReport(ctx));
}

function inspectHand(seat,combo) {
  return ()=>{
    $("#hands").replaceChildren(handsReport(ctx,{seat,combo}));
    $("#hands .hand-picker").scrollIntoView({block:"center"});
    $("#hands select").focus({preventScroll:true});
  };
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
    ctx={book,example,index,turn,board,river,rows,row,profiles,priors,reps:representatives(rows),path:+path,jump};
    history.replaceState(null,"",url(index.id,t,r,ctx.path));
    document.title=board.map(symbol).join(" ")+"｜ターン・リバー比較";
    renderDeck();
    $("#comparison").replaceChildren(compareReport(ctx));
    $("#study-chart").replaceChildren(chartReport(ctx,showBets,inspectHand));
    showBets(ctx.path);
    explain();
    $("#hands").replaceChildren(handsReport(ctx));
    $("#quality").replaceChildren(qualityReport(ctx));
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
  $("#stories").hidden=!examples.some(runoutNote);
  $("#stories").onclick=pickStory;
  addEventListener("hashchange",refresh);
  await refresh();
}
init().catch(failure);
