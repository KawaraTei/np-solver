import { bb, pct, readJson } from "./strategy.js";
import { cards, classes, combos, symbol } from "./river-cards.js";
import { comparedBet, decodeRows, follow, handRows, label, loadGroup, players, streets, rareReach } from "./board-data.js";
import { inspector } from "./board-inspector.js";
import { horizonPanel } from "./board-compare.js";
import { reading } from "./board-notes.js";
import { experiments } from "./board-horizon.js";
import { costPanel, costTitle, costTitleShort } from "./board-cost.js";
import { handImport } from "./board-import.js";
import { el,button,press,card,pair } from "./board-ui.js";
import { openEquity } from "./equity-chart.js";

const $ = s => document.querySelector(s);
const dialog = $("dialog"), cache = new Map();
const dialogCopy=$("#copyLink").cloneNode(true);
const copiedTimers=new Map();
dialogCopy.id="dialogCopy";
dialogCopy.hidden=true;
dialogCopy.setAttribute("aria-label","比較へのリンクをコピー");
dialogCopy.querySelector("span").setAttribute("role","status");
$("#close").before(dialogCopy);
const sizeColors = ["#c16539","#bc4151","#ac397e","#824da3"];
const suitMap = new Map(combos.map(c=>[c.name,c]));
const preferred = new Map();
let book, example, moves, state, rows, selected, suit, colors, importer;
let valueMode=false, byHand=false, request=0;
function modal(title,...content) {
  dialogCopy.hidden=true;
  dialogCopy.classList.remove("copied");
  $("#dialogURL")?.remove();
  $("#dialogTitle").textContent=title;
  $("#body").replaceChildren(...content);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop=0;
}
$("#close").onclick=()=>dialog.close();
dialog.onclick=e=>{ if (e.target===dialog && (e.clientX<dialog.getBoundingClientRect().left ||
  e.clientX>dialog.getBoundingClientRect().right || e.clientY<dialog.getBoundingClientRect().top ||
  e.clientY>dialog.getBoundingClientRect().bottom)) dialog.close(); };

function route(id, path, pick="") { return "#"+id+"/"+path.join("")+(pick ? "/"+pick : ""); }
function go(path,id=example.id,pick="") {
  if (dialog.open) dialog.close();
  const hash = route(id,path,pick);
  if (hash !== location.hash) location.hash=hash;
  else refresh();
}
function recall(requested) {
  if (state.end) return;
  const pick = suit?.combo.name || selected.name;
  const note=$("#pickNote");
  note.hidden=!requested || pick===requested;
  if (!note.hidden) note.textContent="リンクの手札はこの判断に残っていません。"+selected.name+"を選択しました。";
  preferred.set(state.node.actor,pick);
  history.replaceState(null,"",route(example.id,moves,pick));
  if (state.depth===2)
    $("#editRiver").href="./river.html#boards/"+example.id+"/"+moves.join("")+"/"+pick;
}
function read(name) {
  if (!cache.has(name)) {
    if (cache.size>=6) cache.delete(cache.keys().next().value);
    cache.set(name,loadGroup(name).catch(err=>{cache.delete(name); throw err;}));
  }
  return cache.get(name);
}
function failure(error) {
  console.error(error);
  $("#study").hidden=$("#wait").hidden=true;
  const block=$("#failure");
  block.hidden=false;
  block.replaceChildren(el("p","","ボードを開けませんでした。"+error.message),
    button("再読み込み",()=>location.reload()),book ? button("最初のボード",()=>go([],book.boards[0].id)) : "");
}
async function refresh() {
  const token=++request;
  $("#failure").hidden=true;
  if (dialog.open) dialog.close();
  const study=$("#study");
  study.inert=true;
  study.setAttribute("aria-busy","true");
  const wait=setTimeout(()=>{ $("#wait").hidden=false; },160);
  try {
    const [id,section="",arg="",...detail] = location.hash.slice(1).split("/");
    const compare=experiments.find(e=>e.route===section);
    const cost=section==="cost";
    const equity=section==="equity";
    const [path,pick]=equity?[arg,detail[0]]:compare||cost?["",""]:[section,arg];
    const chosen=id && id!=="import" ? book.boards.find(b=>b.id===id) : book.boards[0];
    if (compare && !chosen?.[compare.file]) throw Error("このボードには先読みの比較表がありません。");
    if (!chosen || !/^[0-7]{0,15}$/.test(path)) throw Error("リンク先のボードや手順を確認してください。");
    const steps=[...path].map(Number);
    const result=await follow(chosen,steps,read);
    if (token!==request) return;
    example=chosen;
    moves=steps;
    state=result;
    if (!state.street.board.every((c,i)=>example.cards[i]===c)) throw Error("カードが一致しません。");
    render(pick);
    $("#wait").hidden=true;
    study.hidden=study.inert=false;
    study.setAttribute("aria-busy","false");
    window.scrollTo(0,0);
    if (id==="import") importer.open();
    if (compare) openComparison(Number(arg),detail.join("/"),compare);
    if (cost) openCosts(arg,detail[0]==="all",detail);
    if (equity && !state.end) showEquity();
  } catch (err) { if(token===request) failure(err); }
  finally { clearTimeout(wait); }
}

