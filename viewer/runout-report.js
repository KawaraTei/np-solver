import {bb,pct} from "./strategy.js";
import {cards,symbol} from "./river-cards.js";
import {players,rareReach} from "./board-data.js";
import {features,groups} from "./board-study.js";
import {button,el,press,pair,card,actionColors} from "./board-ui.js";
import {strongThreshold,handEquity,tailFraction} from "./range-equity.js";
import {equityChart} from "./equity-chart.js";
import {averages,relatedHands,relatedActions} from "./runout-types.js";
import {turnDecision,turnMix,lineLabel,lineDescription} from "./runout-data.js";

const strong=100*strongThreshold+"%";
const size=x=>typeof x==="number"?x+"%":x;
const caption=text=>el("p","caption",text);
const tail=100*tailFraction+"%";
export const rateLabels=["BTN EQ","BB ベット","BTN ベット"];
export const turnNames=turn=>turn.lines.map(lineLabel);
const signed=x=>Math.abs(x)<.0005?"0.0":(x>0?"+":"−")+(100*Math.abs(x)).toFixed(1);
export const points=x=>signed(x)+"pt";
export function segments(labels,choice,on,title) {
  const group=el("div","segments small");
  group.setAttribute("role","group");
  group.setAttribute("aria-label",title);
  labels.forEach((label,i)=>group.append(press(button(label,()=>{
    [...group.children].forEach((b,j)=>press(b,i===j));
    on(i);
  }),i===choice)));
  return group;
}

export function grid(headers,rows,cls="") {
  const table=el("table","numbers "+cls);
  const head=table.createTHead().insertRow();
  for (const h of headers) { const th=el("th"); th.scope="col"; th.append(h); head.append(th); }
  const body=table.createTBody();
  for (const [label,...values] of rows) {
    const row=body.insertRow();
    const th=el("th");
    th.append(label);
    th.scope="row";
    row.append(th);
    for (const value of values) row.insertCell().append(value);
  }
  return table;
}

function compare(labels,rows) {
  return grid(["",...labels,"差 (pt)"],rows.map(([label,a,b,format=pct])=>{
    const diff=b-a;
    const delta=el("span",Math.abs(diff)<.0005?"flat":diff>0?"up":"down",signed(diff));
    return [label,format(a),format(b),delta];
  }),"comparison");
}

export function historyLabel(line) {
  const label=el("span","notation",lineLabel(line));
  label.title=lineDescription(line);
  label.setAttribute("aria-label",label.title);
  return label;
}

function meter(value,seat) {
  const label=el("div","value eq-seat-"+seat,pct(value));
  const track=el("div","track"),fill=el("div");
  fill.style.width=value*100+"%";
  track.append(fill);
  label.append(track);
  return label;
}

export function compareReport({river,row,turn,index,rows}) {
  const labels=river?turn.lines.map(historyLabel):["49枚平均",card(row.card,true)];
  const other=river?row.other:row;
  const base=river?[row.eq,row.lead,row.bet]:averages(rows);
  const current=[other.eq,other.lead,other.bet];
  const summary=rateLabels.map((title,i)=>{
    const seat=i===1?0:1;
    const name=el("span","metric",title);
    if (i===2) name.append(el("small","","BBチェック後"));
    const d=current[i]-base[i];
    return [name,meter(base[i],seat),meter(current[i],seat),
      el("span",Math.abs(d)<.0005?"flat":d>0?"up":"down",signed(d))];
  });
  const table=grid(["ターン",...labels,"差 (pt)"],summary,"headline");
  const cols=table.tHead.rows[0].cells;
  if (river) {
    turn.lines.forEach((line,i)=>cols[i+1].append(el("small","",bb(line.pot))));
    cols[0].append(el("small","","ポット"));
  } else {
    cols[0].append(el("small","",bb(index.start.pot)));
  }
  return table;
}

function largest(rows,value) {
  return rows.reduce((a,b)=>value(a)>=value(b)?a:b);
}

// Widths use the underlying frequencies, including small values which
// round to zero on screen. Text or the associated keys carry the labels.
export function mixBar(values,colors,labels=false) {
  const bar=el("span","mix-bar");
  bar.setAttribute("aria-hidden","true");
  for (const [i,p] of values.entries()) {
    if (!(p>0)) continue;
    const segment=el("span","mix-segment");
    segment.style.flexGrow=p;
    segment.style.background=colors[i];
    if (labels) segment.append(el("b","",pct(p)));
    bar.append(segment);
  }
  return bar;
}

