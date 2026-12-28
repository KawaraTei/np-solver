import {bb,pct} from "./strategy.js";
import {cards,symbol} from "./river-cards.js";
import {players,rareReach} from "./board-data.js";
import {features,groups} from "./board-study.js";
import {button,el,press,pair} from "./board-ui.js";
import {strongThreshold,handEquity} from "./range-equity.js";
import {equityChart} from "./equity-chart.js";
import {averages,weighted} from "./runout-types.js";
import {turnDecision,turnMix,lineLabel} from "./runout-data.js";

const strong=100*strongThreshold+"%";
const size=x=>typeof x==="number"?x+"%":x;
const caption=text=>el("p","caption",text);
const heading=text=>el("h2","",text);
const routes=turn=>"ターン　① 両者チェック　② "+size(turn.lines[1].size)+"にコール";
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
  for (const h of headers) head.append(el("th","",h));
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
    return [label,format(a),format(b),format===bb?"—":delta];
  }),"comparison");
}

export function compareReport(ctx) {
  const {river,row,turn,index,priors,rows}=ctx;
  const root=document.createDocumentFragment();
  const title=el("div","section-title");
  title.append(heading(river?"同じリバーでの経路差":"ターン49枚との比較"));
  root.append(title);
  if (river) {
    const [a,b]=turn.lines;
    const [q,r]=priors.map(p=>p.seats[1].mean);
    const m=row.other;
    root.append(caption("ターンはBBチェックから、① BTNもチェック、② BTN "+size(b.size)+"にBBコール。差は②−①です。"),
      compare(["①チェック","②コール"],[
        ["経路の頻度",a.reach,b.reach],["ポット",a.pot,b.pot,bb],
        ["直前のBTN勝率",q,r],["リバーのBTN勝率",row.eq,m.eq],
        ["この1枚の効果",row.eq-q,m.eq-r,points],
        ["BTN "+strong+"以上",row.strong[1],m.strong[1]],
        ["BB "+strong+"以上",row.strong[0],m.strong[0]],
        ["BB 先打ち",row.lead,m.lead],["BTN ベット",row.bet,m.bet]
      ]));
  } else {
    const [eq,lead,bet]=averages(rows);
    root.append(caption("フロップでこの経路を通る頻度は"+pct(index.start.reach)+"。ポットは"+bb(index.start.pot)+"です。"),
      compare(["全体平均",symbol(row.card)],[
        ["BTN 勝率",eq,row.eq],
        ["BTN "+strong+"以上",weighted(rows,r=>r.strong[1]),row.strong[1]],
        ["BB "+strong+"以上",weighted(rows,r=>r.strong[0]),row.strong[0]],
        ["BB 先打ち",lead,row.lead],["BTN ベット",bet,row.bet]
      ]),caption("平均は各カードの出現確率で加重。差は"+symbol(row.card)+"から平均を引いた値です。"));
  }
  root.append(caption("「"+strong+"以上」は相手レンジへの勝率が"+strong+"以上の手の割合。BTNのベット率はBBチェック後。"));
  return root;
}

function largest(rows,value) {
  return rows.reduce((a,b)=>value(a)>=value(b)?a:b);
}

export function guideReport(ctx) {
  const {river,row,rows,priors,turn,index,jump}=ctx;
  const root=document.createDocumentFragment();
  const add=text=>root.append(el("p","",text));
  const c=symbol(row.card);
  const eq=priors[0].seats[1].mean;
  root.append(heading(river?"経路による差の読み方":c+"での変化"));
  if (river) {
    const b=priors[1].seats[1].mean;
    const effect=(row.other.eq-b)-(row.eq-eq);
    add("BTNの勝率差は、ターン終了時に"+points(b-eq)+"。"+c+"が落ちた後は"+points(row.other.eq-row.eq)+"です。");
    add(c+"による変化は①で"+points(row.eq-eq)+"、②で"+points(row.other.eq-b)+"。この1枚が経路間の差に加えた分は"+points(effect)+"です。");
    const delta=row.other.strong[1]-row.strong[1];
    add("②では①に比べて、BTNの勝率"+strong+"以上の手の割合が"+points(delta)+"、BBチェック後のベット率が"+points(row.other.bet-row.bet)+"。両者のレンジとポットの大きさがともに変わります。");
  } else {
    const [,lead,bet]=averages(rows);
    add("BTNの平均勝率は、フロップでBBがコールした直後に"+pct(eq)+"。"+c+"で"+pct(row.eq)+"（"+points(row.eq-eq)+"）になります。");
    const first=Math.abs(row.lead-lead)>Math.abs(row.bet-bet);
    const metric=first?"lead":"bet",average=first?lead:bet;
    const rule=first?"BBの先打ち":"BBチェック後のBTNのベット";
    const pick=largest(rows,r=>Math.abs(r[metric]-row[metric]));
    add(rule+"は全ターン平均"+pct(average)+"に対し、"+c+"では"+pct(row[metric])+"。最も差のある"+symbol(pick.card)+"では"+pct(pick[metric])+"です。");
    root.append(button(symbol(pick.card)+"のターンを開く",()=>jump(pick.card),"text-action"));
  }
  const candidate=largest(river?rows:turn.lines[0].rivers,r=>{
    const other=river?r.other:turn.lines[1].rivers.find(s=>s.card===r.card);
    return Math.abs(other.eq-r.eq);
  });
  const m=river?candidate.other:turn.lines[1].rivers.find(s=>s.card===candidate.card);
  const name=symbol(candidate.card);
  add("このターンでBTNの勝率が経路によって最も分かれるリバーは"+name+"。両者チェックで"+pct(candidate.eq)+"、"+size(turn.lines[1].size)+"にコールで"+pct(m.eq)+"です。");
  if (!river || candidate.card!==row.card)
    root.append(button(name+"のリバーを開く",()=>jump(turn.board[3],candidate.card),"text-action"));
  const link=el("a","text-action","フロップのアクション表");
  link.href="./boards.html#"+index.id+"/"+index.path.slice(0,-1);
  root.append(link);
  return root;
}

