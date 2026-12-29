import {button,el,press} from "./board-ui.js";
import {handTypes,madeBand,madeBands,parseHand,ranks,shapeBands} from "./td-cards.js";
import {defaults,levels,options,seats} from "./td-solver.js";
import {examples} from "./td-study.js";
import {actionName,actionText,bb,pct,stage} from "./td-text.js";
import {actionLabel,handPicker,option,renderHand,tags} from "./td-hand.js";

const $=q=>document.querySelector(q);
let worker,serial=0,timer,toastTimer,result,request,settings={...defaults},mask;
let band=null, page=0, pendingRow;
const screen=$("#screen");
const offline=$("#td-engine");
const source=offline ? URL.createObjectURL(new Blob([offline.textContent],{type:"text/javascript"})) :
  new URL("./td-worker.js",location.href);
if (offline) {
  const link=$("#shareLink");
  link.title="このPC用の局面リンクをコピー";
  link.setAttribute("aria-label",link.title);
}

function notify(text) {
  clearTimeout(toastTimer);
  $("#toast").textContent=text;
  $("#toast").hidden=false;
  toastTimer=setTimeout(()=>$("#toast").hidden=true,2600);
}
function progress(status) {
  const bar=$("#loadingBox progress");
  let label;
  if (status.phase==="deck") {
    label="手札と交換候補を集計中…";
    bar.removeAttribute("value");
  } else if (status.phase==="tail") {
    label="終盤のEVを計算中…";
    bar.value=(status.r-1+status.p/status.max)/2;
  } else {
    label=stage(status.r,false)+"の戦略を計算中　"+status.i+" / "+status.count;
    bar.value=status.i/status.count;
  }
  $("#progressText").textContent=label;
}
function ready() {
  clearTimeout(timer);
  $("#loadingBox").hidden=true;
  screen.removeAttribute("aria-busy");
  screen.inert=false;
  $("#shareLink").disabled=!result;
}
function stop(message) {
  serial++;
  worker?.terminate();
  worker=null;
  ready();
  const problem=$("#problem");
  problem.replaceChildren(el("span","",message),
    button("再計算",()=>solve(request),"text-button"),
    button("配札に戻る",()=>solve({...examples[0],fresh:true}),"text-button"));
  problem.hidden=false;
}
$("#stop").onclick=()=>stop("計算を中止しました。");
function updateHash() {
  const data=new URLSearchParams({line:result.path,level:settings.level,cap:settings.cap});
  if (result.detail) {
    data.set("hand",result.detail.cards.toReversed().join(""));
    data.set("view",result.mode);
    if (result.draw) { data.set("d",result.d); data.set("k",mask); }
    if (result.end==="show") data.set("seat",result.actor);
  }
  history.replaceState(null,"","#"+data);
}
function load() {
  const q=new URLSearchParams(location.hash.slice(1));
  if (!q.has("line")) return solve({...examples[1],fresh:true});
  try {
    const {level,cap}=options({level:q.get("level")??defaults.level,cap:Number(q.get("cap")??defaults.cap)});
    const hand=q.get("hand");
    if (hand) parseHand(hand);
    const k=Number(q.get("k"));
    solve({path:q.get("line"),level,cap,hand,fresh:true,mode:q.get("view"),d:q.has("d") ? Number(q.get("d")) : undefined,
      seat:Number(q.get("seat")),mask:q.has("k") && Number.isInteger(k) && k>=0 && k<32 ? k : undefined});
  } catch (err) {
    request=examples[1];
    stop(err.message);
  }
}