const replies=["Fold","Call","Raise"];
const replyColors=["var(--fold)","var(--call)","var(--raise)"];
const openColors=sizes=>actionColors({actions:[{move:"Check"},...sizes.map(x=>({move:x==="All-in"?"Jam":"Bet"}))]});

function replyPlot(values,mode) {
  if (!values) return el("span","no-reply","—");
  if (mode===0) return mixBar(values,replyColors,true);
  if (mode===4) {
    const line=el("span","reply-values");
    for (const v of values) line.append(el("span","",v==null?"—":pct(v)));
    return line;
  }
  const i=mode-1,p=values[i];
  if (p==null) return el("span","no-reply","—");
  const plot=el("span","reply-single"),track=el("span");
  const fill=el("i");
  fill.style.width=p*100+"%";
  fill.style.background=replyColors[i];
  track.append(fill);
  plot.append(track,el("b","",pct(p)));
  return plot;
}

function response(point,sizes,s,path,show,plots) {
  const box=el("div","responses eq-seat-"+s);
  const actions=point.actions[s],colors=openColors(sizes);
  const header=el("div","bet-head");
  const caption=el("span","response-title");
  header.append(el("span","","サイズ"),el("span","","頻度"),caption);
  plots.push(mode=>{
    caption.classList.toggle("reply-values",mode===4);
    if (mode===4) caption.replaceChildren(...replies.map(name=>el("span","",name)));
    else caption.textContent=players[1-s]+"の"+(mode===0?"対応":replies[mode-1]+"率");
  });
  box.append(header);
  for (const [i,n] of sizes.entries()) {
    const p=actions[i+1],reply=point.replies[s][i];
    const frequency=!p && reply?"<0.1%":pct(p);
    // Fold and call are recorded to six decimals. Raise includes shoves
    // and is not an available action against a shove.
    const values=reply?[...reply,n==="All-in"?null:Math.max(0,Math.round(1e6*(1-reply[0]-reply[1]))/1e6)]:null;
    const row=reply?button("",()=>show(path,s,n),"response-link"):el("div","response-link");
    const caption=players[s]+" "+size(n)+"　ベット率 "+frequency;
    const text=values?players[1-s]+" "+values.map((v,j)=>v==null?"":replies[j]+" "+pct(v)).join(" ").trim():"";
    row.title=caption+"　"+text;
    if (reply) {
      row.setAttribute("aria-label",players[s]+"の"+size(n)+"に対する"+players[1-s]+"のアクション表");
      row.setAttribute("aria-description","ベット率 "+frequency+"　"+text);
      row.dataset.path=path;
      row.dataset.action=(s?"X-":"")+(n==="All-in"?"J":"B"+n);
    }
    row.classList.toggle("rare-bet",p<rareReach);
    const label=el("span","bet-label",size(n));
    label.style.setProperty("--action",colors[i+1]);
    const use=el("span","bet-use",frequency);
    const fill=el("i");
    fill.style.width=p*100+"%";
    fill.style.background=colors[i+1];
    use.append(fill);
    const plot=el("span","reply-plot");
    plots.push(mode=>plot.replaceChildren(replyPlot(values,mode)));
    row.append(label,use,plot);
    box.append(row);
  }
  return box;
}

function betGroups({index,turn,row},seat,inspect) {
  const panel=el("details","turn-groups");
  panel.append(el("summary","","役・ドロー別"));
  panel.ontoggle=()=>{
    if (!panel.open || panel.childElementCount>1) return;
    const board=turn.board.map(c=>cards.indexOf(c));
    const hands=turnDecision(index,turn,row,seat).map(r=>({...r,...features(board,r.combo)}));
    const select=el("select");
    select.setAttribute("aria-label",players[seat]+"のベット額");
    select.add(new Option("全ベット","0"));
    for (const [i,amount] of turn.sizes.entries()) select.add(new Option(size(amount),i+1));
    const bar=el("div","section-title"),report=el("div");
    let key="made";
    function draw() {
      const j=+select.value;
      const rows=hands.map(r=>({...r,chosen:r.weight*(j?r.mix[j]:1-r.mix[0])}));
      const total=rows.reduce((v,r)=>v+r.chosen,0);
      const classes=groups({rows,total},key);
      const values=classes.map(g=>{
        const label=el("span","group-name",g.name);
        if (g.chosen>0) {
          const {combo}=largest(g.items,r=>r.chosen);
          const chip=button("",inspect(seat,combo));
          chip.setAttribute("aria-label",players[seat]+" "+combo.name+"を比較");
          chip.append(...pair(combo));
          label.append(chip);
        }
        return [label,pct(g.weight),pct(g.rate),pct(g.chosen).slice(0,-1)];
      });
      report.replaceChildren(
        grid([key==="made"?"役":"ドロー","構成比","ベット率","寄与 (pt)"],values));
    }
    select.onchange=draw;
    bar.append(segments(["役","ドロー"],0,i=>{key=i?"draw":"made";draw();},"ベットを分類する基準"),select);
    panel.append(bar,report);
    draw();
  };
  return panel;
}

