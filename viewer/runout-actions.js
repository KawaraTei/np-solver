import {bb,pct} from "./strategy.js";
import {classes} from "./river-cards.js";
import {decodeRows,handRows,label,players,rareReach} from "./board-data.js";
import {el,button,press,pair,actionColors,colorBar} from "./board-ui.js";
import {grid,segments,mixBar} from "./runout-report.js";
import {riverStrategy} from "./runout-solve.js";
import {lineLabel} from "./runout-data.js";

const fixed=n=>(Math.abs(n)<.005?0:n).toFixed(2).replace("-","−");
const code=a=>a.move==="Check"?"X":a.move==="Jam"?"J":a.move[0]+a.pct;
const name=a=>a.move==="Jam"?"All-in":a.pct?a.move+" "+a.pct+"%":a.move;

function amount(a,node) {
  if (a.move==="Fold"||a.move==="Check") return "";
  if (a.move==="Call") return "+"+bb(a.to-node.paid);
  return (node.facing>node.paid?"計":"")+bb(a.to);
}

function handPanel(node,colors,group,pick,select) {
  const body=el("div","play-hand");
  if (!group) {
    body.append(el("p","absent",pick.hand+" はこのレンジにありません。"));
    return body;
  }
  const active=group.mixes.find(m=>m.combo.name===pick.combo);
  const title=el("div","pick-line");
  const whole=press(button(group.name+" 全体",()=>select(group.name)),!pick.combo);
  title.append(whole,el("span","","レンジの"+pct(group.weight)));
  const strip=el("div","combo-list");
  for (const item of group.mixes) {
    const chip=press(button("",()=>select(group.name,item===active?null:item.combo.name)),item===active);
    chip.setAttribute("aria-label",item.combo.name);
    chip.append(...pair(item.combo),mixBar(item.mix,colors));
    strip.append(chip);
  }
  body.append(title,strip);
  if (pick.combo&&!active) {
    body.append(el("p","absent","選択したコンボはこのレンジにありません。"));
    return body;
  }
  const selection=active||group;
  const who=el("span","pick-name");
  if (active) who.append(...pair(active.combo));
  else who.textContent=group.name;
  const value=active?active.mix.reduce((s,x,i)=>s+x*active.ev[i],0):group.value;
  const v=el("div","pick-value");
  v.append(el("span","","平均EV"),el("strong","",fixed(value)+"bb"));
  const cells=node.actions.map((a,i)=>{
    const item=el("span","pick-move",name(a));
    item.style.setProperty("--action",colors[i]);
    return [item,pct(a.frequency),pct(selection.mix[i]),fixed(selection.ev[i])];
  });
  const comparison=el("div","mix-comparison");
  const full=el("div"),chosen=el("div");
  full.append("レンジ",mixBar(node.actions.map(a=>a.frequency),colors));
  chosen.append(who.cloneNode(true),mixBar(selection.mix,colors));
  comparison.append(full,chosen);
  body.append(v,comparison,grid(["アクション","レンジ",who,"EV (bb)"],cells,"pick-mixes"));
  return body;
}

// Name actions by their meaning, never by the offset in a different
// betting tree. A short stack may merge several raises into one shove.
function follow(street,trail) {
  let node=street.nodes[0];
  const taken=[];
  for (const key of trail) {
    const action=node.actions.find(a=>code(a)===key);
    if (action?.next==null || !street.nodes[action.next]?.reach) break;
    taken.push({seat:players[node.actor],action});
    node=street.nodes[action.next];
  }
  return {node,taken};
}