function solve(params) {
  const id=++serial;
  request={...settings,...params};
  if (!worker) {
    request.onlyHand=false;
    // Chrome does not load module workers from an opaque file: origin.
    // The single-file build already includes the entire worker as an IIFE.
    worker=new Worker(source,{type:offline ? "classic" : "module"});
    worker.onerror=e=>stop(e.message || "計算を開始できませんでした。");
    worker.onmessage=({data})=>{
      if (data.id!==serial) return;
      if (data.error) return stop(data.error);
      if (data.status) return progress(data.status);
      receive(data.result);
    };
  }
  $("#problem").hidden=true;
  screen.setAttribute("aria-busy","true");
  screen.inert=true;
  $("#shareLink").disabled=true;
  clearTimeout(timer);
  timer=setTimeout(()=>$("#loadingBox").hidden=false,150);
  worker.postMessage({id,request});
}
function current() {
  return {path:result.path,mode:result.mode,d:result.d,seat:result.actor,
    hand:result.detail?.cards.toReversed().join(""),mask};
}
function receive(data) {
  const previous=result;
  const newView=!!data.rows;
  result=newView ? data : {...result,...data};
  settings={level:request.level,cap:request.cap};
  ready();
  screen.hidden=false;
  const reset=!previous || previous.path!==result.path || previous.mode!==result.mode ||
    previous.actor!==result.actor || previous.d!==result.d;
  if (newView) {
    renderSpot();
    if (!result.end || result.end==="show") rangeControls(reset);
  }
  if (result.detail) {
    if (result.draw) {
      const h=result.detail;
      const main=h.mix.indexOf(Math.max(...h.mix));
      const d=result.mode==="keep" ? result.d : main;
      mask=request.mask ?? h.holds.find(x=>x.used && x.d===d).k;
    }
    if (!result.detail.vs) $("#vs").open=false;
    renderHand(result,mask,pick,changeCount);
    const reveal=request.reveal || request.onlyHand && !request.fromRow;
    if (reveal) clearFilter();
    else if (newView) renderBands();
    if (request.onlyHand && request.fromRow) {
      const rows=$("#rangeList").querySelectorAll("button");
      for (const row of rows) press(row,row.dataset.key===String(result.detail.key));
    } else {
      renderRows(reveal ? "reveal" : "start");
    }
  }
  if (request.showHand) switchPanel(true);
  else if (reset) switchPanel(false);
  if (!request.compare && (!previous || previous.path!==result.path)) window.scrollTo(0,0);
  updateHash();
}

function openHand(hand,fromRow=false) {
  solve({...current(),hand,onlyHand:true,showHand:true,fromRow,mask:undefined});
}
function changeCount(d) {
  if (Number(result.path.at(-1))!==d)
    solve({...current(),path:result.path.slice(0,-1)+d,showHand:true,compare:true});
}
function pick(k) {
  mask=k;
  renderHand(result,k,pick,changeCount);
  updateHash();
}
function switchPanel(hand) {
  $("#columns").classList.toggle("hand-active",hand);
  press($("#showRange"),!hand);
  press($("#showHand"),hand);
  if (!hand) revealSelection();
}
window.addEventListener("resize",revealSelection);
$("#showRange").onclick=()=>switchPanel(false);
$("#showHand").onclick=()=>switchPanel(true);
const openPicker=handPicker(hand=>solve({...current(),hand,d:undefined,mask:undefined,showHand:true,reveal:true}));
$("#change").onclick=()=>openPicker(result.detail.cards);
$("#variants").onchange=e=>{ if (e.target.value) openHand(Number(e.target.value)); };
for (const [i,ex] of examples.entries()) $("#examples").append(option(i,ex.label));
$("#examples").onchange=e=>{
  const ex=examples[e.target.value];
  e.target.value="";
  if (ex) solve({...ex,fresh:true});
};
$("#back").onclick=()=>solve({path:result.path.slice(0,-1)});
$("#shareLink").onclick=async()=>{
  try {
    await navigator.clipboard.writeText(location.href);
    notify(offline ? "このPC用のリンクをコピーしました" : "リンクをコピーしました");
  } catch {
    $("#howTo").replaceChildren(el("p","","この局面のリンク"));
    const input=el("input","link-input");
    input.value=location.href;
    input.readOnly=true;
    $("#howTo").append(input);
    $("#helpTitle").textContent="リンクをコピー";
    $("#helpDialog").showModal();
    input.select();
  }
};

