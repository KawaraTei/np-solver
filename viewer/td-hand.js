import {button,card,el,press} from "./board-ui.js";
import {category,combinations,drawCount,handTypes,high,lowScore,madeBands,madeName,names,
  parseHand,ranks,shapeBands} from "./td-cards.js";
import {normalizeCards,symbol} from "./river-cards.js";
import {seats} from "./td-solver.js";
import {actionName,bb,drawName,pct} from "./td-text.js";

const $=q=>document.querySelector(q);
export const option=(value,text)=>new Option(text,String(value));
export function tags(label) {
  const group=el("span","ranks");
  if (!label) group.textContent="なし";
  for (const c of label) group.append(el("span","",c));
  return group;
}
export function actionLabel(a,amount=false) {
  const label=el("span","action-name",actionName(a,amount));
  label.dataset.action=a.code;
  return label;
}
function held(cards,k) {
  return cards.filter((_,i)=>k>>i&1).reverse();
}
function shareLine(label,x) {
  const block=el("div","share-line");
  block.append(el("span","",label),el("strong","",pct(x)));
  return block;
}

// For a one-card draw, show the actual ranks that make a valid low and
// how many suits survive. The totals use the same cumulative thresholds.
function cleanRanks(cards,keep,threshold) {
  const kept=held(cards,keep).map(c=>names.indexOf(c)), counts=new Map();
  for (let i=0;i<52;i++) {
    if (cards.includes(names[i])) continue;
    const value=lowScore([...kept,i]);
    if (!category(value) && high(value)===threshold) {
      const rank=ranks[i>>2];
      counts.set(rank,(counts.get(rank)??0)+1);
    }
  }
  return [...counts].map(([r,n])=>r+"×"+n).join("  ");
}

function drawResult(cards,pick,standard,onPick) {
  const container=$("#drawResult");
  const title=el("div","result-title"), {d,k,ev,low}=pick;
  title.append(el("h3","",d ? d+"枚交換後" : "パット"));
  if (!onPick) title.append(el("span","",d ? "残すカード" : ""),tags(held(cards,k).map(c=>c[0]).join("")));
  else if (!pick.used) {
    const delta=ev-standard.ev;
    title.append(el("span","",bb(ev)+"bb（"+bb(delta)+"）"),
      button("元に戻す",()=>onPick(standard.k),"text-button"));
  } else title.append(el("span","",d ? "次の1回でできるロー" : madeName(lowScore(cards.map(c=>names.indexOf(c))))));
  container.replaceChildren(title);
  if (!pick.used) {
    const compare=held(cards,standard.k).map(symbol).join(" ");
    container.append(el("p","manual-note",compare+" を残した場合とのEV差"));
  }
  if (!d) return;
  const count=combinations[d];
  const hits=el("div","hits");
  low.forEach((x,i)=>{
    const line=el("div","hit"), text=i ? (7+i)+"ハイ以内" : "7ハイ";
    const bar=el("span","gauge"), fill=el("i");
    fill.style.width=(x*100)+"%";
    bar.append(fill);
    const extra=d===1 ? cleanRanks(cards,k,7+i) : "";
    line.append(el("span","",text),el("span","out-ranks",extra && (i ? "＋ " : "")+extra),
      bar,el("span","out-count",Math.round(x*count)+"/"+count),el("b","",pct(x)));
    hits.append(line);
  });
  container.append(hits);
}

function drawComparison(result,k,changeCount,scarce) {
  const rows=$("#vsRows"), {cards,vs}=result.detail;
  const holding=held(cards,k).map(symbol).join(" ");
  const description=holding ? holding+" を残す場合のEV" : "5枚交換のEV";
  const header=el("div","vs-line vs-header");
  for (const title of ["BB","BBの頻度","BTN全体","この5枚","EV (bb)"])
    header.append(el("span","",title));
  rows.replaceChildren(el("p","",description),header);
  const current=Number(result.path.at(-1));
  vs.forEach((row,d)=>{
    const b=press(button("",()=>changeCount(d),"vs-line"),current===d);
    b.append(actionLabel({code:String(d)}),el("span","",pct(row.frequency)));
    for (const mix of [row.range,row.mix]) {
      const p=Math.max(...mix), a=mix.indexOf(p);
      const best=actionLabel({code:String(a)});
      best.append(el("small","",pct(p)));
      b.append(scarce && mix===row.mix ? el("span","","—") : best);
    }
    b.append(el("strong","",bb(row.ev[k])));
    if (row.frequency<.005) b.classList.add("uncommon");
    rows.append(b);
  });
  rows.append(el("p","","BTN全体とこの5枚で最も多い選択を表示。BBの頻度が0.5%未満の行は参考値です。"));
}