function response(point,sizes,s,root) {
  const rows=sizes.map((n,i)=>{
    const p=point.actions[s][i+1], reply=point.replies[s][i];
    // A nonempty response records positive reach before rounding to 6
    // decimals. Do not present it as a reply to a zero-frequency bet.
    const frequency=!p && reply?"<0.1%":pct(p);
    if (!reply) return [size(n),frequency,"—","—","—"];
    const raised=Math.max(0,Math.round(1e6*(1-reply[0]-reply[1]))/1e6);
    return [size(n),frequency,...reply.map(pct),n==="All-in"?"—":pct(raised)];
  });
  root.append(el("h3","",s?"BBチェック後のBTN":"BBの先打ち"),
    caption("チェック "+pct(point.actions[s][0])+"　ベット "+pct(s?point.bet:point.lead)),
    grid(["額","ベット率","Fold","Call","Raise"],rows,"responses"));
}

function betGroups({index,turn,row},seat,inspect) {
  const panel=el("details","turn-groups");
  panel.append(el("summary","",players[seat]+"の役・ドロー別のベット率"));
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
        caption((seat?"BBチェック後のBTN":"BBの先打ち")+"　"+select.selectedOptions[0].text+" "+pct(total)),
        grid([key==="made"?"役":"ドロー","構成比","選択率","寄与 (pt)"],values),
        caption("構成比はこの判断での手の割合、選択率はその中で"+(j?"選んだ額を":"")+"ベットする割合です。両者の積が全体のベット率への寄与です。手札を押すと各グループでベットに最も多く使う例を確認できます。"));
    }
    select.onchange=draw;
    bar.append(segments(["役","ドロー"],0,i=>{key=i?"draw":"made";draw();},"ベットを分類する基準"),select);
    panel.append(bar,report);
    draw();
  };
  return panel;
}