function renderSpot() {
  const {history,path,actor,draw,r,actions,pot,probability,end,status}=result;
  $("#back").disabled=!path;
  const trail=$("#trail");
  trail.replaceChildren();
  if (!path) trail.append(el("span","", "BTN 0.5bb ・ BB 1bb"));
  for (const [i,step] of history.entries()) {
    const prev=history[i-1];
    if (step.draw && !prev?.draw) trail.append(el("span","trail-street",stage(step.r,true)));
    const b=button(actionText(step),()=>solve({path:step.path}));
    b.title="この判断に戻る";
    trail.append(b);
  }
  const phase=end==="show" ? "ショーダウン" : end==="fold" ? "フォールド" : stage(r,draw);
  $("#phase").replaceChildren(el("span","",phase));
  if (!end) $("#phase").append(el("strong","",seats[actor]+(draw ? "の交換枚数" : "のアクション")));
  $("#potSize").textContent="ポット "+pot+"bb";
  const list=$("#actions");
  list.replaceChildren();
  list.classList.toggle("draw",draw);
  if (end==="fold") {
    list.append(el("strong","",seats[1-history.at(-1).actor]+"がポットを獲得"),
      button("配札に戻る",()=>solve({path:"",fresh:true}),"text-button"));
  } else if (end==="show") {
    const buttons=el("div","segments");
    seats.forEach((seat,i)=>buttons.append(press(button(seat,()=>solve({path,seat:i})),actor===i)));
    list.append(buttons,el("strong","",seats[actor]+"の勝ち "+pct(result.wins)),
      el("span","","引き分け "+pct(result.ties)),
      el("span","",seats[1-actor]+"の勝ち "+pct(Math.max(0,1-result.wins-result.ties))));
  } else {
    for (const a of actions) {
      const b=button("",()=>solve({path:path+a.code}),"action");
      b.dataset.action=a.code;
      const label=actionLabel(a,true);
      b.append(label,el("strong","",pct(a.frequency)));
      b.title=seats[actor]+" "+actionName(a,true)+"の先へ";
      list.append(b);
    }
  }
  const rare=history.some(x=>x.frequency<.005);
  $("#warning").hidden=!rare;
  if (rare) $("#warning").textContent="頻度が0.5%未満のアクションを含みます。この先の戦略とEVは不安定です。";
  $("#mobileTabs").hidden=$("#columns").hidden=end==="fold";
  $("#metrics").replaceChildren(el("span","","この経路の到達率 "+pct(probability,2)),
    button("近似計算　"+settings.cap+"ベット上限 ・ "+status.iterations+"回",showSettings,"text-button"));
}

function rangeControls(reset) {
  const {actor,draw,mode,d,r,actions}=result;
  $("#rangeTitle").textContent=seats[actor]+"のレンジ";
  $("#modes").hidden=!r;
  $("#byDraw").textContent=draw?"残すカード":"基本形";
  $("#rangePanel").classList.toggle("made",mode==="made");
  press($("#byDraw"),mode!=="made");
  press($("#byMade"),mode==="made");
  if (!reset) return;
  $("#allShares").checked=false;
  $("#minor").hidden=mode!=="keep";
  band=null;
  $("#filter").value="";
  const group=$("#grouping");
  group.replaceChildren();
  if (mode==="made") {
    group.append(option("","すべての役"));
    for (let i=7;i<=14;i++) group.append(option("h"+i,ranks[i-2]+"ハイ"));
    for (let i=1;i<handTypes.length;i++) group.append(option("t"+i,handTypes[i]));
  } else {
    if (mode==="shape") group.append(option("","全ドロー"));
    for (let i=0;i<6;i++) group.append(option(i,i ? i+"枚交換" : "パット"));
    if (mode==="keep") group.value=d;
  }
  const sort=$("#sorting");
  sort.replaceChildren(option("share","構成比順"),option("rank","ランク順"),
    option("ev",result.end ? "エクイティ順":"EV順"));
  actions.forEach((a,i)=>sort.append(option(i,rateName(a)+"順")));
}
function rateName(a) {
  return actionName(a)+(/^[1-5]$/.test(a.code)?"交換率":"率");
}
$("#byDraw").onclick=()=>solve({...current(),mode:"auto",mask:undefined});
$("#byMade").onclick=()=>solve({...current(),mode:"made"});
function clearFilter() {
  band=null;
  if (result.mode!=="keep") $("#grouping").value="";
  $("#filter").value="";
  renderBands();
}
$("#locateRow").onclick=()=>{ clearFilter(); renderRows("reveal"); };
$("#grouping").onchange=e=>{
  if (result.mode==="keep") solve({...current(),d:Number(e.target.value),hand:undefined,mask:undefined});
  else { band=null; renderBands(); renderRows(); }
};
$("#filter").oninput=()=>renderRows("filter");
$("#sorting").onchange=$("#allShares").onchange=()=>renderRows();