function lineHeading(turn,i) {
  const h=el("h3","line-heading");
  const line=turn.lines[i];
  h.append(historyLabel(line),el("span","",bb(line.pot)));
  return h;
}

export const betModes=["all",...replies.map(x=>x.toLowerCase()),"values"];

export function betsReport(ctx,inspect,show,view,onMode) {
  const {river,row,index,turn}=ctx;
  const root=el("div","bet-report"),plots=[];
  const labels=["全体",...replies,"数値"];
  const update=i=>{
    view.replyMode=i;
    for (const draw of plots) draw(i);
  };
  const legend=segments(labels,view.replyMode??0,i=>{update(i);onMode();},"相手の応答");
  legend.classList.add("reply-mode");
  replyColors.forEach((color,i)=>{
    legend.children[i+1].classList.add("reply-key");
    legend.children[i+1].style.setProperty("--action",color);
  });
  root.append(legend);
  const sections=el("div","bet-sections");
  for (const seat of [0,1]) {
    const section=el("section","bet-section");
    const title=el("h3","bet-title eq-seat-"+seat);
    if (seat) title.append(el("small","","BBチェック後の"));
    const responder=el("span",""," → "+players[1-seat]+"の対応");
    plots.push(mode=>responder.hidden=mode!==4);
    title.append(el("strong","",players[seat]),seat?"":"のベット",responder);
    const check=point=>el("small","check-rate",players[seat]+" Check "+pct(point.actions[seat][0]));
    if (!river) title.append(check(row));
    section.append(title);
    const pair=el("div","bet-pair");
    for (const path of river?[0,1]:[0]) {
      const column=el("div","actions");
      const point=path?row.other:row;
      if (river) {
        const head=lineHeading(turn,path);
        head.append(check(point));
        column.append(head);
      }
      const sizes=river?turn.lines[path].sizes:turn.sizes;
      column.append(response(point,sizes,seat,path,show,plots));
      if (!river) column.append(betGroups(ctx,seat,inspect));
      pair.append(column);
    }
    section.append(pair);
    sections.append(section);
  }
  root.append(sections);
  if (river) {
    const links=el("div","bet-pair replays");
    turn.lines.forEach((line,i)=>{
      const link=el("a","replay");
      link.append(historyLabel(line)," リバー解析");
      link.href="./river.html#runout/"+[index.id,turn.board[3],row.card,i].join("/");
      links.append(link);
    });
    root.append(links);
  }
  update(view.replyMode??0);
  return root;
}

function madeMass(board,seat) {
  const result=new Map(),indices=board.map(c=>cards.indexOf(c));
  for (const r of seat.rows) {
    if (r.equity<strongThreshold-1e-12) continue;
    const made=features(indices,r.combo).made;
    result.set(made,(result.get(made)||0)+r.weight);
  }
  return result;
}

export function strongGroups(boards,seats) {
  const [a,b]=seats.map((s,i)=>madeMass(boards[i],s));
  return [...new Set([...a.keys(),...b.keys()])].map(k=>[k,a.get(k)||0,b.get(k)||0])
    .sort((x,y)=>Math.abs(y[2]-y[1])-Math.abs(x[2]-x[1]) || y[1]-x[1]);
}

