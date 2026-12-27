import { pct, bb } from "./strategy.js";
import { label } from "./board-data.js";
import { actions, rates, selection, split, advantage, improvement } from "./board-horizon.js";

function signed(n,digits=1) {
  if (n==null) return "—";
  const v=Math.abs(n).toFixed(digits);
  return (+v===0?"":n>0?"+":"−")+v;
}
const points=n=>n==null?"—":signed(n*100);
const ev=n=>n.toFixed(3);
const heads={made:"役",draw:"ドロー",combo:"手札"};

export async function horizonPanel(ui,index,hand) {
  const {book,example,dialog,modal,read,card,pair,el,button,press,share}=ui;
  const subjects=book.boards.filter(b=>b.horizonFile);
  const panel=el("div","analysis horizon");
  const note=t=>el("p","secondary",t);
  const title="リバーの先読み比較";
  let target, data, counts, stage, previous, options, decision, report;
  let axis="made", group, pick, limit=18, position=0, listPosition=0, query="";
  const cache=new Map();
  const holder=c=>{const span=el("span","candidate-hand");span.append(...pair(c));return span;};
  const bar=p=>{
    const n=el("span","portion",pct(p));
    n.style.setProperty("--share",100*p+"%");
    return n;
  };
  function row(cls,columns,fn) {
    const r=fn?button("",fn,cls):el("div",cls);
    for (const c of columns) r.append(typeof c==="string"?el("span","",c):c);
    return r;
  }
  function table(name,extra="") {
    const box=el("div","hz-table "+extra);
    const last=data.later.bets[0]+"%あり";
    box.append(row("hz-row analysis-head",[name,"なし",last,"差 pt"]));
    return box;
  }
  function values(name,p,fn) {
    const delta=p[1]-p[0];
    const cls=delta>.0005?"positive":delta<-.0005?"decrease":"";
    return row("hz-row",[name,bar(p[0]),bar(p[1]),el("span",cls,points(delta))],fn);
  }
  function subjectsBar() {
    const controls=el("div","segments small hz-boards");
    for (const b of subjects) {
      const choose=button("",()=>load(b));
      choose.setAttribute("aria-label",b.type);
      choose.append(...b.cards.slice(0,3).map(c=>card(c,true)));
      controls.append(press(choose,b===target));
    }
    return controls;
  }
  async function load(b,combo="") {
    if (!b) throw Error("比較できるボードがありません。");
    target=b;
    panel.replaceChildren(note("比較表を読み込んでいます…"));
    modal(title,panel);
    let files;
    try { files=await Promise.all([read(b.horizonFile),read(b.equityFile)]); }
    catch (err) {
      if (panel.isConnected && dialog.open && target===b)
        panel.replaceChildren(note(err.message),button("再読み込み",()=>load(b,combo),"text-button"));
      return;
    }
    if (!panel.isConnected || !dialog.open || target!==b) return;
    [data,counts]=files;
    if (data.source!==book.source || data.version!==1 || data.board.join("")!==b.cards.slice(0,3).join(""))
      throw Error("先読み比較のフロップかレンジが一致しません。");
    stage=data.stages.at(-1);
    previous=data.stages.at(-2);
    options=actions(stage.turn);
    cache.clear();
    choose(index,combo);
  }
  function setAction(i) {
    index=i;
    decision=options[i];
    if (!decision) throw Error("比較するアクションを確認してください。");
    if (!cache.has(i)) cache.set(i,selection(stage,decision,counts,previous));
    report=cache.get(i);
  }
  function choose(i,combo="") {
    setAction(i);
    group=null;
    limit=18;
    query="";
    position=listPosition=0;
    pick=combo?report.pairs.find(p=>p.combo.name===combo):null;
    if (combo && !pick) throw Error("この判断に含まれない手札です。");
    render();
  }
  function history() {
    const details=el("details");
    const summary=el("summary","","反復ごとの変化と計算条件（"+stage.steps+"回）");
    const box=table("反復数");
    for (const s of data.stages) box.append(values(s.steps.toLocaleString("ja")+"回",rates(s,decision)));
    const gaps=[stage.turn,stage.river].map(s=>(100*improvement(s)).toFixed(4)+"%");
    details.append(summary,el("h3","",decision.name+"の頻度"),box,
      note("両者の最適応答による改善幅の合計は、初期ポット比で賭けなし "+gaps[0]+"、あり "+gaps[1]+"。"));
    if (previous) details.append(note(previous.steps+"→"+stage.steps+"回で、各手の頻度が動いた幅は平均 "+
      report.drift.map(d=>(100*d.movement).toFixed(1)+"pt").join("／")+"。同じ反復数で条件を変えた差は平均 "+
      (100*report.movement).toFixed(1)+"pt。増減の絶対値を配札で加重しています。"));
    if (index>0) details.append(note("BBの頻度差のうち、各手の選択が変わった分は "+signed(report.play*100,2)+
      "pt、CBを受けた時点の手札の比率が変わった分は "+signed(report.reach*100,2)+"pt。"));
    details.append(note("比較専用の縮小ツリー。BTN "+bb(book.open)+"、SBフォールド、BBコール。フロップはBBチェック固定、BTNはチェックか"+
      data.menu.flop.cbet[0]+"%。BBはフォールド、コール、コール後のポットの"+data.menu.raisePot.join("%・")+
      "%レイズ。レイズにはフォールドかコール。ターンと賭けありのリバーはチェックか"+data.later.bets[0]+
      "%ベット、応答はフォールドかコール。賭けなしはターン後にショーダウンの勝敗を集計します。"),
      note("どちらも手札と重複しない全ターン・リバーが対象です。重なりは、そのアクションを選んだ手の構成比をスート別に比べ、小さい方を足した値です。"));
    return details;
  }
  function overview() {
    const opts=table("フロップ","hz-actions");
    for (const [i,d] of options.entries()) {
      if (i===1) opts.append(el("div","hz-caption","BBの応答（"+options[0].name+"後）"));
      const r=values(d.name,rates(stage,d),()=>choose(i));
      opts.append(press(r,i===index));
    }
    panel.append(subjectsBar(),note("比較用の縮小ツリー。BBチェック固定、CBは"+data.menu.flop.cbet[0]+"%のみ。リバーのベット有無で比べます。"),
      opts);
    const copy=decision.name+(report.views[0].rivals?" · "+bb(decision.to):"");
    panel.append(row("analysis-rate",[el("strong","",copy),"手札の重なり "+(report.overlap==null?"—":pct(report.overlap))]));
    if (report.rate.some(x=>x<.001)) panel.append(el("p","caution","頻度が0.1%未満の条件があります。手札の構成は参考値です。"));
    panel.append(history());
  }
  function tabs() {
    const bar=el("div","segments small");
    for (const [key,text] of Object.entries(heads)) bar.append(press(button(text,()=>{
      axis=key; group=null; query=""; limit=18; render();
    }),key===axis));
    return bar;
  }
  function view(p) {
    listPosition=dialog.scrollTop;
    pick=p;
    render();
  }
  function hands() {
    if (group) {
      const back=button("‹ "+heads[axis]+"別に戻る",()=>{group=null;render(position);},"text-button");
      panel.append(row("analysis-context",[back,...data.board.map(c=>card(c,true)),decision.name]),
        el("h3","",group.name+"で"+decision.name+"を選ぶ割合"));
    } else {
      panel.append(tabs(),note("配札の重みを加味した頻度差の大きい順です。"));
    }
    const box=table("手札","hz-hands");
    const rows=group?.pairs??report.pairs;
    function filter(reset) {
      if (reset) limit=18;
      box.replaceChildren(box.firstChild);
      const found=rows.filter(p=>!query || [p.combo.name,p.combo.hand].some(s=>s.toLowerCase().includes(query)));
      for (const p of found.slice(0,limit))
        box.append(values(holder(p.combo),p.rows.map(r=>r.frequency),()=>view(p)));
      if (!found.length) box.append(note("該当する手札はありません。"));
      if (found.length>limit) box.append(button("さらに表示（"+limit+" / "+found.length+"）",()=>{
        limit+=32; filter(false);
      },"text-button"));
    }
    if (axis==="combo" && !group) {
      const search=el("input");
      search.type="search";
      search.value=query;
      search.setAttribute("aria-label","手札を検索");
      search.placeholder="手札を検索　例　AJs、AhJh";
      search.oninput=()=>{query=search.value.trim().toLowerCase();filter(true);};
      panel.append(search);
    }
    filter(false);
    panel.append(box);
  }
  function categories() {
    if (group || axis==="combo") return hands();
    panel.append(tabs(),note("各分類の中で"+decision.name+"を選ぶ割合です。行を押すと手札を確認できます。"));
    const box=table(heads[axis],"hz-groups");
    for (const g of split(report.pairs,axis))
      box.append(values(g.name,g.rate,()=>{position=dialog.scrollTop;group=g;limit=18;render();}));
    panel.append(box);
  }
  function handView() {
    const [a,b]=pick.rows;
    const top=el("div","analysis-context");
    top.append(button("‹ 一覧",()=>{pick=null;render(listPosition);},"text-button"),
      ...data.board.map(c=>card(c,true)),el("span","",decision.name));
    const description=el("div","kinds");
    description.append(holder(pick.combo),el("span","",[a.made,...a.tags].join(" · ")));
    const box=table("リバーの賭け","hz-detail");
    box.firstChild.lastChild.textContent="";
    function line(text,p,format,cls="") {
      box.append(row("hz-row "+cls,[text,...p.map(v=>v==null?"—":format(v))]));
    }
    line(stage.steps+"回の頻度",pick.rows.map(r=>r.frequency),bar,"emphasis");
    if (previous) line(previous.steps+"回",pick.before,pct);
    line(decision.name.split(" ")[1]+"のEV（bb）",[a.ev[decision.i],b.ev[decision.i]],ev);
    line("他の最善との差",pick.rows.map(r=>advantage(r,decision.i)),v=>signed(v,3));
    if (report.views[0].rivals) {
      line("続行相手への勝率",[a.equity,b.equity],pct);
      line("除外後のFold率",[a.fold,b.fold],pct);
      line("除外による差",[a.delta,b.delta],v=>signed(v*100,2)+"pt");
    }
    const siblings=report.pairs.filter(p=>p.combo.hand===pick.combo.hand).sort((x,y)=>x.combo.id-y.combo.id);
    const distribution=table(holder(pick.combo),"hz-distribution");
    const node=stage.turn.nodes[decision.id];
    for (const [i,action] of node.actions.entries()) {
      const n=options.findIndex(o=>o.id===decision.id && o.i===i);
      const name=label(action,node,true);
      const change=()=>{
        const id=pick.combo.id;
        setAction(n);
        pick=report.pairs.find(p=>p.combo.id===id);
        if (group) group=split(report.pairs,axis).find(g=>g.name===group.name);
        render();
      };
      const item=values(name,[a.mix[i],b.mix[i]],n===-1?null:change);
      if (n!==-1) press(item,n===index);
      distribution.append(item);
    }
    panel.append(top,description,box,distribution,
      note("EVはこの判断からの値です。他の選択肢で一番高いEVとの差をbbで示します。"));
    if (report.views[0].rivals) panel.append(note("勝率は続行する相手とショーダウンした場合の値です。相手のレンジも条件で変わります。Fold率は自分の2枚を除外する前後で比べています。"));
    const suits=table(pick.combo.hand,"hz-suits");
    for (const s of siblings)
      suits.append(press(values(holder(s.combo),s.rows.map(r=>r.frequency),()=>{pick=s;render();}),s===pick));
    panel.append(suits);
  }
  function render(scroll=0) {
    panel.replaceChildren();
    if (pick) handView();
    else {if (!group) overview();categories();}
    share(target.id,index,pick?.combo.name);
    dialog.scrollTop=scroll;
  }
  await load(example.horizonFile?example:subjects[0],hand);
}