function bandKey(row) {
  if (result.mode==="shape") return Math.min(row.draw,4);
  if (row.type!=null) return madeBand(row.type,row.high);
  return Math.max(0,Math.min(4,ranks.indexOf(row.label[0])-4));
}
function renderBands() {
  const box=$("#bands"), {mode,d,rows}=result;
  box.replaceChildren();
  box.hidden=mode==="keep" && d===5;
  const byRank=mode==="keep" && d>0 && d<5;
  $("#bandTitle").hidden=!byRank;
  if (byRank) $("#bandTitle").textContent="残す"+(5-d)+"枚の最高ランク別";
  if (box.hidden) return;
  const labels=mode==="shape" ? shapeBands : byRank ? ["6以下","7","8","9","T以上"] : madeBands;
  const masses=labels.map(()=>0);
  for (const row of rows) masses[bandKey(row)]+=row.share;
  box.setAttribute("aria-label",byRank ? "残すカードの最高ランク別" : mode==="shape" ? "基本形の交換枚数別" : "役別の構成比");
  for (const [i,label] of labels.entries()) {
    const b=press(button("",()=>{
      if (mode!=="keep") $("#grouping").value="";
      band=band===i ? null : i;
      renderBands();
      renderRows("filter");
    }),band===i);
    b.title=(byRank ? "最高ランクが" : "")+label+"の手を絞り込み";
    b.append(el("span","",label),el("strong","",pct(masses[i])));
    b.disabled=masses[i]===0;
    box.append(b);
  }
}