function list(compare) {
  const table=el("div",compare?"book-list rates":"book-list");
  if (compare) {
    const head=el("div","book-line book-header");
    head.append(el("span","","フロップ"),el("span","",compare.vsCbet?"CB計":"先打ち計"),
      el("span","",compare.pct==null?"最多額・率":compare.pct+"%分"),
      ...book.menu.raisePot.map(p=>el("span","","R"+p+"%")));
    table.append(head);
  }
  for (const b of book.boards) {
    const line=button("",()=>go([],b.id),"book-line");
    if (b.id===example.id) line.setAttribute("aria-current","true");
    const hand=el("span","sample");
    hand.append(...b.cards.slice(0,compare?3:5).map(c=>card(c,true)));
    const name=el("span","book-title");
    const title=el("span","",b.type);
    if (compare) title.replaceChildren(...b.type.split("・").map(t=>el("span","",t)));
    name.append(title,hand);
    const stat=b.flop;
    const cb=1-stat.ip.find(a=>a.move==="Check").frequency;
    line.append(name);
    if (compare) {
      const reply=comparedBet(stat,compare.vsCbet,compare.pct);
      const bet = compare.vsCbet ? cb : 1-stat.lead.find(a=>a.move==="Check").frequency;
      const use=el("span","bet-rate");
      if (reply && compare.pct==null) use.append(el("small","",reply.pct+"%ポット"));
      use.append(reply?pct(reply.frequency):"—");
      line.append(el("span","",pct(bet)),use);
      for (const p of book.menu.raisePot) {
        const raise=reply?.actions.find(a=>a.pct===p);
        line.append(el("strong","",raise ? pct(raise.frequency) : "—"));
      }
      if (!reply) line.disabled=true;
      else {
        if (reply.reach<rareReach) name.firstChild.append(el("span","caution"," ※"));
        line.onclick=()=>go(compare.vsCbet ? [stat.lead.findIndex(a=>a.move==="Check"),reply.move] : [reply.move],b.id);
      }
    } else line.append(el("span","cb","CB "+pct(cb)));
    table.append(line);
  }
  return table;
}
function compareBoards() {
  const compare={vsCbet:true,pct:book.menu.bets[0]};
  const options=[...book.menu.bets,null];
  const controls=el("div","compare-controls"), table=el("div"), hint=el("p","secondary");
  const position=el("div","segments small"), size=el("div","segments small");
  controls.append(position,size);
  function update() {
    for (const [i,b] of [...position.children].entries()) press(b,compare.vsCbet===(i===0));
    for (const [i,b] of [...size.children].entries()) press(b,compare.pct===options[i]);
    const who=compare.vsCbet?"BTNのCB計":"BBの先打ち計";
    const actor=compare.vsCbet?"BB":"BTN";
    const amount=compare.pct==null?"各ボードで最も多く打つ額（オールインを除く）":compare.pct+"%ポット";
    hint.textContent=who+"の右は、"+amount+"を打つ頻度です。Rはその額に対する"+actor+"のレイズ率です。行を押すと応答を開きます。";
    table.replaceChildren(list(compare));
    if (table.querySelector(".caution")) hint.append(" ※ 到達率0.1%未満");
  }
  for (const [i,text] of ["BTNのCB","BBの先打ち"].entries())
    position.append(button(text,()=>{compare.vsCbet=i===0;update();}));
  for (const p of options) size.append(button(p==null?"最多額":p+"%",()=>{compare.pct=p;update();}));
  update();
  modal("フロップの頻度",controls,hint,table);
}
function picker() {
  const controls=el("div","board-menu");
  if (!$("#guideList").hidden) controls.append(button($("#guideList").textContent,()=>openGuide(true),"compare-link"));
  controls.append(button($("#compareBoards").textContent+" ›",compareBoards,"compare-link"));
  if (!$("#horizonList").hidden) controls.append(button($("#horizonList").textContent,()=>openComparison(),"compare-link"));
  if (book.costFile) controls.append(button(costTitleShort+" ›",()=>openCosts("",true),"compare-link"));
  modal("ボード一覧",controls,list());
}
function dialogLink() {
  const back=location.hash, title=document.title;
  let last;
  function share(id,move,combo,route) {
    last="#"+id+"/"+route+"/"+move+(combo?"/"+combo:"");
    const flop=book.boards.find(b=>b.id===id).cards.slice(0,3).map(symbol).join("");
    document.title=flop+"｜"+$("#dialogTitle").textContent+"｜NP Solver";
    history.replaceState(null,"",last);
    dialogCopy.classList.remove("copied");
    $("#dialogURL")?.remove();
    dialogCopy.hidden=!dialog.querySelector(".horizon,.equity-panel");
  }
  dialog.addEventListener("close",()=>{
    if (!dialog.open && location.hash===last) {
      document.title=title;
      history.replaceState(null,"",back);
    }
  },{once:true});
  return share;
}
function openCosts(arm="",all=false,detail=[]) {
  costPanel({book,example,dialog,modal,read,card,pair,el,button,press,share:dialogLink()},arm,all,detail)
    .catch(error=>modal(costTitle,el("p","caution",error.message)));
}
function showEquity() {
  const name=suit?.combo.name||selected.name;
  openEquity({state,example,name,read,modal,dialog,select:choice=>go(moves,example.id,choice)});
  dialogLink()(example.id,moves.join(""),name,"equity");
}
$("#equity").onclick=showEquity;
function ordinaryLink(board,combo,cb) {
  // Resolve actions in the destination menu. Its BB can lead and the
  // action indices need not be the same as in the check-only comparison.
  const path=[board.flop.lead.findIndex(a=>a.move==="Check")];
  if (cb!=null) path.push(board.flop.ip.findIndex(a=>a.move==="Bet" && a.pct===cb));
  if (path.includes(-1)) return null;
  const link=el("a","guide-ordinary");
  link.href=route(board.id,path,combo);
  const who=cb==null?"BBチェック後":"BB 対"+cb+"%";
  const title=el("span","",combo?"通常表で同じ2枚を開く ›":"通常表でBBチェック後を開く ›");
  const line=el("small","",combo?who+" · ":"");
  line.append("ターン",card(board.cards[3],true)," リバー",card(board.cards[4],true));
  link.append(title,line,el("small","","オールインも選べる別の計算です。"));
  return link;
}
function openComparison(index=0,hand="",experiment=experiments.findLast(e=>example[e.file]) ??
    experiments.findLast(e=>book.boards.some(b=>b[e.file]))) {
  horizonPanel({book,example,dialog,modal,read,card,pair,el,button,press,ordinaryLink,share:dialogLink()},index,hand,experiment)
    .catch(error=>modal("リバーの先読み比較",el("p","caution",error.message)));
}
$("#horizonList").onclick=$("#horizon").onclick=()=>openComparison();
function openGuide(list) {
  openComparison(0,list?"guide/list":"guide",experiments.find(e=>e.route==="cb"));
}
$("#guideList").onclick=()=>openGuide(true);
$("#boardGuide").onclick=()=>openGuide(false);
for (const id of ["#costList","#cost"]) {
  $(id).textContent=costTitle;
  $(id).onclick=()=>openCosts("",id==="#costList");
}
$("#picker").onclick=picker;
$("#compareBoards").onclick=compareBoards;
$("#copyLink").onclick=dialogCopy.onclick=async({currentTarget:control})=>{
  const url=location.href;
  const caption=control.querySelector("span");
  try {
    await navigator.clipboard.writeText(url);
    if (url!==location.href) return;
    control.classList.add("copied");
    caption.textContent="コピー済";
    clearTimeout(copiedTimers.get(control));
    copiedTimers.set(control,setTimeout(()=>{caption.textContent="リンク";control.classList.remove("copied");},1500));
  } catch {
    if (url!==location.href) return;
    const field=el("input");
    field.readOnly=true;
    field.value=url;
    if (control===dialogCopy) {
      $("#dialogURL")?.remove();
      field.id="dialogURL";
      field.setAttribute("aria-label","比較へのリンク");
      $("#body").before(field);
      dialog.scrollTop=0;
    } else modal("この判断へのリンク",field);
    field.select();
  }
};