export function betsReport(ctx,inspect) {
  const {river,path,row,index,turn}=ctx;
  const root=document.createDocumentFragment();
  const line=river?turn.lines[path]:index.start;
  const p=river && path?row.other:row;
  root.append(heading("ベット額と相手の対応"));
  if (river) root.append(caption("ターンの進め方を選んでリバーを比較します。"));
  root.append(caption("ポット "+bb(line.pot)+"　残り "+bb(line.stack)));
  for (const s of [0,1]) {
    response(p,river?line.sizes:turn.sizes,s,root);
    if (!river) root.append(betGroups(ctx,s,inspect));
  }
  root.append(caption("右の3列は相手がその額にどう対応するかを示します。Raiseはオールインを含み、「—」は該当なしです。まれな額への対応は参考値です。"));
  if (river) {
    const link=el("a","replay","この経路をリバー解析で開く");
    link.href="./river.html#runout/"+[index.id,turn.board[3],row.card,path].join("/");
    root.append(link);
  }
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

export function handsReport(ctx,selected) {
  const {river,profiles,priors,turn,board}=ctx;
  const root=document.createDocumentFragment(),bar=el("div","section-title");
  const view=el("div","hand-report");
  const boards=river?[board,board]:[board.slice(0,3),board];
  const labels=river?["①チェック","②コール"]:["直前",symbol(board[3])];
  const indices=board.map(c=>cards.indexOf(c));
  function redraw(s) {
    const seats=(river?profiles:[priors[0],profiles[0]]).map(p=>p.seats[s]);
    const groups=strongGroups(boards,seats);
    const total=seats.map(p=>p.strong);
    view.replaceChildren(...(river?[caption(routes(turn))]:[]),
      caption(players[s]+"の全レンジに占める、勝率"+strong+"以上の手の割合です。"),
      compare(labels,[["合計",...total],...groups]));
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
    control.append(el("h3","","手札別の比較（全レンジ）"),hands);
    view.append(control,strip,box);
    function show(combo) {
      const type=features(indices,combo);
      const boardClass=type.made+(type.tags.length?"・"+type.tags.join("・"):"");
      const q=seats.map(seat=>handEquity(seat,combo.name));
      const headings=river?["①両者チェック","②"+size(turn.lines[1].size)+"にコール"]:labels;
      box.replaceChildren(el("p","",boardClass),grid(["",...headings],
        [["勝率",...q.map(v=>v?pct(v.equity):"—")],["手の割合",...q.map(v=>v?pct(v.weight):"—")]]));
      const p=mix?.get(combo.id);
      if (p) box.append(caption(s?"BBチェック後のBTNの選択":"BBの最初の選択"),
        grid(["Check",...turn.sizes.map(size)],[p.map(pct)]));
      if (q.some(v=>!v)) box.append(caption("「—」はその経路で残らない手です。"));
      if (!river && !p) box.append(caption("この手の戦略は集計対象外です。"));
    }
    function choose(combo) {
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
    const chosen=selected?.seat===s && rows.get(selected.combo.id);
    choose(chosen||best.combo);
  }
  const seat=selected?.seat??1;
  bar.append(heading("強い手の内訳"),segments(players,seat,redraw,"内訳を見る席"));
  root.append(bar,view);
  redraw(seat);
  return root;
}

export function chartReport(ctx,switchPath,inspect) {
  const {river,profiles,priors,turn,path}=ctx;
  const root=document.createDocumentFragment(),frame=el("div");
  const view={};
  const current=i=>equityChart(!river && !i?priors[0]:profiles[river?i:0],{
    view,inspect:river||i?inspect:null
  });
  root.append(heading("エクイティチャート"));
  function select(i) {
    frame.replaceChildren(current(i));
    if (river) switchPath(i);
  }
  if (river) root.append(caption("ターンの経路を選ぶとベット表も切り替わります。"));
  const labels=river?["① 両者チェック","② "+size(turn.lines[1].size)+"にコール"]:["ターン直前",symbol(turn.board[3])+"が出た後"];
  root.append(segments(labels,river?path:1,select,river?"ターンの経路":"ターンが出る前と後"),frame);
  frame.replaceChildren(current(river?path:1));
  return root;
}

export function qualityReport({index,turn,river,row,book}) {
  const root=document.createDocumentFragment();
  const lines=river?turn.lines:[index.start];
  const points=river?[row,row.other]:[row];
  const target=book.targetPercent[river?2:1];
  if (lines.some(l=>l.reach<rareReach) || index.start.reach<rareReach)
    root.append(el("p","warn","出現の少ない経路です。頻度の小さな差は参考値です。"));
  if (points.some(p=>p.gap>target)) root.append(el("p","warn","収束の目標を超えた差が残っています。"));
  const how=el("details");
  how.append(el("summary","","経路・精度・計算条件"));
  const add=text=>how.append(el("p","",text));
  add("BTN "+bb(book.open)+"、SBフォールド、BBコール。フロップとターンではBBチェック後にBTNが最もよく使うベット額を採用します。オールインは除きます。");
  add("フロップの経路の頻度は"+pct(index.start.reach)+"。ターンの経路の頻度はそのターンが出た後の値です。勝率は後の賭けを含まないエクイティです。");
  add("勝率と手の割合は各ストリートの開始時点で比較します。差は表示用に丸める前の値で計算します。");
  add("新しいカードごとに両者のレンジ、ポット、残りスタックを引き継いで解き直しました。通常表のフロップはターンの賭けまで、ターンはリバーの賭けまで先読みします。");
  add("両者がそれぞれ最善応答に変えた場合の利得の合計を、開始ポット比で記載します。目標は"+target+"%以下です。");
  for (const [i,p] of points.entries())
    add((river?lineLabel(lines[i]):"ターン")+"　"+p.steps+"回、"+p.gap.toFixed(3)+"%");
  add("レーキ "+pct(book.rake)+"、上限 "+bb(book.cap)+"。ベット表はごく低い頻度の手を間引きます。勝率はカードを配る直前の重みを使います。");
  root.append(how);
  return root;
}