function holdingStrategy(ctx,seat,name,open) {
  const {turn,index,board,row}=ctx;
  const start=index.turns.find(t=>t.card===board[3]);
  const hands=turnDecision(index,turn,start,seat);
  const group=relatedActions(board,row,hands).get(name);
  const body=el("div","holding-strategy"),line=el("div","turn-path");
  line.append(...index.flop.map(c=>card(c,true)),historyLabel({size:index.cb}),card(board[3],true));
  if (seat) line.append(el("span","","BB Check"));
  body.append(line);
  if (group) {
    const who=players[seat];
    const labels=["Check",...turn.sizes.map(x=>typeof x==="number"?"Bet "+size(x):x)];
    const colors=openColors(turn.sizes);
    const rows=group.mix.map((p,i)=>{
      const value=meter(p,seat);
      value.style.setProperty("--seat",colors[i]);
      return [labels[i],value];
    });
    body.append(mixBar(group.mix,colors),grid([who+"のレンジ内",pct(group.share)],rows,"holding-mix"));
  } else body.append(caption("このハンドの戦略データはありません。"));
  open(players[seat]+" "+name+"｜ターン",body);
}

export function handsReport(ctx,open) {
  const {river,profiles,priors,turn,board,selection}=ctx;
  const root=document.createDocumentFragment(),bar=el("div","section-title");
  const view=el("div","hand-report");
  const boards=river?[board,board]:[board.slice(0,3),board];
  const labels=river?turnNames(turn):["フロップ",symbol(board[3])];
  const indices=board.map(c=>cards.indexOf(c));
  function redraw(s) {
    selection.seat=s;
    const seats=(river?profiles:[priors[0],profiles[0]]).map(p=>p.seats[s]);
    const groups=strongGroups(boards,seats);
    const total=seats.map(p=>p.strong);
    const related=relatedHands(board,ctx.row,seats).map(([name,...mass])=>{
      const label=button(name,()=>holdingStrategy(ctx,s,name,open),"holding-action");
      label.setAttribute("aria-label",players[s]+" "+name+"のターン戦略");
      label.setAttribute("aria-haspopup","dialog");
      label.append(el("span","","›"));
      return [label,...mass];
    });
    const stats=el("div","range-breakdown"),single=el("div","single-hand");
    view.replaceChildren(stats,single);
    const relatedTitle=el("h3","",symbol(ctx.row.card)+"に関連するハンド");
    relatedTitle.append(el("small","","保有率・重複あり"));
    stats.append(el("h3","","EQ "+strong+"以上のハンド"),
      compare(labels,[["合計",...total],...groups]),
      relatedTitle,
      compare(labels,related));
    const hands=el("select");
    hands.setAttribute("aria-label","ハンドを選択");
    const strip=el("div","suits"),box=el("div","one-hand");
    const mix=river?null:turnMix(turn,s);
    const rows=new Map();
    for (const seat of river?seats:[seats[1]]) for (const r of seat.rows) rows.set(r.combo.id,r.combo);
    const all=[...rows.values()].sort((a,b)=>a.id-b.id);
    const names=new Set(all.map(c=>c.hand));
    for (const name of names) hands.add(new Option(name,name));
    const control=el("div","section-title hand-picker");
    control.append(el("h3","","コンボ別"),hands);
    single.append(control,strip,box);
    function show(combo) {
      const type=features(indices,combo);
      const boardClass=type.made+(type.tags.length?"・"+type.tags.join("・"):"");
      const q=seats.map(seat=>handEquity(seat,combo.name));
      box.replaceChildren(el("p","",boardClass),grid(["",...labels],
        [["EQ",...q.map(v=>v?pct(v.equity):"—")],["レンジ内の割合",...q.map(v=>v?pct(v.weight):"—")]]));
      const p=mix?.get(combo.id);
      if (p) {
        const colors=openColors(turn.sizes);
        const keys=["Check",...turn.sizes.map(size)].map((name,i)=>{
          const key=el("span","move-key",name);
          key.style.setProperty("--action",colors[i]);
          return key;
        });
        box.append(el("h3","",s?"BBチェック後のBTN":"BB"),mixBar(p,colors),grid(keys,[p.map(pct)]));
      }
      if (!river && !p) box.append(caption("戦略データなし"));
    }
    function choose(combo,remember=true) {
      if (remember) selection.combos[s]=combo;
      hands.value=combo.hand;
      strip.replaceChildren(...all.filter(c=>c.hand===combo.hand).map(c=>{
        const b=button("",()=>choose(c));
        b.append(...pair(c));
        b.setAttribute("aria-label",c.name);
        return press(b,combo.id===c.id);
      }));
      show(combo);
    }
    // Prefer a hand with a meaningful reach on each side, then a large
    // movement. A hand dealt on the turn must survive the new card.
    const left=new Map(seats[0].rows.map(r=>[r.combo.id,r]));
    const best=largest(seats[1].rows,r=>{
      const a=left.get(r.combo.id);
      return a?Math.abs(r.equity-a.equity)*Math.min(r.weight,a.weight):-1;
    });
    hands.onchange=()=>choose(all.find(c=>c.hand===hands.value));
    const chosen=selection.combos[s];
    if (chosen && !rows.has(chosen.id)) {
      const dead=indices.includes(chosen.a)||indices.includes(chosen.b);
      const option=new Option("ハンドを選択","",true,true);
      option.disabled=true;
      hands.add(option,0);
      const unavailable=el("p","unavailable");
      unavailable.append(...pair(chosen),el("span","",dead?"ボードと重複":"レンジ外"));
      box.append(unavailable);
    } else choose(chosen||best.combo,false);
  }
  const seat=selection.seat;
  bar.append(segments(players,seat,redraw,"内訳を見る席"));
  root.append(bar,view);
  redraw(seat);
  return root;
}