function accuracy() {
  const {street:s,depth,node}=state;
  const gap=s.gain[0]+s.gain[1], percent=100*gap/s.pot, goal=book.targetPercent[depth];
  const limit=percent>goal;
  const scope=depth===0 ? "ターンの賭けまで計算。リバーは残り全カードの勝敗で評価。" :
    depth===1 ? "ターン開始時のレンジから、全リバーでの賭けまで再計算。" :
      "ターンの選択を反映したレンジでリバーを再計算。";
  $("#scope").textContent=scope;
  const precision=(v,d)=>v>0 && v<10**-d?"<"+(10**-d).toFixed(d):Math.max(0,v).toFixed(d);
  const rate=precision(percent,3)+"%";
  $("#accuracyLine").replaceChildren(el("strong",limit?"caution":"","改善幅 "+rate),el("span","",
    s.iterations.toLocaleString("ja")+"回"+(limit?" · 反復上限":"")));
  const p=text=>el("p","secondary",text);
  $("#moreInfo").onclick=$("#info").onclick=()=>modal("計算条件と精度",
    el("h3","",streets[depth]+"開始時の計算"),p(scope),
    p("両者の最適応答による改善幅の合計 "+precision(gap,5)+"bb（"+rate+"）。目標 "+goal+
      "%、上限 "+book.iterations[depth].toLocaleString("ja")+"回。"+(limit?"目標に届く前に上限に達しました。":"目標以下です。")),
    ...players.map((seat,i)=>p(seat+"　EV "+s.ev[i].toFixed(3)+"bb ／ 改善幅 "+precision(s.gain[i],5)+"bb")),
    p("このストリート開始から判断までの到達率 "+pct(node.reach)+"。EVはその判断で追加する額を差し引いた値です。"),
    el("h3","","BTN 対 BB · SRP"),
    p("6人卓・NL50・"+bb(book.stack)+"。BTNが"+bb(book.open)+"にオープン、SBフォールド、BBコール。ポット"+
      bb(book.pot)+"、残り"+bb(book.behind)+"。レーキ "+ +(book.rake*100).toFixed(3)+"%、上限"+bb(book.cap)+"。"),
    p("ベットはポットの"+book.menu.bets.join("・")+"%。レイズはコールした後のポットの"+book.menu.raisePot.join("・")+
      "%を上乗せします。オールインも選択でき、再レイズはオールインのみです。金額は0.01bb単位です。"),
    el("h3","","レンジと近似"),
    p("100bb詳細の両レンジを使用し、SBの手札による偏りを省略します。ボードと両者の手札の重複は除外します。"),
    p("各ストリートはそれまでのアクションを掛けたレンジで解き直します。例として選んだ次のカードは、その前の判断に使いません。"),
    p("各席の最大の重みの "+(s.cutoff*100).toLocaleString("ja",{maximumSignificantDigits:3})+"%未満を除外。省いた重みは"+
      players.map((seat,i)=>seat+" "+precision(100*s.removed[i],4)+"%").join("、")+"。"+
      "両者に配れる組では "+precision(s.pairLoss*100,4)+"%（上限 "+ +(book.maxPairLoss*100).toFixed(4)+"%）。"+
      (s.cutoff<book.cutoff?"重複しない手を残すため、この局面では除外の基準を下げています。":"")),
    p("表の頻度は相手のレンジとカードの重複を考慮して集計。極めて軽い組は表から省き、頻度は約1/65,535、EVは0.01bb単位で記録します。改善幅はこの近似の範囲での値です。"));
}

