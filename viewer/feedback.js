import {actionColors, button, card, el, pair, press} from "./board-ui.js";
import {classes, symbol} from "./river-cards.js";
import {loadGroup} from "./board-data.js";
import {color, pct, readJson, seats, seatText} from "./strategy.js";
import {reference} from "./defense.js";
import {feedbackRows} from "./feedback-data.js";

const $=s=>document.querySelector(s);
const mobile=matchMedia("(max-width:760px)");
const content=$("#content"), status=$("#messageBox"), phone=$("#phoneHand");
const stages=["ターンまで","リバーまで"];
const riverLabels=["再解析前","再解析後"];
const riverReport="https://github.com/KawaraTei/np-solver/blob/master/docs/feedback-river.md";
const size=[0,33,75,125];
const btnNames=["Check","33%","75%","125%"];
const bbNames=["Fold","Call","R50%","R100%"];
const summaryColors=actionColors({actions:["Check","Bet","Bet","Bet"].map(move=>({move}))});
function diff(n,k=2) {
  const v=Math.abs(n).toFixed(k);
  return (+v===0?"":n<0?"−":"+")+v;
}
const gain=(n,k=2)=>el("strong",Math.abs(n)<.5/10**k?"":n<0?"loss":"plus",diff(n,k));
const grid=(cls,...children)=>{
  const div=el("div",cls);
  div.append(...children);
  return div;
};
const stat=(name,value)=>grid("stat",el("span","",name),value);
const link=(text,href,cls="")=>{
  const a=el("a",cls,text);
  a.href=href;
  return a;
};
let study, order="mass", current, serial=0;
let lastFlop="flop", lastPre="pre";
const cache=new Map();
function openBoard(b) {
  if (!cache.has(b.file)) {
    if(cache.size>=8) cache.delete(cache.keys().next().value);
    cache.set(b.file,loadGroup(b.file).catch(e=>{cache.delete(b.file);throw e;}));
  }
  return cache.get(b.file);
}
function bands(mix,colors) {
  const bar=el("div","bands");
  bar.setAttribute("aria-hidden","true");
  for (const [i,p] of mix.entries()) if (p>0) {
    const piece=el("span");
    piece.style.flex=p;
    piece.style.background=colors[i];
    bar.append(piece);
  }
  return bar;
}
function comparison(names,colors,labels,rows,selected,format=pct) {
  const box=el("div","mixes");
  const legend=grid("mixHead",el("span"));
  legend.style.setProperty("--columns",names.length);
  for (const [i,name] of names.entries()) {
    const dot=el("i");
    dot.style.background=colors[i];
    legend.append(grid("key",dot,name));
  }
  box.append(legend);
  for (const [i,row] of rows.entries()) {
    const values=grid("mixHead",el("span","armName",labels[i]),...row.map(v=>el("b","",format(v,i))));
    if(i===selected) values.setAttribute("aria-current","true");
    values.style.setProperty("--columns",names.length);
    box.append(values,bands(row,colors));
  }
  return box;
}
function title(text,sub) {
  return grid("sectionTitle",el("h2","",text),el("span","",sub));
}
function tableTitle(column,text) {
  const b=button(text,()=>{
    order=column;
    renderSummary();
    $("#types button[aria-pressed=true]").focus({preventScroll:true});
  });
  if(column!=="mass") b.append(el("span","sortUnit"," EV差"));
  b.append(el("span","sort",order===column?"↓":""));
  b.setAttribute("aria-label",text+(column==="mass"?"":"のEV差")+"が大きい順");
  return press(b,order===column);
}

