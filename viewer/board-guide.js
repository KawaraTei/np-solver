import { cbProfile, replyProfile, trend } from "./board-horizon.js";
import { decodeRows, rareReach } from "./board-data.js";
import { reading } from "./board-notes.js";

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

export function renderGuide(ui,state,list,restore) {
  const {panel,el,button,dialog,flop,holder,note,table,values,metrics,profiles,subjects,
    target,stage,options,open,detail,hand,overview,share}=ui;
  const metric=metrics.find(m=>m[0]===state.key)??metrics[0];
  const replies=metric[3].reply!=null;
  const find=id=>subjects.find(b=>b.id===id);
  const rows=profiles.filter(p=>reading(find(p.id))).map(p=>({b:find(p.id),p,v:metric[2](p)}));
  if (state.sorted) rows.sort((a,b)=>Math.abs(b.v.delta)-Math.abs(a.v.delta));
  const at=rows.findIndex(x=>x.b===target);
  const path=state.key==="cb"&&!state.sorted?"":"/"+metric[0]+(state.sorted?"/diff":"");
  const jump=b=>{state.listTop=dialog.scrollTop;state.fromSummary=false;open(b);};
  const controls=el("div","hz-boards guide-nav");
  const warning=el("details","guide-rules");
  const limit=stage.turn.nodes[options[0].id].actions.slice(1).map(a=>a.pct+"%").join("・");
  warning.append(el("summary","","計算条件と表の見方"),
    note("BTN対BBの"+ui.stack+"bb SRP。通常表とは別に、BBの初手はチェックに固定。BTNはチェックか"+limit+"のCBです。BBのRはコール後のポット比で、レイズへの応答はフォールドかコールです。"),
    note("ターンと、ベットを許すリバーではチェックか"+ui.later+"%ベットを選べます。指定のターン・リバーに限らず、残りの全カードを評価します。"),
    note("BTNの各額はチェックも含む全レンジに占める率です。BBのレイズ計は、受けたCBの額と頻度を反映しています。"));
  if (list) {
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
      state.fromSummary=true;
      ui.trends(metric[3]);
    },"guide-summary");
    for(const [label,n,cls] of [["増加",stats.up.length,"positive"],["減少",stats.down.length,"decrease"],
      ["保留",stats.close.length,""],["対象外",rows.length-stats.count,""]]) {
      if (!n && label==="対象外") continue;
      const part=el("span","",label+" ");part.append(el("b",cls,n));explain.append(part);
    }
    explain.append(el("small","","役・ドロー別の増減を見る ›"));
    warning.append(note("差が1pt以上で、両条件の直近の反復変動を合わせた幅を超える場合に増減として数えます。残りは保留です。1ボードを1例とし、実際の出現率では重み付けしていません。"));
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
    panel.append(note("通常表とは別に、BBの初手をチェックに固定。リバーでベットできる場合とできない場合を比べます。"),
      controls,note(denominator),explain,warning,box);
    share("guide/list"+path);
    dialog.scrollTop=restore?state.listTop??0:0;
    if (restore && state.fromSummary) {
      explain.focus({preventScroll:true});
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
  controls.append(button("‹ 解説一覧",()=>detail(true,true),"text-button"));
  if (rows.length>1) {
    const nav=el("div","guide-pages");
    nav.append(button("‹ 前",()=>open(rows[(at+rows.length-1)%rows.length].b),"text-button"),
      el("span","secondary",(at+1)+" / "+rows.length),
      button("次 ›",()=>open(rows[(at+1)%rows.length].b),"text-button"));
    controls.append(nav);
  }
  const heading=el("span","guide-heading");
  heading.append(flop(b));
  const main=el("div","guide-text");
  main.append(el("h3","",replies?chapter.reply:chapter.title),el("p","",chapter.text));
  const overviewBox=table("リバーの賭け","guide-stats guide-main");
  for(const [,title,select] of metrics) overviewBox.append(values(title,select(p).rate));
  const categories=table("BTNのCB計","guide-stats");
  for (const name of chapter.groups) {
    const g=cbProfile(p,p.moves[0].made[name]?"made":"draw",name);
    if (g) categories.append(values(name,g.all.rate));
  }
  const hands=table("実際の手札","guide-hands");
  for(const e of guideExamples(stage,options,chapter)) {
    const column=el("span","guide-combo");
    column.append(holder(e.combo),el("small","",e.name+(e.rare?"・低頻度":"")+" ›"));
    const row=values(column,e.rate,()=>hand(e.i,e.combo.name));
    row.dataset.combo=e.combo.name;
    hands.append(row);
  }
  panel.append(controls,note("通常表とは別に、BBの初手をチェックに固定。リバーのベットなしと"+ui.later+"%ありを比較します。"),main,
    overviewBox,note("BBのレイズ率はCBを受けた場合の割合です。"),categories);
  if (chapter.groups.includes("FD")) panel.append(note("「FD」の行にはナッツFDとコンボドローを含めません。"));
  panel.append(el("p","guide-detail",chapter.detail),hands);
  const related=find(chapter.related);
  if (reading(related)) {
    const link=button("",()=>open(related),"text-button guide-related");
    link.append(flop(related)," の解説へ ›");
    panel.append(link);
  }
  panel.append(button("各CBへのBBの応答・手札別EV ›",overview,"text-button"),warning);
  share("guide"+path);
  dialog.querySelector("#dialogTitle").append(heading);
  dialog.scrollTop=restore?state.detailTop:0;
  if (restore && state.lastHand!=null) hands.querySelectorAll("button")[state.lastHand]?.focus({preventScroll:true});
}
