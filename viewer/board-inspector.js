import { bb, pct } from "./strategy.js";
import { label, players, streets, rareReach } from "./board-data.js";
import { analyze, blockedHands, groups, compareRaises, groupLabel } from "./board-study.js";

const percent = n => n==null ? "—" : pct(n);
const signed = n => Math.abs(n)<.005 ? "0.00" : (n>0?"+":"−")+Math.abs(n).toFixed(2);
const points = n => n==null ? "—" : signed(n*100);
const ratio = (a,b) => b ? a/b : null;
const axes = {made:"役",draw:"ドロー",equityGroup:"勝率",blocker:"ブロッカー"};

export async function inspector({state,example,pick,colors,dialog,modal,read,card,pair,el,button,press,select}) {
  const {street,node,depth}=state;
  const actor=players[node.actor], other=players[1-node.actor];
  const facing=node.facing>node.paid;
  const plays=node.actions.map((a,i)=>({...a,i})).filter(a=>["Raise","Bet","Jam"].includes(a.move));
  const raises=plays.filter(a=>a.move==="Raise");
  const title=actor+" "+(facing?"レイズ":"ベット")+"の内訳";
  const panel=el("div","analysis");
  const note=text=>el("p","secondary",text);
  panel.append(note("勝率を読み込んでいます…"));
  modal(title,panel);
  let counts;
  try {
    if (depth!==2) counts=await read(example.equityFile);
  } catch (err) {
    panel.replaceChildren(note(err.message),button("再読み込み",()=>{dialog.close();document.querySelector("#handsStudy").click();},"text-button"));
    return;
  }
  if (!panel.isConnected || !dialog.open) return;
  const results=new Map();
  let index=plays[0].i, axis="made", low=false, group, hand, limit=16;
  let scroll=0, comparing=false, metric="rate";
  const denominator=()=> "構成比は"+label(node.actions[index],node,true)+"を選んだ全ての手に占める割合です。";
  function change(i) {
    comparing=i==="both";
    if (comparing) {
      if (low || !["made","draw"].includes(axis)) group=null;
      if (axis!=="draw") axis="made";
      low=false;
    } else index=i;
    for (const k of comparing?raises.map(a=>a.i):[i])
      if (!results.has(k)) results.set(k,analyze(street,node,k,counts));
    display();
  }
  function segments(entries,active,choose,cls="") {
    const bar=el("div","segments small "+cls);
    for (const [k,t] of entries) bar.append(press(button(t,()=>choose(k)),k===active));
    return bar;
  }
  function subtitle() {
    const top=el("div","analysis-context");
    top.append(el("span","",streets[depth]),...street.board.map(c=>card(c,true)));
    const back=state.trail.at(-1);
    if (back && back.depth===depth) top.append(el("span","",other+" "+label(back.action,back,true)+" 後"));
    return top;
  }
  function tableRow(cls,header,fn) {
    const r=fn?button("",fn,cls):el("div",cls+" analysis-head");
    for (const c of header) r.append(typeof c==="string"?el("span","",c):c);
    return r;
  }
  function bar(value) {
    const n=el("strong","portion",percent(value));
    n.style.setProperty("--share",(value??0)*100+"%");
    return n;
  }
  function smallSample(r) {
    if (r.weight<.0001) return "この手の重みが0.01%未満です。頻度とEVは参考値です。";
    if (r.chosen>0 && r.chosen<.00001) return "この手でこの額を選ぶ割合は、レンジ全体の0.001%未満です。";
  }
  function openHand(row) {
    scroll=dialog.scrollTop;
    hand=row.combo.id;
    display();
  }
  function bins(view) {
    const tabs=segments(Object.entries(axes).filter(([k])=>k!=="draw" || depth<2),
      axis,k=>{axis=k; group=null; display();},"axes");
    const filter=segments([[false,"全て"],[true,"勝率25%未満"]],low,b=>{low=b;group=null;display();},"filter");
    const m=view.rows.find(r=>r.combo.name===pick || r.combo.hand===pick);
    const brief=el("div","analysis-find");
    brief.append(filter);
    if (m) {
      const b=button("",()=>openHand(m),"text-button");
      if (m.combo.name===pick) b.append(...pair(m.combo));
      else b.append(m.combo.hand);
      b.append(" を見る ›");
      brief.append(b);
    }
    const labels={
      made:"使用率はその役の手でこの額を選ぶ割合です。",
      draw:"フラッシュドローとストレートドローが両方あればコンボドロー。どちらもバックドアならダブルバックドアです。",
      blocker:other+"のフォールド率の変化。自分の手札を除くと上がる場合が＋です。",
      equityGroup:other+"のコールと再レイズに対する勝率です。引き分けは半分とします。",
    };
    const list=el("div","group-list");
    list.append(tableRow("group-line",[axes[axis],"使用率","構成比"]));
    for (const g of groups(view,axis,low)) {
      const name=el("span","",groupLabel(axis,g.name)+(g.weight<.0001?" ※":""));
      list.append(tableRow("group-line",[name,percent(g.rate),bar(ratio(g.chosen,view.total))],
        ()=>{group=g.name;limit=16;display();}));
    }
    if (list.children.length===1) list.append(note("該当する手札はありません。"));
    panel.append(brief,tabs,note(labels[axis]+denominator()),list);
    if (axis!=="made") panel.append(note("使用率は各行の手でこの額を選ぶ割合です。"));
    if (axis==="draw") panel.append(note("FDはフラッシュドロー、SDはストレートドロー。手札の詳細には重複するドローも表示します。"));
    if (list.textContent.includes("※")) panel.append(note("※ この判断での重みが0.01%未満です。"));
    const explain=el("details");
    explain.append(el("summary","","勝率とブラフ候補の見方"),
      note("相手が続行した場合に、残りのカードを全て開いて比較する勝率です。以後のベットやレーキは含みません。"),
      note("25%未満はブラフ候補を探すための目安です。ドローでも勝率が高ければ対象外です。"),
      note("ブロッカーは相手の戦略を固定したときの変化です。選択の原因や期待値への寄与を直接示す値ではありません。"));
    panel.append(explain);
  }
  function combosInGroup(view) {
    const g=groups(view,axis,low).find(g=>g.name===group);
    if (!g) { group=null; bins(view); return; }
    const top=el("div","analysis-find");
    top.append(button("‹ "+axes[axis]+"別に戻る",()=>{group=null;display();},"text-button"),el("strong","",groupLabel(axis,group)));
    const list=el("div","combo-list");
    list.append(tableRow("candidate",["手札","使用率","勝率","ΔFold","構成比"]));
    for (const r of g.items.slice(0,limit)) {
      const name=el("span","candidate-hand");
      name.append(...pair(r.combo));
      if (smallSample(r)) name.append("※");
      list.append(tableRow("candidate",[name,percent(r.frequency),percent(r.equity),points(r.delta),bar(ratio(r.chosen,view.total))],()=>openHand(r)));
    }
    panel.append(top,note((low?"勝率25%未満の":"")+g.items.length+"通り。"+denominator()+
      "ΔFold は"+other+"のフォールド率の変化（pt）。"),list);
    if (limit<g.items.length) panel.append(button("さらに表示　"+limit+" / "+g.items.length,()=>{
      limit+=32; display(dialog.scrollTop);
    },"more-rows text-button"));
    if (list.textContent.includes("※")) panel.append(note("※ この手の重みか、この額を選ぶ割合が小さい組です。"));
  }
  function detail(view,row) {
    const {combo:c,frequency,ev,weight,made,tags,delta}=row;
    const link=button("この手で表へ ›",()=>select(c.name),"text-button");
    const controls=el("div","analysis-find");
    controls.append(button("‹ "+(group?"手札一覧":"分類")+"に戻る",()=>{hand=null;display(scroll);},"text-button"),link);
    const variants=el("div","variants");
    for (const r of view.rows.filter(r=>r.combo.hand===c.hand).sort((a,b)=>a.combo.id-b.combo.id)) {
      const b=button("",()=>{hand=r.combo.id;display();});
      b.append(...pair(r.combo),el("small","",pct(r.frequency)));
      variants.append(press(b,r.combo.id===hand));
    }
    const otherPlay=node.actions.findIndex(a=>a.move===(facing?"Call":"Check"));
    const play=label(view.action,node,true);
    const performance=el("div","analysis-metrics");
    const metric=(name,number)=>{
      const item=el("div");
      item.append(el("span","",name),el("strong","",number));
      performance.append(item);
    };
    metric(play+" 使用率",pct(frequency));
    metric("続行時の勝率",percent(row.equity));
    metric("構成比",percent(ratio(row.chosen,view.total)));
    const kinds=el("h3","kinds");
    kinds.append(...[made,...tags].map(t=>el("span","",t)));
    panel.append(controls,variants,kinds,performance,
      note(play+" のEV "+signed(ev[index])+"bb"+(otherPlay<0?"":"（"+label(node.actions[otherPlay],node,true)+
        "との差 "+signed(ev[index]-ev[otherPlay])+"bb）")+"。この手の重み "+pct(weight)+"。"));
    const caution=smallSample(row);
    if (caution) panel.append(el("p","caution",caution));
    const effect=el("div","fold-change");
    const cards=el("strong","candidate-hand");
    cards.append(...pair(c));
    effect.append(cards,el("span","",other+"のFold"),el("strong","",percent(row.baseline)+" → "+percent(row.fold)),
      el("strong",delta>0?"positive":"",delta==null?"—":points(delta)+"pt"));
    panel.append(effect,note("相手の判断を固定し、自分の手札と重なる組を除く前後の変化です。"));
    for (const folds of [false,true]) {
      const blocked=blockedHands(view.rivals,c,folds);
      const line=el("div","removed");
      const loss=folds?row.foldRemoved:row.keptRemoved;
      line.append(el("strong","",(folds?"フォールド":"続行")+"側の "+percent(loss)+" を除外"));
      if (blocked.length) line.append(note(blocked.slice(0,4).map(h=>h.name+" "+pct(h.weight)).join("　")));
      panel.append(line);
    }
    panel.append(note("内訳は各側の元の重みを分母にした上位4種類です。続行にはコールと再レイズを含みます。"));
  }
  function comparison() {
    const views=raises.map(a=>results.get(a.i));
    const titles=raises.map(a=>label(a,node,true));
    const sections=compareRaises(views,axis);
    const selected=sections.find(g=>g.name===group);
    const item=sections.flatMap(g=>g.pairs).find(p=>p.combo.id===hand);
    const shortName=c=>{
      const name=el("span","candidate-hand");
      name.append(...pair(c));
      return name;
    };
    function line(name,values,fn) {
      const row=tableRow("group-line paired",[name,...values],fn);
      if (!fn) row.classList.remove("analysis-head");
      return row;
    }
    const raised=views[0].total+views[1].total;
    const summary=el("div","analysis-rate");
    summary.append(el("strong","","通常レイズ計 約"+pct(raised)),el("span","secondary","オールインを除く"));
    const amounts=el("div","raise-totals");
    for (const [i,a] of raises.entries()) {
      const b=button("",()=>change(a.i));
      b.style.setProperty("--size",colors[a.i]);
      b.append(el("span","",titles[i]+" 計"+bb(a.to)),el("strong","",pct(views[i].total)));
      amounts.append(b);
    }
    panel.append(summary,amounts);
    const rare=titles.filter((_,i)=>views[i].total*node.reach<rareReach);
    if (state.rare || rare.length) {
      const subject=state.rare?"この手順には到達率0.1%未満の分岐があります。":
        rare.join("・")+"はこのストリート開始からの到達率が0.1%未満です。";
      panel.append(el("p","caution",subject+"頻度とEVは参考値です。"));
    }
    const controls=el("div","analysis-find");
    const list=el("div","group-list");
    if (item) {
      controls.append(button("‹ "+(group?"手札一覧":"分類")+"に戻る",()=>{
        hand=null;display(scroll);
      },"text-button"),button("この手で表へ ›",()=>select(item.combo.name),"text-button"));
      const row=item.rows[0];
      const variants=el("div","variants");
      const matches=views[0].rows.filter(r=>r.combo.hand===item.combo.hand).sort((a,b)=>a.combo.id-b.combo.id);
      for (const r of matches) {
        const b=button("",()=>{hand=r.combo.id;display();});
        b.append(...pair(r.combo));
        variants.append(press(b,r.combo.id===hand));
      }
      panel.append(controls,variants,note([row.made,...row.tags].join(" ／ ")));
      list.append(tableRow("group-line paired",[shortName(item.combo),...titles]),
        line("使用率",item.rows.map(r=>bar(r.frequency))),
        line("構成比",item.rows.map((r,i)=>percent(ratio(r.chosen,views[i].total)))),
        line("続行時の勝率",item.rows.map(r=>percent(r.equity))),
        line("ΔFold (pt)",item.rows.map(r=>points(r.delta))),
        line("EV (bb)",raises.map(a=>signed(row.ev[a.i]))));
      panel.append(list,note("ΔFold は各額で"+other+"の応答を固定し、自分の手札と重なる組を除く前後のフォールド率の差です。勝率は各額で続行する相手が対象です。"));
      if (row.weight<.0001) panel.append(note("この手札の到達は少なく、数値は参考値です。"));
      return;
    }
    const mode=segments([["rate","使用率"],["share","構成比"]],metric,k=>{metric=k;display();});
    if (selected) {
      controls.append(button("‹ "+axes[axis]+"別",()=>{group=null;display();},"text-button"),mode);
      panel.append(controls,el("strong","",groupLabel(axis,selected.name)+" · "+selected.pairs.length+"通り"));
    } else {
      if (depth<2) controls.append(segments([["made","役"],["draw","ドロー"]],axis,k=>{axis=k;display();}));
      else controls.append(el("span","","現在の役"));
      controls.append(mode);
      panel.append(controls);
    }
    panel.append(note(metric==="rate"?"各行の手で、その額にレイズする割合です。":"それぞれの額にレイズした全ての手に占める割合です。"));
    list.append(tableRow("group-line paired",[selected?"手札":axes[axis],...titles]));
    if (selected) {
      for (const p of selected.pairs.slice(0,limit)) {
        const values=p.rows.map((r,i)=>metric==="rate"?r.frequency:ratio(r.chosen,views[i].total));
        list.append(line(shortName(p.combo),values.map(bar),()=>openHand(p.rows[0])));
      }
    } else for (const g of sections)
      list.append(line(groupLabel(axis,g.name),g[metric].map(bar),()=>{group=g.name;limit=16;display();}));
    panel.append(list);
    if (selected && limit<selected.pairs.length) panel.append(button("さらに表示　"+limit+" / "+selected.pairs.length,
      ()=>{limit+=32;display(dialog.scrollTop);},"text-button"));
    panel.append(note("通常レイズに占める割合の高い順です。"+(axis==="draw"?"コンボドロー、単独のドロー、バックドアの順で分類します。":"")));
  }
  function display(at=0) {
    const options=plays.map(a=>[a.i,label(a,node,true)]);
    if (raises.length===2) options.push(["both","2額比較"]);
    const switches=segments(options,comparing?"both":index,change,"sizing");
    if (comparing) {
      panel.replaceChildren(subtitle(),switches);
      panel.style.setProperty("--action","#187363");
      comparison();
      dialog.scrollTop=at;
      return;
    }
    const view=results.get(index);
    const summary=el("div","analysis-rate");
    summary.append(el("strong","",label(view.action,node,true)+" "+(facing?"計":"")+bb(view.action.to)),
      el("span","","全体の "+percent(view.total)));
    panel.replaceChildren(subtitle(),switches,summary);
    panel.style.setProperty("--action",colors[index]);
    if (state.rare || node.reach*view.total<rareReach) {
      panel.append(el("p","caution","到達の少ないアクションです。頻度とEVは参考値です。"));
    }
    const r=view.rows.find(r=>r.combo.id===hand);
    if (r) detail(view,r);
    else {
      panel.append(note("この額を選ぶ手のうち、続行時の勝率25%未満は "+percent(view.total?view.lowShare:null)+"。"));
      if (group) combosInGroup(view); else bins(view);
    }
    dialog.scrollTop=at;
  }
  change(index);
}