function boardLink(boards,type) {
  const list=boards.filter(b=>b.type===type);
  const rank=b=>order==="mass"?b.probability:b.gain[order==="btn"?0:1];
  const best=list.sort((a,b)=>rank(b)-rank(a))[0];
  const reply=order==="bb"?1+best.bb.indexOf(Math.max(...best.bb)):0;
  return "#flop/"+best.id+"/"+reply;
}
function renderSummary() {
  const {types,boards,overall:o,preflop:pre}=study;
  const lead=grid("headline",title("フロップのEV差","bb / SRP 100回"),
    grid("figures",...["BTN","BB"].map((s,i)=>stat(s,gain(o.gain[i]*100)))),
    el("p","note","ターンまで → リバーまで。BTNのCBとBBの対応を片方ずつ変更"));
  const summary=grid("resultIntro",lead);
  const mixes=grid("panel aggregate",title("BTNのCB",boards.length+"ボード"),
    comparison(btnNames,summaryColors,stages,o.btn),
    link("ハンド別に見る　›","#"+lastFlop,"more"));
  const secondary=grid("side",mixes);
  if(o.bestAfter) {
    secondary.append(grid("panel aggregate",title("2手目から最適に打つ場合","bb / SRP 100回"),
      grid("figures mini",...["BTN","BB"].map((s,i)=>stat(s,gain(o.bestAfter[i]*100)))),
      el("p","note","同じ相手に対する初手のEV差")));
  }
  const rebuy=grid("panel aggregate",pre.cv?title("プリフロップのEV差","bb / BTNの初手100回"):title("プリフロップの変化","BB"));
  if (pre.cv) {
    const v=pre.cv.integrated.gain;
    rebuy.append(grid("figures mini",stat("BTN",gain(v[1]*100)),stat("BB",gain(v[0]*100))),
      el("p","note","ポストフロップのEV差を100%反映し、別のフロップで検証"));
  }
  const score=pre.observations?.comparison["BTN-BB"];
  if(score) rebuy.append(grid("change",el("span","","BBの公開レンジとの一致率"),
    el("b","",pct(score.base.scores[0])+" → "+pct(score.integrated.scores[0]))));
  rebuy.append(link("反映率を変えて比較","#pre/BB/100/1","more"));
  secondary.append(rebuy);
  if(pre.river) {
    const {profiles,count,observations}=pre.river;
    const line=(label,values)=>grid("change",el("span","",label),
      el("b","",values.map(v=>(v*100).toFixed(2)+"%").join(" → ")));
    const box=grid("panel aggregate",title("リバー再解析",count+"ボード"),
      line("BBのコール率",profiles.BB.map(p=>p.freq[1])));
    if(observations) box.append(line("公開図との一致度（全体）",observations.BB.map(s=>s[0])));
    box.append(link("BBのハンドごとに比較","#pre/BB/river/1","more"));
    secondary.append(box);
  }
  const table=grid("typeGrid",grid("typeHead",
    el("span","","フロップ"),tableTitle("mass","出現率"),el("span","samples","ボード数"),
    el("span","cbet","CB率の差"),tableTitle("btn","BTN"),tableTitle("bb","BB"),el("span")));
  table.id="types";
  const rank=t=>order==="mass"?t.mass:t.gain[order==="btn"?0:1];
  for (const t of types.slice().sort((a,b)=>rank(b)-rank(a))) {
    const index=types.indexOf(t);
    const row=link("",boardLink(boards,index),"typeRow");
    const [,name,suit=""]=t.type.match(/^(.+?)(?:・(ツートーン|レインボー))?$/);
    const share=el("span","occurs",(100*t.mass).toFixed(2)+"%");
    share.style.setProperty("--coverage",100*t.mass/types[0].mass+"%");
    row.append(grid("category",el("b","",name),el("span","",suit)),share,
      el("span","samples",t.sample),el("span","cbet",diff(100*(t.btn[0][0]-t.btn[1][0]),1)+"pt"),
      ...t.gain.map(x=>gain(100*x)),el("span","arrow","›"));
    table.append(row);
  }
  const body=grid("summaryMain",summary,table);
  const note=link("検証レポート ↗","https://github.com/KawaraTei/np-solver/blob/master/docs/feedback.md","more");
  note.target="_blank";
  note.rel="noopener";
  secondary.append(note);
  content.replaceChildren(grid("results",body,secondary));
}