function removal(result) {
  const {detail:h,actor,draw}=result, b=h.blockers;
  const box=$("#blockerRows"), seat=seats[1-actor];
  $("#blockers summary").textContent=seat+"のレンジとブロッカー";
  if (!b.mass) {
    box.replaceChildren(el("p","","この5枚と重ならない手が相手のレンジにありません。"));
    return;
  }
  const when=draw && actor===1 ? "の第"+(4-result.r)+"ドロー後" : "";
  box.replaceChildren(el("p","",seat+when+"の手から、"+seats[actor]+"の5枚と重なる組み合わせを除いた場合。戦略とEVは元のレンジで計算します。差は丸める前の値で計算したポイント差です。"));
  function line(...values) {
    const row=el("div","block-line");
    row.append(...values.map(value=>el("span","",value)));
    box.append(row);
  }
  function metric(title,from,to) {
    const diff=(to-from)*100;
    const change=Math.abs(diff)<.05 ? "0.0" : (diff>0?"+":"−")+Math.abs(diff).toFixed(1);
    line(title,pct(from),pct(to),change);
  }
  function section(heading,labels,before,after) {
    line(heading,"元の割合","重複を除外","差 (pt)");
    box.lastChild.classList.add("block-head");
    labels.forEach((label,i)=>metric(label,before[i],after[i]));
  }
  section("現在の役",madeBands,b.before,b.after);
  if (b.shape) section("基本形",shapeBands,b.shape,b.shapeAfter);
  if (b.equity!=null) {
    line(seats[actor]+"の手札","元の値","重複を除外","差 (pt)");
    box.lastChild.classList.add("block-head");
    metric("エクイティ",h.win+h.tie/2,b.equity);
  }
}