export function chartReport(ctx,inspect,view) {
  const {river,profiles,priors,turn,board}=ctx;
  const charts=river?profiles:[priors[0],profiles[0]];
  const root=document.createDocumentFragment(),bar=el("div","chart-tools");
  const pairBox=el("div","sides");
  const controllers=[];
  const zoom=segments(["全体","上位"+tail],view.upper?1:0,i=>{
    for (const c of controllers) c.redraw(i===1);
  },"チャートの範囲");
  bar.append(el("span","axis-name","対レンジEQ"),zoom);
  for (const [i,profile] of charts.entries()) {
    const column=el("div","curve");
    const comparison={
      bind(controller) {controllers[i]=controller;},
      onPoint(q) {controllers[1-i].point(q);}
    };
    const title=river?lineHeading(turn,i):el("h3","line-heading",i?"ターン "+symbol(board[3]):"フロップ");
    const plot=equityChart(profile,{comparison,view,inspect:river||i?inspect:null});
    const seats=profile.seats;
    const stats=grid(["","BB","BTN"],[
      ["上位"+tail+"の平均EQ",...seats.map(s=>pct(s.top))],
      ["EQ "+strong+"以上の割合",...seats.map(s=>pct(s.strong))]
    ],"tails");
    column.append(title,plot,stats);
    pairBox.append(column);
  }
  root.append(bar,pairBox);
  if (river) {
    const before=priors.map(p=>p.seats[1].mean);
    const after=profiles.map(p=>p.seats[1].mean);
    const change=compare(turnNames(turn),[
      ["リバー直前",...before], [symbol(board[4])+"の後",...after],
      ["変化",after[0]-before[0],after[1]-before[1],points]
    ]);
    change.tHead.rows[0].cells[0].textContent="BTN EQ";
    root.append(change);
  }
  return root;
}

export function qualityReport({index,turn,river,row,book}) {
  const root=el("div","conditions");
  const lines=river?turn.lines:[index.start];
  const points=river?[row,row.other]:[row];
  const target=book.targetPercent[river?2:1];
  root.append(grid(["プリフロップ","BTN vs BB"],[
    ["オープン",bb(book.open)], ["スタック",bb(book.stack)],
    ["レーキ",pct(book.rake)+"  /  上限 "+bb(book.cap)]
  ]));
  const label=line=>river?lineLabel(line):"ターン";
  const lineRows=[[lineLabel({size:index.cb}),pct(index.start.reach)]];
  if (river) for (const l of lines) lineRows.push([lineLabel(l),pct(l.reach)]);
  root.append(grid(["アクション","各ストリートでの頻度"],lineRows),
    caption("X チェック　B ベット（ポット比）　C コール"),
    caption("BBから行動。BTNのベットはオールインを除く最多サイズ。"),
    grid(["局面","ポット","残り","反復","誤差"],lines.map((l,i)=>[
      label(l),bb(l.pot),bb(l.stack),points[i].steps+"回",points[i].gap.toFixed(3)+"%"])),
    caption("誤差は両者が最善応答で改善できるEVの合計（ポット比）。目標 "+target+"%以下。"),
    caption("フロップはターンまで、ターンはリバーまで先読み。次のカードごとに解き直しています。"),
    caption("EQは以降のベットを含まないショーダウンの取り分。引き分けは折半。"),
    caption("平均は出現率で加重。差は右の列から左の列を引き、最後に丸めています。"));
  if (lines.some(l=>l.reach<rareReach) || index.start.reach<rareReach)
    root.append(el("p","warn","到達率が0.1%未満のラインを含みます。"));
  return root;
}