function url(path,arm,hand) {
  return path.join("/")+"/"+arm+"/"+hand;
}
function focusUrl(view) {
  const value=url(view.path,view.arm,view.hand)+(view.combo?"/"+view.combo:"");
  history.replaceState(null,"","#"+value);
  if(view.pre) lastPre=value; else lastFlop=value;
  nav(view.pre?"pre":"flop");
}
function nav(active) {
  const [summary,flop,pre]=document.querySelectorAll("nav a");
  flop.href="#"+lastFlop;
  pre.href="#"+lastPre;
  for (const a of [summary,flop,pre]) {
    if (a.hash.startsWith("#"+active)) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
}
const handDelta=(v,k)=>{
  const rows=v.common.map(arm=>arm.get(k));
  return rows[1].value-rows[0].value;
};
function choose(v,requested) {
  const both=classes.filter(k=>v.common.every(a=>a.has(k)));
  if (both.includes(requested)) return requested;
  return both.reduce((a,b)=>Math.abs(handDelta(v,a))*v.common[1].get(a).weight >=
    Math.abs(handDelta(v,b))*v.common[1].get(b).weight?a:b);
}

function mixCells(view,group) {
  const list=grid("choiceTable");
  if(view.river) {
    list.append(el("h3","evScope","3席のプリフロップを解き直した場合"),
      grid("choiceHead",el("span","","EV (bb)"),...riverLabels.map(label=>el("span","",label))));
  } else {
    const labels=view.pre?["反映前EV","再計算後EV"]:["リバーまでのEV"];
    list.append(grid("choiceHead",el("span","","選択肢"),...labels.map(n=>el("span","",n+" (bb)"))));
  }
  for(const [i,name] of view.names.entries()) {
    const dot=el("i");
    dot.style.background=view.colors[i];
    const values=(view.pre?group:group.slice(1)).map(g=>el("b","",g.ev[i].toFixed(3)));
    const label=grid("key",dot,name);
    if (!["Fold","Check"].includes(name)) {
      const call=name==="Call";
      label.append(el("small","",(call?"+":"")+(+(view.to[i]-(call && view.pre?1:0)).toFixed(2))+"bb"));
    }
    list.append(grid("choice",label,...values));
  }
  return list;
}
function inspect(view,target) {
  const groups=view.common.map(m=>m.get(view.hand));
  const choices=view.strategies.map(m=>m.get(view.hand));
  let selected=null;
  const focus=el("div","holding");
  const comboRows=el("div","comboRows");
  function show(i,clicked=false) {
    selected=selected===i?null:i;
    const rows=selected==null?groups:groups.map(g=>g.mixes[selected]);
    view.combo=selected==null?null:rows[1].combo.name;
    if(clicked) focusUrl(view);
    const mix=(selected==null?choices:rows).map(g=>g.mix);
    const total=g=>g.value??g.mix.reduce((s,p,j)=>s+p*g.ev[j],0);
    const subject=selected==null?view.hand:grid("suits",...pair(rows[1].combo));
    const heading=grid("holdingHead",subject);
    if (!view.pre) heading.append(el("span","","EV差"),gain(total(rows[1])-total(rows[0]),3),"bb");
    if(view.river) heading.append(el("span","",(view.path[1]==="BB"?"コール":"オープン")+"率の差"),
      el("b","",diff(100*(mix[1][1]-mix[0][1]),1)+"pt"));
    focus.replaceChildren(heading,comparison(view.names,view.colors,view.labels,mix,view.river?view.arm:null),mixCells(view,rows));
    [...comboRows.querySelectorAll("button")].forEach((b,j)=>press(b,selected===j));
  }
  if (!view.pre) {
    comboRows.append(grid("comboKey",el("span","","コンボ"),el("span","","ターンまで"),el("span","","リバーまで"),el("span","","EV差 (bb)")));
    for(const [i,r] of groups[1].mixes.entries()) {
      const b=button("",()=>show(i,true),"suitRow");
      const m=groups.map(g=>g.mixes[i].mix);
      const d=r.ev.reduce((s,e,k)=>s+e*(m[1][k]-m[0][k]),0);
      b.append(grid("suits",...pair(r.combo)),...m.map(p=>bands(p,view.colors)),gain(d,3));
      comboRows.append(b);
    }
  }
  const initial=view.pre?-1:groups[1].mixes.findIndex(r=>r.combo.name===view.combo);
  show(initial<0?null:initial);
  target.replaceChildren(focus,comboRows);
  if(view.boundary) {
    const bb=view.path[1]==="BB";
    const hand=classes.indexOf(view.hand);
    target.append(grid("fixed",view.river?el("h3","evScope","3席とも「100bb詳細」の戦略に固定した場合"):
      el("span","","相手とその後の打ち方を変えない場合"),
      grid("change",el("span","",(bb?"Call":"Open")+" EV (bb)"),
        el("b","",view.boundary.map(v=>v[hand].toFixed(3)).join(" → ")))));
  }
}
function matrix(view) {
  const host=el("div","strategy");
  const heading=el("div","matrixHeading");
  const pick=view.ratePicker??el("div","segments");
  const handLabel=button("",()=>showHand(view.hand,true),"handButton");
  const actions=el("div","totalAction");
  const detail=el("div","inspect");
  const cells=el("div","matrix");
  const cards=new Map();
  const shortcuts=new Map();
  function toggle() {
    const group=grid("segments riverArms");
    for(const [j,label] of view.labels.entries()) {
      const b=button(label,()=>{
        update(j);
        $("#handSpot").querySelector("[aria-pressed=true]").focus({preventScroll:true});
      });
      b.type="button";
      group.append(press(b,j===view.arm));
    }
    group.setAttribute("aria-label","リバー再解析");
    group.setAttribute("role","group");
    return group;
  }
  function showHand(h,popup) {
    if(cards.has(view.hand)) press(cards.get(view.hand),false);
    if(view.hand!==h) view.combo=null;
    view.hand=h;
    press(cards.get(h),true);
    handLabel.textContent=view.pre?h:h+"　›";
    handLabel.setAttribute("aria-label",h+"の内訳");
    for(const [key,b] of shortcuts) press(b,key===h);
    if(host.isConnected) for (const a of content.querySelectorAll(".decision a,.boardRow")) {
      const parts=a.hash.split("/");
      parts.splice(-2,2,view.arm,h);
      a.hash=parts.join("/");
    }
    inspect(view,detail);
    focusUrl(view);
    if((popup || phone.open) && mobile.matches) {
      const spot=view.pre?view.caption:grid("suits",...view.b.cards.map(c=>card(c,true)));
      const move=view.pre?(view.path[1]==="BB"?"vs BTN 2.5bb":"2.5bb"):
        view.index?"BB vs "+size[view.index]+"% ("+view.to[1]+"bb)":"BTN CB";
      if(view.river) $("#handSpot").replaceChildren(el("b","",view.path[1]),toggle());
      else $("#handSpot").replaceChildren(spot,el("b","",move));
      inspect(view,$("#handContent"));
      if(!phone.open) phone.showModal();
    }
  }
  function update(i) {
    view.arm=i;
    if(!view.ratePicker) [...pick.children].forEach((b,j)=>press(b,i===j));
    const freq=view.freq[i];
    const ds=grid("legend");
    for(const [k,name] of view.names.entries()) {
      const dot=el("i");
      dot.style.background=view.colors[k];
      ds.append(grid("key",dot,name,el("b","",pct(freq[k]))));
    }
    actions.replaceChildren(ds,bands(freq,view.colors));
    for(const [name,b] of cards) {
      const group=view.strategies[i].get(name);
      b.disabled=!group;
      b.replaceChildren(el("span","",name));
      if(!group) continue;
      b.prepend(bands(group.mix,view.colors));
      const line=name+"　"+view.names.map((n,j)=>n+" "+pct(group.mix[j])).join("　");
      b.title=line;
      b.setAttribute("aria-label",line);
    }
    showHand(view.hand,view.popup);
    view.popup=false;
  }
  for(const name of classes) {
    const b=button("",()=>showHand(name,true));
    cards.set(name,b);
    cells.append(b);
  }
  if(!view.ratePicker) for(const [i,label] of view.labels.entries()) pick.append(button(label,()=>update(i)));
  heading.append(view.mode??el("h2","",view.pre?"EV差の反映率":view.caption),pick,handLabel);
  host.append(heading,actions,cells);
  if(view.river) {
    const changes=view.changes.slice(0,5);
    const label=(view.path[1]==="BB"?"コール":"オープン")+"率の変化";
    const highlights=grid("riverHands",title(label,"差の大きい順 · pt"));
    for(const {hand,delta} of changes) {
      const b=button("",()=>showHand(hand,true));
      b.append(el("b","",hand),el("span","",diff(100*delta,1)));
      shortcuts.set(hand,b);
      highlights.append(b);
    }
    view.highlights=highlights;
  }
  update(view.arm);
  return [host,detail];
}
function lineup(selections,selected,href,cls) {
  const nav=el("div",cls);
  for(const [j,name] of selections.entries()) {
    const a=link(name,href(j));
    if (selected===j) a.setAttribute("aria-current","true");
    nav.append(a);
  }
  return nav;
}

function rangeSelector(view) {
  const {b,index}=view;
  const {boards,types}=study;
  const list=el("div","boardList");
  const change=next=>url(["flop",next.id,index],view.arm,view.hand);
  const typesEl=el("select");
  typesEl.setAttribute("aria-label","フロップの種類");
  for (const [i,t] of types.entries()) typesEl.add(new Option(t.type+"　"+pct(t.mass),i,false,i===b.type));
  typesEl.onchange=()=>{location.hash=change(boards.find(board=>board.type===+typesEl.value));};
  const all=boards.filter(board=>board.type===b.type);
  const options=el("select");
  options.setAttribute("aria-label","フロップを選択");
  options.onchange=()=>{location.hash=change(all[options.selectedIndex]);};
  list.append(grid("boardHead",el("span","","EV差 / 100回"),el("span","","BTN"),el("span","","BB")));
  for (const board of all) {
    const a=link("","#"+change(board),"boardRow");
    options.add(new Option(board.cards.map(symbol).join(" "),board.id,false,b===board));
    if(board===b) a.setAttribute("aria-current","true");
    a.append(grid("suits",...board.cards.map(c=>card(c,true))),...board.gain.map(x=>gain(100*x)));
    list.append(a);
  }
  return grid("boardShelf",grid("selectBoard",typesEl,options),list);
}

function renderBoard(view) {
  const {b,arm,index,hand}=view;
  const side=rangeSelector(view);
  const pot=5.5+(index?view.to[1]:0);
  const path=grid("flopLine",grid("cards",...b.cards.map(c=>card(c))),
    grid("deal",+pot.toFixed(2)+"bb",el("small","",index?"X-B"+size[index]:"BB Check")),
    lineup(["BTN CB","BB vs 33%","BB vs 75%","BB vs 125%"],index,
      j=>"#"+url(["flop",b.id,j],arm,hand),"decision"));
  const [center,detail]=matrix(view);
  const foot=grid("panel aggregate",title("全レンジ","フロップ"),
    comparison(view.names,view.colors,view.labels,view.freq));
  if(index) foot.append(grid("change",el("span","","BTNの"+size[index]+"% CB"),
    el("b","",b.btn.map(p=>pct(p[index])).join(" → "))));
  const info=grid("detail",foot,detail);
  const rank=[...view.common[1].values()].map(g=>({name:g.name,delta:handDelta(view,g.name),weight:g.weight}))
    .sort((a,b)=>Math.abs(b.delta)*b.weight-Math.abs(a.delta)*a.weight);
  const hands=grid("highlights",el("span","","EV差への寄与が大きい手"));
  for(const g of rank.slice(0,5)) hands.append(button(g.name,()=>
    center.querySelectorAll(".matrix button")[classes.indexOf(g.name)].click()));
  center.append(hands);
  const shell=grid("review",side,grid("boardCenter",path,center),info);
  content.replaceChildren(shell);
  const active=side.querySelector(".boardRow[aria-current]");
  const list=side.querySelector(".boardList");
  list.scrollTop=active.offsetTop-list.clientHeight/2;
}
async function flop(board,index,arm,hand,combo,ticket) {
  const b=study.boards.find(o=>o.id===board)??study.boards[0];
  index=[0,1,2,3].includes(+index)?+index:0;
  const data=await openBoard(b);
  if(ticket!==serial) return;
  if(data.id!==b.id) throw Error("ボードが一致しません。");
  const decoded=feedbackRows(data,index);
  const {node}=decoded;
  current={b,index,arm,path:["flop",b.id,index],...decoded,caption:index?"BBの対応":"BTNのCB",
    names:index?bbNames:btnNames,to:node.actions.map(a=>a.to),labels:stages,
    colors:actionColors(node),freq:node.freq};
  current.hand=choose(current,hand);
  current.combo=combo;
  current.popup=hand===current.hand && (ticket===1 || !!combo);
  renderBoard(current);
}
function verification(pre,seat,rates,selected) {
  const bb=seat==="BB", actor=bb?0:1;
  const scores=pre.observations?.comparison[bb?"BTN-BB":"BTN"];
  const box=grid("panel aggregate",title(seat+"の検証結果",scores?"公開レンジとの一致率は推定":"4分割"));
  const table=el("table","rates");
  const head=table.createTHead().insertRow();
  for (const label of ["反映率",...(scores?["一致率"]:[]),"EV差","EV誤差"]) {
    const th=el("th","",label);
    th.scope="col";
    head.append(th);
  }
  const body=table.createTBody();
  for (const [key,percent] of [["base",0],...rates]) {
    const row=body.insertRow();
    const name=el("th","",percent?percent+"%":"反映前");
    name.scope="row";
    row.append(name);
    if (selected===key) row.setAttribute("aria-current","true");
    if (scores) row.insertCell().textContent=(100*scores[key].scores[0]).toFixed(2)+"%";
    const trial=pre.cv[key];
    row.insertCell().append(gain(100*trial.gain[actor],3));
    row.insertCell().textContent=trial.rmse[actor].toFixed(3);
  }
  box.append(table,el("p","note","EV差は別のフロップで検証（bb / BTNの初手100回）。EV誤差は1ハンドあたりのbb。"));
  if (scores) box.append(grid("change",link("公開レンジ ↗",pre.observations.source.url),
    link("一致率とEV差の分析 ↗","https://github.com/KawaraTei/np-solver/blob/master/docs/feedback-preflop.md")));
  return box;
}
function riverSummary(view,study,seat) {
  const bb=seat==="BB";
  const rows=view.freq.map(([fold,call,raise,jam])=>bb?[fold,call,raise+jam]:[fold,call]);
  const labels=[...riverLabels];
  if(bb) {
    const {Fold,Call,ThreeBet}=reference.shares;
    labels.push("公開値");
    rows.push([Fold,Call,ThreeBet]);
  }
  const frequency=(v,i)=>i<2?(100*v).toFixed(2)+"%":pct(v);
  const box=grid("panel aggregate riverSummary",title("全レンジ","1,326コンボ"),
    comparison(view.names.slice(0,rows[0].length),view.colors,labels,rows,null,frequency));
  if(bb) box.append(link("GTO Wizardの公開値",reference.url,"external"));
  const scores=study.observations?.[seat];
  if(scores) {
    const table=el("table","rates");
    const head=table.createTHead().insertRow();
    for(const name of ["",...riverLabels,"差 (pt)"]) {
      const th=el("th","",name);
      th.scope="col";
      head.append(th);
    }
    const body=table.createTBody();
    const actions=bb?[["コール",2],["3ベット",3]]:[["オープン",3]];
    for(const [name,k] of [["全体",0],...actions]) {
      const row=body.insertRow();
      const th=el("th","",name);
      th.scope="row";
      row.append(th);
      for(const s of scores) row.insertCell().textContent=(100*s[k]).toFixed(2)+"%";
      row.insertCell().append(gain(100*(scores[1][k]-scores[0][k])));
    }
    box.append(title("公開図との一致度","推定"),table,link("比較した公開図",study.observations.source.url,"external"));
  }
  box.append(link("リバー再解析の結果と手順",riverReport,"more"));
  return box;
}

function preflop(seat,amount,arm,hand) {
  const pre=study.preflop;
  const bb=seat!=="BTN";
  seat=bb?"BB":"BTN";
  const river=!!pre.river && (amount==="river" || !amount);
  const rates=Object.entries(pre.fractions).map(([name,v])=>[name,v*100]);
  const [model,rate]=rates.find(([,v])=>v===+amount)??rates.at(-1);
  const option=river?"river":rate;
  const p=river?pre.river.profiles[seat]:[pre.profiles.base[seat],pre.profiles[model][seat]];
  const sourceNames=river?riverLabels:["反映前",rate+"%反映"];
  const strategies=p.map(a=>new Map(classes.map((h,i)=>{
    const mix=a.mix.map(c=>c[i]),ev=a.ev.map(c=>c[i]);
    return [h,{mix,ev,weight:1,value:ev.reduce((s,x,k)=>s+x*mix[k],0)}];
  })));
  const colors=p[0].moves.map(move=>color({move}));
  const names=bb?["Fold","Call","3bet","All-in"]:["Fold","Open"];
  const changes=river?classes.map((h,i)=>({hand:h,delta:p[1].mix[1][i]-p[0].mix[1][i]}))
    .sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)):null;
  const fixed=pre.boundary?.[bb?"bbCall":"btnOpen"];
  current={pre:true,path:["pre",seat,option],river,strategies,common:strategies,arm,changes,
    boundary:river?pre.river.boundary[seat]:fixed&&[fixed.base,fixed[model]],
    hand:classes.includes(hand)?hand:river?changes[0].hand:"A5s",names,colors,to:p[0].to,labels:sourceNames,
    caption:bb?"BBの対応":"BTNの初手",freq:p.map(a=>a.freq),popup:serial===1 && classes.includes(hand)};
  const choices=lineup(["BTN オープン","BB vs 2.5bb"],+bb,
    i=>"#"+url(["pre",i?"BB":"BTN",option],arm,current.hand),"decision");
  const h1=grid("preLine",choices,el("span","path",bb?"BTN 2.5bb → SB Fold":seats.slice(0,seats.indexOf("BTN")).map(seatText).join("・")+" Fold"));
  if(pre.river) {
    const mode=el("select");
    mode.setAttribute("aria-label","比較する条件");
    mode.add(new Option("リバー再解析","river",false,river));
    mode.add(new Option("EV差の反映率",rates.at(-1)[1],false,!river));
    mode.onchange=()=>{location.hash=url(["pre",seat,mode.value],current.arm,current.hand);};
    current.mode=grid("preMode",mode);
  }
  if(river) {
    const [center,detail]=matrix(current);
    content.replaceChildren(grid("review pf riverReview",riverSummary(current,pre.river,seat),
      grid("boardCenter",h1,center),grid("detail",detail,current.highlights)));
    return;
  }
  const slider=grid("segments ratePicker");
  slider.setAttribute("role","group");
  slider.setAttribute("aria-label","ポストフロップのEV差を反映する割合");
  slider.append(press(button("反映前",()=>{
    location.hash=url(["pre",seat,rate],0,current.hand);
  }),arm===0));
  for (const [,v] of rates) slider.append(press(button(v+"%",()=>{
    location.hash=url(["pre",seat,v],1,current.hand);
  }),arm===1 && v===rate));
  current.ratePicker=slider;
  const [center,detail]=matrix(current);
  const first=grid("panel aggregate",title("全レンジ","1,326コンボ"),
    comparison(names,colors,sourceNames,current.freq));
  if(bb) {
    const {shares:s}=reference;
    first.append(link("GTO Wizardの集計 ↗",reference.url,"external"),comparison(names.slice(0,3),colors,["公開値"],[[s.Fold,s.Call,s.ThreeBet]]));
  }
  first.append(verification(pre,seat,rates,arm?model:"base"));
  content.replaceChildren(grid("review pf",first,grid("boardCenter",h1,center),grid("detail",detail)));
}