export function renderHand(result,k,onPick,changeCount) {
  const {detail:h,draw,actions,actor,variants,end}=result;
  const scarce=h.ratio<.005, cards=h.cards;
  $("#handTitle").textContent=seats[actor]+"の手札";
  const selector=$("#variants");
  selector.hidden=!variants || variants.length<2;
  if (!selector.hidden) {
    selector.replaceChildren();
    for (const v of variants) {
      let group=selector.querySelector('[data-kind="'+v.type+'"]');
      if (!group) {
        group=el("optgroup");
        group.dataset.kind=v.type;
        group.label=handTypes[v.type];
        selector.append(group);
      }
      group.append(option(v.h,v.label));
    }
    const found=variants.find(v=>v.id===h.order);
    if (found) selector.value=found.h;
    else selector.prepend(option("",cards.map(c=>c[0]).reverse().join("")));
    if (!found) selector.value="";
  }
  const used=draw ? h.holds.filter(x=>x.used).sort((a,b)=>a.d-b.d) : null;
  const pick=draw ? h.holds[k] : null;
  const five=$("#five");
  five.replaceChildren();
  for (let i=4;i>=0;i--) {
    const c=card(cards[i]);
    if (!draw) { five.append(c); continue; }
    const discard=!(k>>i&1), b=press(button("",()=>onPick(k^(1<<i))),discard);
    b.setAttribute("aria-label",c.textContent+(discard ? "を残す" : "を交換する"));
    b.append(c, el("span","mark",discard?"交換":""));
    five.append(b);
  }
  const status=$("#handStatus");
  status.replaceChildren(el("strong","",madeName(h.score)));
  if (draw) status.append(el("span","","カードで交換を試す"));
  else if (h.keep!=null)
    status.append(el("span","","基本形　"+drawName(drawCount[h.keep])));
  if (h.win!=null) status.append(el("span","","エクイティ "+pct(h.win+h.tie/2)));
  $("#rare").hidden=!scarce;
  $("#rare").textContent=scarce ? "この経路ではほぼ残らない手です。"+(end ? "" : "頻度は表示しません。") : "";
  const rows=$("#handRows");
  rows.replaceChildren();
  $("#vs").hidden=!h.vs;
  if (h.vs) drawComparison(result,k,changeCount,scarce);
  removal(result);
  $("#drawResult").replaceChildren();
  if (end==="show") {
    rows.append(shareLine("勝ち",h.win),shareLine("引き分け",h.tie),shareLine("負け",Math.max(0,1-h.win-h.tie)));
    $("#handNote").textContent=seats[1-actor]+"の最終レンジに対する結果。引き分けは半分をエクイティに含めます。";
    return;
  }
  rows.classList.toggle("drawing",draw);
  const header=el("div","hand-line hand-header");
  const labels=[...(draw?["交換","残すカード"]:["アクション"]),"頻度","EV (bb)","EV差"];
  header.append(...labels.map(label=>el("span","",label)));
  rows.append(header);
  const values=draw ? used.map(x=>x.ev) : h.ev;
  const top=Math.max(...values);
  for (const [i,a] of actions.entries()) {
    const active=draw && k===used[i].k;
    const row=draw ? press(button("",()=>onPick(used[i].k),"hand-line"),active) : el("div","hand-line");
    row.append(actionLabel(a,true));
    if (draw) row.append(tags(held(cards,used[i].k).map(c=>c[0]).join("")));
    const delta=values[i]-top;
    row.append(el("span","use",scarce ? "—" : pct(h.mix[i])),
      el("strong",values[i]===top?"best":"",bb(values[i])),
      el("span","diff",values[i]===top ? "—" : delta>-.01 ? "<0.01" : bb(delta)));
    rows.append(row);
  }
  if (draw) drawResult(cards,pick,used[pick.d],onPick);
  else if (h.keep!=null)
    drawResult(cards,{d:drawCount[h.keep],k:h.keep,used:true,low:h.low});
  else {
    const box=$("#drawResult");
    box.append(el("h3","",seats[1-actor]+"のレンジに対する勝率"),
      shareLine("勝ち",h.win),shareLine("引き分け",h.tie),shareLine("負け",Math.max(0,1-h.win-h.tie)));
  }
  $("#handNote").textContent=draw ?
    "頻度は似た手のグループで共通です。EVはこの5枚で計算するため、最も多い交換と最高EVの交換が異なる場合があります。EV差は表の最高値との差です。" :
    "EVはここからの収支で、フォールドは0bbです。EV差は丸める前の値で、この手の最高EVからどれだけ下がるかを示します。";
}

export function handPicker(onSelect) {
  const dialog=$("#pickerDialog"), input=$("#handInput"), error=$("#pickError");
  const buttons=[], selected=new Set();
  const showError=message=>{
    error.textContent=message;
    error.hidden=false;
    error.scrollIntoView({block:"nearest"});
  };
  const display=()=>{
    input.value=[...selected].map(i=>names[i]).join(" ");
    error.hidden=true;
    for (const [i,b] of buttons.entries()) press(b,selected.has(i));
  };
  const choose=i=>{
    if (selected.has(i)) selected.delete(i);
    else if (selected.size<5) selected.add(i);
    else return showError("選択中の5枚から1枚外してください。");
    display();
  };
  for (let suit=0;suit<4;suit++) {
    const row=el("div","deck-row");
    for (let r=0;r<13;r++) {
      const i=r*4+suit, b=button("",()=>choose(i));
      b.type="button";
      b.append(card(names[i]));
      buttons[i]=b;
      row.append(b);
    }
    $("#deckPicker").append(row);
  }
  input.oninput=()=>{
    selected.clear();
    try { for (const i of parseHand(input.value)) selected.add(i); }
    catch {
      for (const part of normalizeCards(input.value).match(/[AKQJT2-9][shdc]/g)??[])
        if (selected.size<5) selected.add(names.indexOf(part));
    }
    for (const [i,b] of buttons.entries()) press(b,selected.has(i));
    error.hidden=true;
  };
  $("#clearHand").onclick=()=>{ selected.clear(); display(); input.focus(); };
  $("#pickForm").onsubmit=e=>{
    e.preventDefault();
    try {
      const text=parseHand(input.value).reverse().map(i=>names[i]).join("");
      dialog.close();
      onSelect(text);
    } catch (err) { showError(err.message); }
  };
  return cards=>{
    selected.clear();
    for (const name of cards.toReversed()) selected.add(names.indexOf(name));
    display();
    dialog.showModal();
    input.select();
  };
}