function pathBar() {
  const {trail,depth}=state;
  const path=$("#trail");
  const undo=$("#undoAction");
  undo.disabled=!moves.length;
  undo.onclick=()=>go(moves.slice(0,-1));
  path.replaceChildren();
  for (let d=0;d<=depth;d++) {
    const group=trail.filter(t=>t.depth===d);
    const i=group[0]?.i ?? moves.length;
    const row=el("div","street-line");
    const start=button(streets[d],()=>go(moves.slice(0,i)),"phase");
    start.disabled=i===moves.length;
    row.append(start);
    for (const t of group) {
      const text=players[t.actor]+" "+label(t.action,t,true);
      const control=button(text,()=>go(moves.slice(0,t.i)));
      control.title="この判断に戻る";
      row.append(control);
    }
    if (d===depth && group.length===0 && d<2) {
      const next=button("両者チェックで"+streets[d+1]+"へ ›",()=>go([...moves,0,0]),"skip");
      row.append(next);
    }
    path.append(row);
  }
}

function colorBar(r) {
  let p=0;
  const stops=[];
  for (const [i,x] of r.mix.entries()) {
    if (x>0) stops.push(colors[i]+" "+(p*100)+"% "+((p+x)*100)+"%");
    p+=x;
  }
  return "linear-gradient(270deg,"+stops.join(",")+")";
}
const fixed=x=>Math.abs(x)<.005?"0.00":x.toFixed(2).replace("-","−");
function grid() {
  const top=Math.max(.01,...Array.from(rows.values(),r=>r.value));
  press($("#strategy"),!valueMode);
  press($("#value"),valueMode);
  $("#hands").classList.toggle("numeric",valueMode);
  $("#hands").replaceChildren(...classes.map(name=>{
    const r=rows.get(name);
    const b=button(name,()=>{
      selected=r;
      suit=null;
      byHand=true;
      press($('#hands [aria-pressed="true"]'),false);
      press(b,true);
      details();
      recall();
    });
    b.disabled=!r;
    if (!r) return b;
    press(b,selected===r);
    const intensity=8+92*Math.sqrt(Math.max(0,r.value)/top);
    b.classList.toggle("faint",r.weight<.0001);
    b.style.background=valueMode ? "color-mix(in srgb,var(--empty),var(--profit) "+intensity+"%)" : colorBar(r);
    b.title=name+"　"+r.mix.map((p,i)=>label(state.node.actions[i],state.node,true)+" "+pct(p)).join(" ／ ");
    if(valueMode) {
      const text=Math.abs(r.value)<10 ? fixed(r.value) : r.value.toFixed(Math.abs(r.value)<100?1:0);
      b.append(el("span","",text));
    }
    return b;
  }));
  $("#chartNote").textContent=(valueMode ? "平均EV（bb）" : "色の幅はハンド別の頻度")+
    ($("#hands .faint")?" · 薄い色はレンジの0.01%未満":"");
}
$("#strategy").onclick=()=>{valueMode=false;grid();};
$("#value").onclick=()=>{valueMode=true;grid();};