function matches(row,s,group) {
  if (band!==null && bandKey(row)!==band) return false;
  if (group && result.mode==="made" && group!==(row.type ? "t"+row.type : "h"+row.high)) return false;
  if (group && result.mode==="shape" && row.draw!==Number(group)) return false;
  let label=row.label;
  for (const r of s) {
    if (!label.includes(r)) return false;
    label=label.replace(r,"");
  }
  return true;
}
function mixBar(mix) {
  const bar=el("span","mix-bar");
  let desc=[];
  for (const [i,p] of mix.entries()) {
    const a=result.actions[i], part=el("i");
    part.dataset.action=a.code;
    part.style.width=(p*100)+"%";
    bar.append(part);
    desc.push(actionName(a)+" "+pct(p));
  }
  bar.title=desc.join(" / ");
  bar.setAttribute("aria-label",bar.title);
  return bar;
}
// On narrow screens the hand editor hides the range until the next tab switch.
function revealSelection() {
  if (!pendingRow) return;
  const list=$("#rangeList");
  if (!list.clientHeight) return;
  const hit=pendingRow;
  pendingRow=null;
  if (hit.offsetTop<list.scrollTop || hit.offsetTop+hit.offsetHeight>list.scrollTop+list.clientHeight)
    list.scrollTop=Math.max(0,hit.offsetTop-Math.floor(list.clientHeight/hit.offsetHeight/2)*hit.offsetHeight);
}
function renderRows(move="start") {
  const {mode,draw,d,actions,end,detail}=result;
  const s=$("#filter").value.toUpperCase().replaceAll("10","T").replace(/[\s-]/g,"");
  const group=$("#grouping").value, sort=$("#sorting").value;
  const selected=result.rows.find(row=>row.key===detail.key);
  if (move==="reveal" && selected?.share<.0001) $("#allShares").checked=true;
  let rows=result.rows.filter(row=>matches(row,s,group));
  if (mode==="keep" && !$("#allShares").checked) {
    const visible=rows.filter(row=>row.share>=.0001);
    if (rows.length && !visible.length && (move==="filter" || move==="start" && !s && band===null))
      $("#allShares").checked=true;
    else rows=visible;
  }
  const comparison=Number(sort);
  const fixed=Number.isInteger(comparison) ? comparison : mode==="keep" ? d : -1;
  if (sort==="ev" || Number.isInteger(comparison)) {
    const get=row=>sort==="ev"?row.ev:row.mix[fixed];
    rows.sort((a,b)=>get(b)-get(a));
  } else if (sort==="rank") {
    const order=x=>[...x].reduce((v,r)=>v*16+ranks.indexOf(r)+2,0);
    rows.sort((a,b)=>a.type!=null ? a.key-b.key : order(a.label)-order(b.label));
  }
  const head=$("#rangeHead"), list=$("#rangeList");
  const rowTitle=mode==="made" ? "現在の5枚" : mode==="keep" && d<5 ? "残す"+(5-d)+"枚" : "残すカード";
  const rate=fixed>=0 ? rateName(actions[fixed]) : "最多";
  const cols=end ? [rowTitle,"構成比","エクイティ"] :
    [rowTitle,"構成比",draw?"交換枚数":"アクション",rate,"EV (bb)"];
  $("#rangePanel").classList.toggle("at-show",!!end);
  head.replaceChildren(...cols.map(c=>el("span","",c)));
  if (!end && rate.endsWith("交換率")) {
    head.children[3].replaceChildren(actionName(actions[fixed]),el("wbr"),"交換率");
  } else if (!end && rate.length>4) {
    const cell=head.children[3];
    cell.replaceChildren(el("span","full-rate",rate),el("span","short-rate","頻度"));
    cell.title=rate;
  }
  list.replaceChildren();
  const index=rows.findIndex(r=>r.key===detail.key);
  if (move!=="page") page=move==="reveal" && index>=0 ? Math.floor(index/60) : 0;
  const start=page*60, stop=Math.min(start+60,rows.length);
  for (let j=start;j<stop;j++) {
    const row=rows[j];
    const line=press(button("",()=>openHand(row.top,true),"range-line"),j===index);
    line.dataset.key=row.key;
    const name=tags(row.label);
    if (row.type>=4) name.append(el("small","",handTypes[row.type]));
    line.append(name,el("span","composition",pct(row.share,2)));
    if (end) line.append(el("b","",pct(row.ev)));
    else {
      const i=fixed<0 ? row.mix.indexOf(Math.max(...row.mix)) : fixed;
      const amount=el("span","rate",pct(row.mix[i]));
      if (fixed<0) amount.prepend(el("small","",actionName(actions[i])));
      line.append(mixBar(row.mix),amount,el("b","",bb(row.ev)));
    }
    list.append(line);
  }
  if (!rows.length) list.append(el("p","empty","該当する手札がありません"));
  list.scrollTop=0;
  const count=$("#rowCount");
  const next=delta=>{ page+=delta; renderRows("page"); };
  if (rows.length<=60) count.textContent=rows.length+"件";
  else {
    const prev=button("‹",()=>next(-1)), more=button("›",()=>next(1));
    prev.setAttribute("aria-label","前のページ");
    more.setAttribute("aria-label","次のページ");
    prev.disabled=!start;
    more.disabled=stop===rows.length;
    count.replaceChildren(prev,el("span","", (start+1)+"–"+stop+" / "+rows.length),more);
  }
  $("#locateRow").hidden=!selected;
  pendingRow=move==="reveal" ? list.querySelector('[aria-pressed="true"]') : null;
  revealSelection();
  $("#groupCaption").textContent=mode==="keep" ?
    "構成比は"+(d ? d+"枚交換":"パット")+"を選んだ手の内訳" :
    mode==="shape" ? "基本形はベットなしでの残し方" : "構成比はこの局面のレンジ全体に対する割合";
}

