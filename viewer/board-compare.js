import { pct, bb } from "./strategy.js";
import { label, rareReach } from "./board-data.js";
import { blocks, cards } from "./river-cards.js";
import { features } from "./board-study.js";
import { actions, rates, selection, split, advantage, improvement, across } from "./board-horizon.js";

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
  let profiles, holdings, mode=0;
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
    const controls=el("div","hz-boards");
    controls.append(flop(target));
    if (subjects.length>1) controls.append(button("ボード別の差（"+subjects.length+"）›",()=>compare(),"text-button"));
    return controls;
  }
  function flop(b) {
    const f=el("span","candidate-hand");
    f.append(...b.cards.slice(0,3).map(c=>card(c,true)));
    f.setAttribute("aria-label",b.type+" "+b.cards.slice(0,3).join(" "));
    return f;
  }
  async function load(b,combo="",filter="") {
    if (!b) throw Error("比較できるボードがありません。");
    target=b;
    panel.replaceChildren(note("比較表を読み込んでいます…"));
    modal(title,panel);
    let files;
    try { files=await Promise.all([read(b.horizonFile),read(b.equityFile)]); }
    catch (err) {
      if (panel.isConnected && dialog.open && target===b)
        panel.replaceChildren(note(err.message),button("再読み込み",()=>load(b,combo,filter),"text-button"));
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
    const [view,key,display]=combo.split("/");
    if (view==="boards") {
      setAction(index);
      mode=display==="hands"?1:0;
      await compare(decodeURIComponent(key??""));
    } else if (view==="hand") {
      setAction(index);
      pick=report.pairs.find(p=>p.combo.name===key);
      if (!pick) throw Error("この判断に含まれない手札です。");
      await compareHand(pick.combo,display==="prior");
    } else choose(index,combo,filter);
  }
  function setAction(i) {
    index=i;
    decision=options[i];
    if (!decision) throw Error("比較するアクションを確認してください。");
    if (!cache.has(i)) cache.set(i,selection(stage,decision,counts,previous));
    report=cache.get(i);
  }
  function choose(i,combo="",filter="") {
    setAction(i);
    group=null;
    limit=18;
    query="";
    position=listPosition=0;
    pick=combo?report.pairs.find(p=>p.combo.name===combo):null;
    if (combo && !pick) throw Error("この判断に含まれない手札です。");
    if (filter) {
      const [kind,name]=filter.split(":");
      axis=kind;
      group=split(report.pairs,axis).find(g=>g.name===name);
    }
    render();
  }
  async function summaries(retry) {
    if (!profiles) {
      panel.replaceChildren(note("一覧を読み込んでいます…"));
      try { profiles=await read(book.profilesFile); }
      catch (err) {
        panel.replaceChildren(note(err.message),button("再読み込み",retry,"text-button"));
        return false;
      }
    }
    return panel.isConnected && dialog.open;
  }
  async function compareHand(combo,prior=false) {
    const again=()=>compareHand(combo,prior);
    if (!await summaries(again)) return;
    if (!holdings) {
      panel.replaceChildren(note("手札を読み込んでいます…"));
      try { holdings=await read(book.holdingsFile); }
      catch (err) {
        panel.replaceChildren(note(err.message),button("再読み込み",again,"text-button"));
        return;
      }
      if (!panel.isConnected || !dialog.open) return;
    }
    const line=el("div","hz-boards");
    const back=button("‹ ",()=>render(),"text-button");
    back.append(flop(target));
    line.append(back);
    if (profiles.some(p=>p.previous)) {
      const toggles=el("div","segments small");
      for (const [i,t] of ["最終","前回"].entries())
        toggles.append(press(button(t,()=>compareHand(combo,!!i)),!!i===prior));
      line.append(toggles);
    }
    const box=table("フロップ","hz-overview hz-single");
    const steps=[...new Set(profiles.map(p=>prior?p.previous:p.steps).filter(Boolean))];
    let rare=false;
    for (const p of profiles) {
      const b=subjects.find(x=>x.id===p.id), board=b.cards.slice(0,3).map(c=>cards.indexOf(c));
      const first=el("span","hz-example");
      first.append(flop(b));
      const rates=holdings[b.id][index][combo.name];
      const missing=blocks(combo,board)?"カード重複":!rates?"レンジ外":prior&&!p.previous?"前回なし":"";
      if (missing) {
        first.append(el("small","",missing));
        box.append(row("hz-row",[first,"—","—","—"]));
        continue;
      }
      const key=prior?"before":"rate";
      const thin=Math.min(...p.moves[index].all[key],...p.moves[0].all[key])<rareReach;
      rare ||= thin;
      const {made,draw}=features(board,combo);
      first.append(el("small","",made+(thin?" ※":"")));
      if (draw!=="該当なし") first.append(el("small","",draw));
      if (steps.length>1) first.append(el("small","",(prior?p.previous:p.steps)+"回"));
      const i=prior?2:0;
      const r=values(first,rates.slice(i,i+2).map(x=>x/65535),()=>load(b,combo.name));
      box.append(press(r,b===target));
    }
    panel.replaceChildren(line,row("analysis-context",[holder(combo),el("strong","",decision.name),el("span","",steps.length===1?steps[0]+"回":"")]),
      note((index?options[0].name+"に対する応答です。":"BBチェック後です。")+"リバーでのベットの有無で、同じ2枚の使用率を比べます。"));
    if (rare) panel.append(note("※ アクション全体の頻度か到達率が0.1%未満です。"));
    panel.append(box);
    share(target.id,index,"hand/"+combo.name+(prior?"/prior":""));
    dialog.scrollTop=0;
  }
  async function compare(filter="") {
    if (!await summaries(()=>compare(filter))) return;
    const line=el("div","hz-boards");
    const back=button("‹ ",()=>choose(index),"text-button");
    back.append(flop(target));
    const toggles=el("div","segments small");
    for (const [i,t] of ["使用率","手の変化"].entries())
      toggles.append(press(button(t,()=>{mode=i;compare(filter);}),i===mode));
    line.append(back,toggles);
    const choices=el("div","hz-choices");
    function select(label) {
      const select=el("select");
      select.setAttribute("aria-label",label);
      choices.append(select);
      return select;
    }
    const move=select("フロップのアクション"), category=select("役・ドロー");
    options.forEach((o,i)=>move.add(new Option(o.name,i,false,i===index)));
    move.onchange=()=>{index=Number(move.value);compare(filter);};
    category.add(new Option("全体",""));
    for (const key of ["made","draw"]) {
      const group=el("optgroup");
      group.label=heads[key];
      const names=new Set(profiles.flatMap(p=>Object.keys(p.moves[index][key])));
      for (const n of names) group.append(new Option(n,key+":"+n));
      category.append(group);
    }
    category.value=filter;
    if (category.selectedIndex<0) throw Error("比較する分類を確認してください。");
    category.onchange=()=>compare(category.value);
    const [kind,name]=filter.split(":");
    const {tally,rows}=across(profiles,index,kind,name);
    const labels={up:"増加",down:"減少",close:"保留",small:"少数",missing:"該当なし",pending:"初回"};
    const counts=el("div","hz-counts");
    for (const [key,n] of Object.entries(tally)) if (n)
      counts.append(el("span",key==="up"?"positive":key==="down"?"decrease":"",labels[key]+" "+n));
    const tableBox=mode?el("div","hz-table"):table("フロップ");
    tableBox.classList.add("hz-overview");
    if (mode) tableBox.append(row("hz-row analysis-head",["フロップ","重なり","変化 pt","反復 pt"]));
    for (const {id,status,group:g} of rows) {
      const b=subjects.find(x=>x.id===id);
      const first=el("span","hz-example");
      first.append(flop(b));
      if (g && filter) first.append(el("small","", "構成比 "+pct((g.weight[0]+g.weight[1])/2)));
      if (!g || mode) first.append(el("small","",mode && ["up","down"].includes(status)?"使用率"+labels[status]:labels[status]));
      const open=()=>{load(b,"",filter);};
      const r=!g ? row("hz-row",[first,"—","—","—"]) : !mode ? values(first,g.rate,open) :
        row("hz-row",[first,g.overlap==null?"—":pct(g.overlap),(g.movement*100).toFixed(1),
          g.drift?(100*Math.max(...g.drift)).toFixed(1):"—"],open);
      if (g && !mode) {
        if (status==="close" || status==="small" || status==="pending") r.lastChild.className="";
        r.lastChild.append(el("small","hz-status",labels[status]));
      }
      if (g) press(r,b===target);
      tableBox.append(r);
    }
    const head=index?options[0].name+"に対するBBの応答":"BBチェック後のBTN";
    const explain=el("details");
    explain.append(el("summary","","集計の基準と反復数"),
      note("各ボードを1例として集計します。最終差が1pt以上で、前回からの両列の変化幅の合計を超えれば増加・減少とします。差が小さいか反復変動内なら保留です。"),
      note("分類が片方で1%未満、または全体のアクション頻度か到達率が0.1%未満なら少数です。該当なしはその分類の手がありません。初回は反復比較ができません。"),
      note([...new Set(profiles.map(p=>(p.previous?p.previous+"→":"")+p.steps+"回"))].join("、")+"。増減は検討用の目安です。"));
    panel.replaceChildren(line,choices,note(head+"。リバーのベットなしと"+data.later.bets[0]+"%ありを比べます。"),
      counts,explain);
    if (filter) panel.append(note((mode?"":"分類内の使用率です。")+"構成比はレンジに占める分類の割合で、両条件の平均です。"));
    if (mode) panel.append(note("増減は使用率、重なりは選んだ手の構成の一致度です。変化は各手の使用率が動いた幅の加重平均、反復は前回からの同じ指標が大きい方です。"));
    panel.append(tableBox);
    share(target.id,index,"boards"+(filter||mode?"/"+encodeURIComponent(filter):"")+(mode?"/hands":""));
    dialog.scrollTop=0;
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
    if (Math.min(...report.rate,...rates(stage,options[0]))<rareReach) panel.append(el("p","caution","頻度か到達率が0.1%未満の条件があります。手札の構成は参考値です。"));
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
      if (subjects.length>1) panel.append(button("この分類のボード別の差 ›",()=>compare(axis+":"+group.name),"text-button"));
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
    panel.append(top,description);
    if (subjects.length>1) panel.append(button("この2枚のボード別の差 ›",()=>compareHand(pick.combo),"text-button"));
    panel.append(box,distribution,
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