function details() {
  const node=state.node, r=suit||selected;
  actions();
  $("#hand").textContent=selected.name+" · "+selected.mixes.length+"通り";
  $("#portion").textContent="レンジの"+pct(selected.weight);
  const sleeves=selected.mixes.map(m=>{
    const b=button("",()=>{suit=suit===m?null:m; byHand=true; details(); recall();});
    const bar=el("i");
    bar.style.background=colorBar(m);
    b.append(...pair(m.combo),bar);
    b.title=m.combo.name+"　"+pct(m.weight/selected.weight);
    return press(b,m===suit);
  });
  $("#suitsPanel").replaceChildren(...sleeves);
  const sel=$("#selection");
  sel.replaceChildren();
  if(suit) sel.append(...pair(suit.combo),button("全スート",()=>{suit=null;byHand=true;details();recall();}));
  else sel.append(el("strong","",selected.name+" 全体"));
  const mean=suit ? r.mix.reduce((sum,p,i)=>sum+p*r.ev[i],0) : r.value;
  sel.append(el("span","","EV "+fixed(mean)+"bb"));
  const table=$("#breakdown");
  const head=el("div","break-row break-head");
  head.append(...["アクション","頻度","EV (bb)"].map(t=>el("span","",t)));
  table.replaceChildren(head);
  const highest=Math.max(...r.ev);
  for (const [i,a] of node.actions.entries()) {
    const row=button("",()=>go([...moves,i]),"break-row");
    const name=el("span","",label(a,node));
    row.style.setProperty("--action",colors[i]);
    const freq=el("strong","",pct(r.mix[i]));
    freq.style.setProperty("--portion",100*r.mix[i]+"%");
    row.append(name,freq,el("span",r.ev[i]>=highest-.005?"best":"",fixed(r.ev[i])));
    table.append(row);
  }
  const faint=r.weight<.0001 || state.rare;
  $("#amountNote").textContent=(faint?"到達の少ない組み合わせです。頻度とEVは参考値です。":"")+
    (node.actions.some(a=>a.move==="Raise")?"レイズはコール後のポットに対する割合です。":"");
  $("#amountNote").hidden=!$("#amountNote").textContent;
}
$("#rangeMix").onclick=()=>{byHand=false;actions();};
$("#pickMix").onclick=()=>{byHand=true;actions();};
function actions() {
  const {node}=state;
  let index=0;
  colors=node.actions.map(a=>a.move==="Fold" ? "var(--fold)" :
    a.move==="Check" || a.move==="Call" ? "var(--call)" :
      a.move==="Jam" ? "var(--jam)" : sizeColors[index++]);
  $("#actor").textContent=players[node.actor]+" の判断";
  press($("#rangeMix"),!byHand);
  press($("#pickMix"),byHand).replaceChildren(...(suit?pair(suit.combo):[selected.name]));
  const all=$("#choices");
  const facing=node.facing>node.paid;
  all.style.setProperty("--count",node.actions.length);
  all.replaceChildren(...node.actions.map((a,i)=>{
    const b=button("",()=>go([...moves,i]));
    b.style.setProperty("--action",colors[i]);
    const short=label(a,node,true);
    const amount=a.move==="Call"?"+"+bb(a.to-node.paid):
      a.move==="Check"||a.move==="Fold"?"":(facing?"計":"")+bb(a.to);
    const freq=pct(byHand?(suit||selected).mix[i]:a.frequency);
    b.append(el("span","",short),el("strong","",freq),el("small","",amount));
    const long=label(a,node)+(a.pct?" "+bb(a.to):"");
    b.setAttribute("aria-label",long+"　"+(byHand?$("#pickMix").textContent:"全体")+" "+freq);
    b.title=long;
    return b;
  }));
  $("#raiseRule").hidden=!node.actions.some(a=>a.move==="Raise");
  $("#boardGuide").hidden=state.depth!==0 || !$("#raiseRule").hidden || !reading(example);
  $("#selectionTools").hidden=!node.actions.some(a=>a.move==="Bet" || a.move==="Raise" || a.move==="Jam");
  $("#handsStudy").onclick=()=>inspector({
    state, example, pick:suit?.combo.name || selected.name, colors,
    dialog, modal, read, card, pair, el, button, press,
    select:name=>go(moves,example.id,name),
  });
  const rare=$("#rare");
  rare.hidden=!state.rare;
  if (!rare.hidden) rare.textContent="到達率が0.1%未満の分岐を含みます。頻度とEVは参考値です。";
  all.setAttribute("aria-label",(byHand?$("#pickMix").textContent:"レンジ全体")+(facing?"の応答頻度":"のアクション頻度"));
}
function ending() {
  const {end,street:s,node}=state;
  const folded=end==="Fold";
  const win=1-node.actor;
  const matched=folded?node.paid:state.trail.at(-1).action.to;
  const pot=s.pot+2*matched;
  const title=folded?players[node.actor]+" フォールド":end==="All-in"?"オールイン成立":"ショーダウン";
  const fee=Math.min(book.cap,pot*book.rake);
  const box=$("#end");
  box.replaceChildren(el("h2","",title),
    el("p","secondary","ポット "+bb(pot)+" · レーキ "+bb(fee)),
    el("p","",(folded?players[win]+" の受取額 ":"分配額 ")+bb(pot-fee)));
  if (folded) box.append(el("p","secondary","未コール分 "+bb(node.facing-node.paid)+" は "+players[win]+" に戻ります。"));
  if (!folded && state.depth<2) {
    const future=el("p","secondary","残りのボード例　");
    future.append(...example.cards.slice(s.board.length).map(c=>card(c,true)));
    box.append(future);
  }
  box.append(button("フロップに戻る",()=>go([]),"selector"));
}

