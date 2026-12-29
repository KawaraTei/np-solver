import { cbProfile, handReplies, replyProfile, trend } from "./board-horizon.js";
import { decodeRows, rareReach } from "./board-data.js";
import { reading } from "./board-notes.js";
import { groupLabel } from "./board-study.js";

// Keep the sort key independent of the seat being read. A BTN-sorted list
// must not get re-ordered when the reader opens the BB side of one flop.
export function guidePath(state,list=false) {
  const key=state.key??"cb";
  const order=state.sorted?"/diff":"";
  const seat=list?"":state.pocket?"/bb/"+state.pocket:state.seat?"/"+state.seat:"";
  return key==="cb" && !order && !seat?"":"/"+key+order+seat;
}
export function readGuidePath(state,parts) {
  state.key=parts[0]||"cb";
  state.sorted=parts[1]==="diff";
  const i=state.sorted?2:1;
  state.seat=["btn","bb"].includes(parts[i])?parts[i]:null;
  state.pocket=state.seat==="bb"?parts[i+1]:null;
}

// The list uses the already weighted board profiles. Never average the
// three response percentages: the underlying CB distribution changes.
export function guideMetrics(bets,raises) {
  return [
    ["cb","BTN CB計",p=>cbProfile(p).all,{column:0}],
    ...bets.map((n,i)=>["cb"+n,"BTN CB"+n+"%",p=>cbProfile(p).parts[i],{column:i+1}]),
    ["raise","BB レイズ計",p=>replyProfile(p).all,{reply:0}],
    ...raises.map((n,i)=>["r"+n,"BB R"+n+"%",p=>replyProfile(p,3+i).all,{reply:3+i}])
  ];
}

// One example per action, tied to the same paired results as the chapters.
// The counts and median always come from the whole selection above the list.
const examples={
  cb:["k-rainbow","K94のCB計はK♣で増え、K♥で減ります。"],
  cb33:["a-high","33%が増えても、トップペアはチェックが増えます。"],
  cb75:["middle","75%のCBが増加。ストレートでは減少。"],
  cb125:["k-nine","125%が増えても、CB計は下がります。"],
  raise:["middle","CBへのレイズ率は下がりますが、CBが増えるため、このフロップでBBがレイズに至る率は上がります。"],
  r50:["high-pair","受けるCBが主に75%から33%に替わり、R50%が増えます。"],
  r100:["two-high","主に125%を受けます。R100%が増えても、レイズ計は下がります。"]
};

export function guideExamples(stage,options,chapter) {
  return chapter.hands.map(([name,bet,raise])=>{
    const i=options.findIndex((d,i)=>options[d.slot].title===bet+"%" &&
      (raise==null?d.slot===i:d.title==="R"+raise+"%"));
    if (i<0) throw Error("解説とベット額が一致しません。");
    const d=options[i], facing=options[d.slot];
    const entries=[stage.turn,stage.river].map(s=>{
      const n=s.nodes[d.id];
      const v=decodeRows(s,n).find(r=>r.combo.name===name);
      if (!v) throw Error("解説の手札を確認できません。");
      return {combo:v.combo,rate:v.mix[d.i],rare:s.nodes[facing.id].actions[facing.i].frequency<rareReach};
    });
    return {i,combo:entries[0].combo,rate:entries.map(e=>e.rate),rare:raise!=null && entries.some(e=>e.rare),
      name:raise==null?d.name:"BB "+d.title+"（対"+facing.title+"）"};
  });
}

function showPocket(ui,state,handInfo,restore) {
  const {el,panel,button,note,table,values,dialog,detail,hand}=ui;
  const nav=el("div","hz-boards guide-nav");
  nav.append(button("‹ BBの解説",()=>{
    state.pocket=null;
    state.detailTop=state.pocketTop??0;
    state.lastHand=state.pocketIndex;
    detail(false,true);
  },"text-button"),el("strong","","CB額別の応答"));
  const totals=table("全CBに対して","guide-stats");
  totals.append(values("レイズ計",handInfo.all.rate));
  for (const m of handInfo.moves) totals.append(values(m.title,m.rate));
  panel.append(nav,note("「なし」「"+ui.later+"%あり」はリバーのベット条件です。全CBへのレイズ率は、この2枚でフロップの各額を受けた割合で重み付けしています。"),totals);
  let masked=false;
  for (const p of handInfo.parts) {
    const box=table("対"+p.title,"guide-hands guide-stakes");
    box.append(values("受けた割合",p.share));
    for (const m of p.moves) {
      const rate=m.rate.map((r,j)=>p.rare[j]?null:r);
      masked ||= rate.includes(null);
      const visible=rate.some(r=>r!=null);
      const jump=()=>hand(m.index,handInfo.combo.name);
      box.append(values(m.title+(visible?" ›":""),rate,visible?jump:null));
    }
    panel.append(box);
  }
  if (masked) panel.append(note("「—」は、BTN全体でその額を打つ割合か、この2枚で受けたCBに占める割合が"+100*rareReach+"%未満です。"));
  panel.append(note("各額のレイズを押すと、EV、続行相手への勝率、手札を除く前後のフォールド率の差を確認できます。"));
  dialog.scrollTop=restore?state.detailTop:0;
  if (restore) panel.querySelectorAll(".guide-hands button")[state.lastHand]?.focus({preventScroll:true});
}