async function render() {
  const ticket=++serial;
  const [tab,a,b,c,d,e]=location.hash.slice(1).split("/");
  if(phone.open) phone.close();
  status.hidden=true;
  nav(tab==="flop"||tab==="pre"?tab:"summary");
  try {
    if(tab==="flop") {
      status.textContent="アクション表を読み込んでいます…";
      status.hidden=cache.has(study.boards.find(x=>x.id===a)?.file);
      await flop(a,b,c==="0"?0:1,d,e,ticket);
    } else if(tab==="pre") preflop(a,b,c==="0"?0:1,d);
    else renderSummary();
    if(ticket!==serial) return;
    status.hidden=true;
    window.scrollTo(0,0);
  } catch(e) {
    if(ticket===serial) error(e);
  }
}

function error(e) {
  content.replaceChildren();
  status.hidden=false;
  status.replaceChildren(el("p","",e.message),button("再読み込み",()=>location.reload(),"more"));
}

function conditions() {
  const paragraphs=[
    ["BTN vs BB · NL50 100bb","BTN 2.5bb → SB Fold → BB Call。ポット5.5bb、残り97.5bb。レーキ5%、上限4bb。"],
    ["フロップの出現率","全22,100通りを、スートの入れ替えで同じになる1,755通りに整理。両レンジとカードの重なりを考慮。ペア、モノトーン、ストレート可能、その他の順で分類。"],
    ["先読みの範囲","BBチェック後のCBは33・75・125%。レイズはコール後のポットの50・100%。ターンとリバーのベットは75%。「ターンまで」はリバーのカードを配った後、そのままショーダウン。"],
    ["フロップのEV差","相手の戦略とその後の打ち方はリバーまで読んだ場合と同じです。自分の最初の判断だけを変えて、シングルレイズポット100回あたりのEVを比べます。ハンド別の差はその判断1回あたりです。表の下には、EV差の絶対値にハンドの出現率を掛けた上位5つを表示します。"],
    ["2手目からの最適化","初手を固定し、その後は相手の戦略に対して最もEVの高いアクションを選んで比較します。"],
    ["EV差の反映率","BBがコールした後のEVを、元の値からリバーまでの計算結果にどれだけ近づけるかを選びます。25%なら差の4分の1を加えて、BTN・SB・BBの戦略を解き直します。"],
    ["プリフロップの検証","リバーまで解いたボードを4組に分け、3組で更新した戦略を残りの1組で評価します。EV差はBTNまで全員がフォールドした100回あたりです。EV誤差はBBコール後の各ハンドの予測誤差を、コンボ数で重み付けして二乗平均平方根で表したものです。"],
    ["公開図との一致度","各ハンドでアクションごとに低い方の頻度を足し、全1,326コンボで平均した値が全体の一致率です。コール欄は両レンジに共通するコール数を、両者の平均コール数で割った値です。3ベットも同じ計算で、オールインを含めます。図から推定した頻度とGTO Wizardの公開値にはわずかな差があります。"]
  ];
  if(study?.preflop.river) {
    const {count}=study.preflop.river;
    paragraphs.splice(1,0,["リバー再解析","EV差を100%反映した後の両レンジで、"+study.boards.length+"ボードをターンまで解き直しました。再解析前は元のリバーの評価を使い、再解析後はそのうち"+count+"ボードでリバーの評価も更新しています。どちらも3席のプリフロップを解き直した結果です。"]);
  }
  $("#conditions").replaceChildren(...paragraphs.map(([head,text])=>grid("",el("h3","",head),el("p","",text))));
}
$("#method").onclick=()=>{
  conditions();
  $("#terms").showModal();
};
try {
  const book=await readJson("./data/boards.json");
  if(!book.feedback) throw Error("先読みの集計が見つかりません。");
  study=await loadGroup(book.feedback.file);
  if(study.version!==1 || study.source!==book.source || book.feedback.count!==study.boards.length)
    throw Error("ボード集と分析結果が一致しません。");
  $("#studyNav").hidden=false;
  window.addEventListener("hashchange",render);
  await render();
} catch(e) { error(e); }