function render(pick) {
  const {street:s,node,depth,end}=state;
  const hero=players[node.actor];
  const contest=end==="Fold" ? s.pot+2*node.paid : end ? s.pot+2*state.trail.at(-1).action.to : s.pot+node.paid+node.facing;
  $("#community").replaceChildren(...Array.from({length:5},(_,i)=>
    i<s.board.length?card(s.board[i]):el("span","undealt",i===3?"ターン":"リバー")));
  $("#pot").textContent=bb(contest);
  $("#stackLabel").textContent=end ? "状態" : hero+" 残り";
  $("#left").textContent=end ? "終了" : bb(s.stack-node.paid);
  $("#context").textContent="BTN vs BB · "+bb(book.stack)+" SRP";
  importer.context(example);
  $("#picker span").textContent=example.type;
  $("#picker").setAttribute("aria-label",example.type+"　ボードを選択");
  $("#examples").replaceChildren(list());
  $("#guideList").hidden=!book.boards.some(reading);
  $("#horizonList").hidden=!experiments.some(e=>book.boards.some(b=>b[e.file]));
  $("#horizon").hidden=!experiments.some(e=>example[e.file]) || depth!==0;
  $("#costList").hidden=!book.costFile;
  $("#cost").hidden=!book.costHands?.[example.id] || depth!==0;
  document.title=example.type+"｜"+streets[depth]+" "+(end?"終了":hero)+"｜NP Solver";
  $("#pre").href="./#"+book.stack+"/"+book.opening+"-o-f/A5s";
  pathBar();
  $("#turn").hidden=$("#inspect").hidden=!!end;
  $("#equity").hidden=!!end;
  $("#runouts").hidden=!example.runoutFile;
  const called=depth===2 && example.runoutBetPath && moves.join("").startsWith(example.runoutBetPath);
  $("#runouts").href="./runouts.html#"+example.id+(depth?"/"+s.board.slice(3).join("/"):"")+(called?"/1":"");
  $("#end").hidden=!end;
  $("#editRiver").hidden=depth!==2;
  if (depth===2 && end)
    $("#editRiver").href="./river.html#boards/"+example.id+"/"+moves.slice(0,-1).join("");
  accuracy();
  $("#info").disabled=false;
  if (end) ending();
  else {
    rows=handRows(decodeRows(s,node));
    if (!rows.size) throw Error("この判断まで到達する手札がありません。");
    const name=pick || preferred.get(node.actor);
    selected=rows.get(suitMap.get(name)?.hand??name) ??
      [...rows.values()].sort((a,b)=>b.weight-a.weight)[0];
    suit=selected.mixes.find(r=>r.combo.name===name);
    byHand=!!suit;
    details();
    grid();
    recall(pick);
  }
}
async function init() {
  book=await readJson("./data/boards.json");
  if (book.version!==1 || !book.boards.length) throw Error("ボードのデータを確認してください。");
  importer=handImport({book,dialog,modal,read,card,el,button,back:$("#importBack"),
    go(path,id,pick) {
      preferred.clear();
      valueMode=false;
      go(path,id,pick);
    }
  });
  $("#importHand").onclick=importer.open;
  $("#importHand").disabled=false;
  addEventListener("hashchange",refresh);
  await refresh();
}
init().catch(failure);