export function renderGuide(ui,state,list,restore) {
  const {panel,el,button,dialog,flop,holder,note,table,values,metrics,profiles,subjects,
    target,stage,options,open,detail,hand,overview,share}=ui;
  const metric=metrics.find(m=>m[0]===state.key)??metrics[0];
  const replies=metric[3].reply!=null;
  const find=id=>subjects.find(b=>b.id===id);
  const rows=profiles.filter(p=>reading(find(p.id))).map(p=>({b:find(p.id),p,v:metric[2](p)}));
  if (state.sorted) rows.sort((a,b)=>Math.abs(b.v.delta)-Math.abs(a.v.delta));
  const at=rows.findIndex(x=>x.b===target);
  state.key=metric[0];
  const jump=(b,source="row")=>{state.listTop=dialog.scrollTop;state.listSource=source;open(b);};
  const controls=el("div","hz-boards guide-nav");
  const warning=el("details","guide-rules");
  const limit=stage.turn.nodes[options[0].id].actions.slice(1).map(a=>a.pct+"%").join("・");
  warning.append(el("summary","","計算条件と表の見方"),
    note("BTN対BBの"+ui.stack+"bb SRP。通常表とは別に、BBの初手はチェックに固定。BTNはチェックか"+limit+"のCBです。BBのRはコール後のポット比で、レイズへの応答はフォールドかコールです。"),
    note("ターンと、ベットを許すリバーではチェックか"+ui.later+"%ベットを選べます。指定のターン・リバーに限らず、残りの全カードを評価します。"),
    note("BTNの各額はチェックも含む全レンジに占める率です。BBのレイズ計は、受けたCBの額と頻度を反映しています。"));
  if (list) {
    state.seat=state.pocket=null;
    const pick=el("select");
    pick.setAttribute("aria-label","比較するアクション");
    for (const [key,name] of metrics) {
      const opt=el("option","",name);opt.value=key;pick.append(opt);
    }
    pick.value=metric[0];
    pick.onchange=()=>{state.key=pick.value;detail(true);};
    const sort=el("select");
    sort.setAttribute("aria-label","ボードの並び順");
    for (const label of ["ボード順","差が大きい順"]) sort.append(el("option","",label));
    sort.selectedIndex=Number(state.sorted);
    sort.onchange=()=>{state.sorted=!!sort.selectedIndex;detail(true);};
    controls.classList.add("hz-choices");
    controls.append(pick,sort);
    const stats=trend(rows.map(r=>r.p),metric[2]);
    const explain=button("",()=>{
      state.listTop=dialog.scrollTop;
      state.listSource="summary";
      ui.trends(metric[3]);
    },"guide-summary");
    for(const [label,n,cls] of [["増加",stats.up.length,"positive"],["減少",stats.down.length,"decrease"],
      ["保留",stats.close.length,""],["対象外",rows.length-stats.count,""]]) {
      if (!n && label==="対象外") continue;
      const part=el("span","",label+" ");part.append(el("b",cls,n));explain.append(part);
    }
    if (stats.count) explain.append(el("span","guide-median","差の中央値 "+ui.points(stats.median)+"pt"));
    explain.append(el("small","","役・ドロー別の増減を見る ›"));
    warning.append(note("差が1pt以上で、両条件の直近の反復変動を合わせた幅を超える場合に増減として数えます。残りは保留です。差の中央値には保留も含めます。1ボードを1例とし、実際の出現率では重み付けしていません。"));
    const box=table(metric[1],"guide-list");
    for(const {b,v} of rows) {
      const item=values(flop(b),v.rate,()=>jump(b));
      item.dataset.board=b.id;
      const line=el("span","guide-title",replies?reading(b).reply:reading(b).title);
      if (v.status==="close") line.prepend(el("small","","保留"));
      line.append(el("span","next","›"));
      item.append(line);box.append(item);
    }
    const denominator=replies?"BBがCBを受けたときのレイズ率です。":"BTNの全レンジに対する割合です。";
    panel.append(note("通常表とは別に、BBの初手をチェックに固定。リバーの"+ui.later+"%ベットを許すとどう変わるかを比べます。"),
      controls,note(denominator),explain);
    const [id,text]=examples[state.key]??[];
    const example=rows.length===profiles.length && rows.find(r=>r.b.id===id)?.b;
    let link;
    if (example && (state.key!=="cb" || rows.some(r=>r.b.id==="k-nine"))) {
      link=button("",()=>jump(example,"example"),"guide-example");
      link.append(flop(example),el("span","",text),el("span","next","›"));
      panel.append(link);
    }
    panel.append(warning,box);
    share("guide/list"+guidePath(state,true));
    dialog.scrollTop=restore?state.listTop??0:0;
    if (restore && state.listSource==="summary") {
      explain.focus({preventScroll:true});
      return;
    }
    if (restore && state.listSource==="example" && link && example===target) {
      link.focus({preventScroll:true});
      return;
    }
    if (restore && state.listTop!=null) {
      const button=Array.from(box.querySelectorAll("button")).find(e=>e.dataset.board===target.id);
      button?.focus({preventScroll:true});
      if (button) {
        const bounds=button.getBoundingClientRect(), frame=dialog.getBoundingClientRect();
        if (bounds.bottom>frame.bottom || bounds.top<frame.top+95) button.scrollIntoView({block:"center"});
      }
    }
    return;
  }

  const {b,p}=rows[at], chapter=reading(b);
  const bb=chapter.bb && (state.seat?state.seat==="bb":replies);
  const section=bb?chapter.bb:chapter;
  const holdings=bb?handReplies(stage,section.hands):[];
  const opened=holdings.find(h=>h.combo.name===state.pocket);
  if (!opened) state.pocket=null;
  const heading=el("span","guide-heading");
  heading.append(flop(b));
  if (opened) {
    dialog.querySelector("#dialogTitle").textContent="BB";
    heading.append(el("span","secondary","/"),holder(opened.combo));
  }
  share("guide"+guidePath(state));
  dialog.querySelector("#dialogTitle").append(heading);
  if (opened) return showPocket(ui,state,opened,restore);
  controls.append(button("‹ 解説一覧",()=>detail(true,true),"text-button"));
  if (rows.length>1) {
    const nav=el("div","guide-pages");
    nav.append(button("‹ 前",()=>open(rows[(at+rows.length-1)%rows.length].b),"text-button"),
      el("span","secondary",(at+1)+" / "+rows.length),
      button("次 ›",()=>open(rows[(at+1)%rows.length].b),"text-button"));
    controls.append(nav);
  }
  panel.append(controls);
  if (chapter.bb) {
    const seats=el("div","segments guide-seats");
    for(const [id,label] of [["btn","BTNのCB"],["bb","BBのレイズ"]]) {
      seats.append(ui.press(button(label,()=>{
        state.seat=id;
        detail(false);
      }),id===(bb?"bb":"btn")));
    }
    panel.append(seats);
  }
  const main=el("div","guide-text");
  main.append(el("h3","",bb?chapter.reply:chapter.title),el("p","",section.text));
  const overviewBox=table("リバーのベット","guide-stats guide-main");
  for(const [,title,select] of metrics) overviewBox.append(values(title,select(p).rate));
  const raiseHeading="レイズ率（全CB）";
  const categories=table(bb?raiseHeading:"BTNのCB計","guide-stats");
  for (const name of section.groups) {
    const axis=p.moves[bb?1:0].made[name]?"made":"draw";
    const g=bb?replyProfile(p,0,axis,name):cbProfile(p,axis,name);
    if (g) categories.append(values(groupLabel(axis,name),g.all.rate));
  }
  const hands=table(bb?raiseHeading:"ハンド別の戦略","guide-hands");
  for(const [i,h] of holdings.entries()) {
    const column=el("span","guide-combo");
    column.append(holder(h.combo),el("small","","CB額別 ›"));
    const row=values(column,h.all.rate,()=>{
      state.pocket=h.combo.name;
      state.pocketTop=dialog.scrollTop;
      state.pocketIndex=i;
      detail(false);
    });
    row.dataset.combo=h.combo.name;
    hands.append(row);
  }
  if (!bb) for(const e of guideExamples(stage,options,chapter)) {
    const column=el("span","guide-combo");
    column.append(holder(e.combo),el("small","",e.name+(e.rare?"・低頻度":"")+" ›"));
    const row=values(column,e.rate,()=>hand(e.i,e.combo.name));
    row.dataset.combo=e.combo.name;
    hands.append(row);
  }
  panel.append(note("フロップはBBのチェックで固定です。リバーでベットできない場合と、ポットの"+ui.later+"%を打てる場合を比べます。"),main,
    overviewBox,note("BBのレイズ率は、BTNのCBに対してレイズを返す割合です。"+(bb?"ハンド別の集計には、BTNが各サイズのCBを打つ頻度も反映しています。":"")),categories);
  if (section.groups.includes("FD")) panel.append(note("「FD」の行にはナッツFDとコンボドローを含めません。"));
  panel.append(el("p","guide-detail",section.detail),hands);
  const related=find(chapter.related);
  if (reading(related)) {
    const link=button("",()=>open(related),"text-button guide-related");
    link.append(flop(related)," の解説へ ›");
    panel.append(link);
  }
  panel.append(button("各CBへのBBの応答・手札別EV ›",overview,"text-button"));
  const link=ui.ordinaryLink(b);
  if (link) panel.append(link);
  panel.append(warning);
  dialog.scrollTop=restore?state.detailTop:0;
  if (restore && state.lastHand!=null) hands.querySelectorAll("button")[state.lastHand]?.focus({preventScroll:true});
}