export function strategyPanel(root,{read,detail,clear,advance,remember}) {
  let controller,current,street,trail=[],pick,turnBet,previous;
  const solved=new Map();

  function cancel() {
    controller?.abort();
    controller=null;
  }

  function select(hand,combo) {
    pick=hand?{hand,combo}:null;
    for (const b of root.querySelectorAll(".matrix button:enabled")) press(b,b.textContent===hand);
    if (pick) showPick();
    else clear();
  }

  function showPick() {
    const {node,colors,hands,taken}=current;
    const title=players[node.actor]+" ・ "+pick.hand;
    const body=handPanel(node,colors,hands.get(pick.hand),pick,select);
    const line=[previous,...taken.map(({seat,action})=>seat+" "+name(action))];
    body.prepend(el("div","pick-history",line.join("  ›  ")));
    detail(title,body,()=>select(null));
  }

  function path(next) {
    trail=next;
    pick=null;
    clear();
    if (street) draw();
  }

  function draw() {
    const {node,taken}=follow(street,trail);
    if (trail.length!==taken.length) pick=null;
    trail=trail.slice(0,taken.length);
    remember(trail);
    const hands=handRows(node.rows??decodeRows(street,node));
    const colors=actionColors(node);
    current={hands,node,colors,taken};
    const bar=el("div","decision");
    bar.append(el("h2","","アクション表"));
    const tabs=segments(["BB","BBチェック後のBTN"],taken.length,i=>path(i?["X"]:[]),"手番");
    if (node.facing===node.paid) bar.append(tabs);
    else {
      const trace=el("div","trace");
      taken.forEach(({seat,action},i)=>{
        const move=action.move==="Jam"?"All-in":code(action);
        const b=button("‹ "+seat+" "+move,()=>path(trail.slice(0,i)));
        b.title=seat+"の判断に戻る";
        b.setAttribute("aria-label",seat+" "+name(action)+" の前に戻る");
        trace.append(b);
      });
      trace.append(el("strong","",players[node.actor]+"の判断"));
      bar.append(trace);
    }
    const pot=el("span","node-pot","ポット ");
    pot.append(el("strong","",bb(street.pot+node.paid+node.facing)));
    bar.append(pot);
    const menu=el("div","play-choices");
    menu.setAttribute("aria-label",players[node.actor]+"のアクション頻度");
    node.actions.forEach((a,i)=>{
      let open;
      if (a.next!=null&&street.nodes[a.next].reach) open=()=>path([...trail,code(a)]);
      else if (street.board.length===4) {
        if (a.move==="Check" && node.actor===1) open=()=>advance(0);
        if (a.move==="Call" && trail.join("-")==="X-B"+turnBet) open=()=>advance(1);
      }
      const cell=open?button("",open):el("div");
      cell.className="play-choice";
      const caption=name(a);
      const number=amount(a,node);
      const hint=number|| (open&&a.next==null?"リバー":"");
      cell.style.setProperty("--action",colors[i]);
      cell.append(el("span","",caption),el("strong","",pct(a.frequency)),el("small","",hint));
      cell.title=label(a,node)+(number&&a.pct?" "+number:"");
      if (open) {
        const next=a.next==null?"リバー":players[1-node.actor]+"の応答";
        cell.title+="・"+next;
        cell.setAttribute("aria-label",caption+" "+pct(a.frequency)+" "+next);
      }
      menu.append(cell);
    });
    const matrix=el("div","matrix");
    matrix.setAttribute("aria-label",players[node.actor]+"のアクション表");
    for (const hand of classes) {
      const g=hands.get(hand);
      const b=button(hand,()=>select(pick?.hand===hand?null:hand));
      if (g) {
        press(b,pick?.hand===hand);
        b.style.background=colorBar(g,colors);
        b.classList.toggle("faint",g.weight<.0001);
        b.title=hand+"　"+node.actions.map((a,i)=>name(a)+" "+pct(g.mix[i])).join(" ／ ");
        b.setAttribute("aria-label",b.title);
      } else b.disabled=true;
      matrix.append(b);
    }
    root.replaceChildren(bar,menu,mixBar(node.actions.map(a=>a.frequency),colors),matrix);
    if (node.reach<rareReach) root.append(el("div","rare-node","到達率 "+pct(node.reach)));
    if (pick) showPick();
    else clear();
  }

  async function show(ctx,requested=trail,keep=false) {
    cancel();
    controller=new AbortController();
    const {signal}=controller;
    if (!keep) pick=null;
    clear();
    trail=requested;
    street=current=null;
    turnBet=ctx.turn.lines[1].size;
    previous=ctx.river?"ターン "+lineLabel(ctx.turn.lines[ctx.path]):"フロップ "+lineLabel({size:ctx.index.cb});
    const {row,example,board,river}=ctx;
    const key=board.join("")+"/"+ctx.path;
    const pending=el("div","play-loading");
    pending.setAttribute("role","status");
    pending.append(el("span","",river?"リバーを計算中…":"アクション表を読み込み中…"));
    root.replaceChildren(pending);
    try {
      let data;
      if (river) {
        if (!solved.has(key)) {
          const result=await riverStrategy(ctx,signal);
          if (signal.aborted) return;
          if (solved.size>=2) solved.delete(solved.keys().next().value);
          solved.set(key,result);
        }
        data=solved.get(key);
      } else {
        data=await read(example.turnFiles[row.card]);
        if (data.source!==row.file || data.board.join("")!==board.join(""))
          throw Error("選んだターンとアクション表が一致しません。");
      }
      if (signal.aborted) return;
      street=data;
      draw();
    } catch(e) {
      if (signal.aborted) return;
      const error=el("div","play-error");
      error.setAttribute("role","alert");
      error.append(el("p","",e.message),button("再試行",()=>show(ctx,trail),"text-action"));
      root.replaceChildren(error);
    }
  }
  function history() {
    if (!current) return [];
    const actions=current.taken.map(({seat,action})=>[seat,name(action)]);
    actions.push([players[current.node.actor],"手番"]);
    return actions;
  }
  return {show,cancel,path,history};
}