for (const [key,p] of Object.entries(levels))
  $("#level").append(option(key,p.name+" ・ "+p.groups+"グループ / "+p.iterations+"回"));
for (let c=2;c<=4;c++) $("#cap").append(option(c,c+"ベット"));
function showSettings() {
  $("#level").value=settings.level;
  $("#cap").value=settings.cap;
  const box=$("#diagnostics");
  box.replaceChildren();
  if (result) {
    const {gap,groups,nextGroups}=result.status;
    box.append(el("h3","","計算結果"),
      el("p","",nextGroups ? "このラウンドは"+groups+"グループ、次のベットは"+nextGroups+"グループで計算。" :
        "最終ベットは役の強さを7,462通りに分けて計算。"),
      el("p","","ラウンド開始時の最適応答による改善幅は両者合計で"+gap.toFixed(4)+"bb。近似した範囲での値で、実際のゲームとの誤差は含みません。"));
  }
  $("#setupDialog").showModal();
}
$("#settings").onclick=showSettings;
$("#setupForm").onsubmit=e=>{
  e.preventDefault();
  $("#setupDialog").close();
  const cap=Number($("#cap").value), level=$("#level").value;
  const next=result ? current() : examples[1];
  // A lower cap can make a previous raise unavailable. Return to that
  // decision instead of silently substituting a different action.
  const invalid=result?.history.find(a=>a.code==="r" && a.to>cap*(a.r>=2 ? 1 : 2));
  if (invalid) {
    notify("上限を超えるレイズの直前に戻ります");
    solve({path:invalid.path,level,cap});
  } else solve({...next,level,cap});
};
$("#help").onclick=()=>{
  const body=$("#howTo");
  $("#helpTitle").textContent="レンジ表の読み方";
  body.replaceChildren();
  const add=(title,note)=>body.append(el("h3","",title),el("p","",note));
  if (result.draw)
    add("交換を試す","手札のカードや交換の行を押すと、残し方ごとのEVとローの確率を比較できます。画面上部で枚数を押すと、レンジ全体からその枚数を選んだ手で先に進みます。");
  if (result.mode==="keep") {
    add("残すカード","交換枚数を選ぶと、その枚数でどのカードを残すかをランク別に表示します。行を押すと、該当する5枚を確認できます。");
    add("構成比と交換頻度","1枚交換で7532を残す例です。構成比は、1枚引く手のうち7532を残す割合。1枚交換率は、1枚引くなら7532を残す手のうち、実際に1枚引く割合です。");
    add("EV","その枚数を選んだ手の平均EVです。手札の表では残すカードを変えてEVを比較できます。");
  } else {
    if (result.mode==="shape")
      add("基本形","ベットなしで残りのドローを進める場合に、次の交換で残すランクです。実際の交換枚数はベットや相手のドローで変わります。");
    add("構成比","この局面のレンジ全体に占める割合です。手札を絞り込んでも分母は変わりません。");
    if (result.end) add("エクイティ","相手の最終レンジに対する勝率に、引き分け率の半分を加えた値です。上部のBBとBTNで表示する席を選べます。");
    else add("EV","この局面での戦略に従った平均EVです。これまでに出したチップは含みません。");
  }
  if (result.mode!=="made") add("手札の候補","重みの大きい上位50種類と指定中の手を役別に表示します。ほかの5枚やスート違いは「手札を指定」で選べます。");
  if (!result.end) add("色の見方","棒の色は上のアクションと対応し、長さは各アクションの頻度を表します。並び順を変えると指定したアクションの頻度を数字で比較できます。");
  $("#helpDialog").showModal();
};
for (const b of document.querySelectorAll(".dismiss")) b.onclick=()=>b.closest("dialog").close();
window.addEventListener("hashchange",load);
load();
