import {pct} from "./strategy.js";
import {symbol} from "./river-cards.js";
import {button,card,el,press} from "./board-ui.js";
import {getStudy,getTurn,riverRows,turnRows} from "./runout-data.js";
import {representatives,types,weighted} from "./runout-types.js";
import {segments,points} from "./runout-report.js";
import {runoutNote} from "./runout-notes.js";
import {strongThreshold} from "./range-equity.js";
import {rareReach} from "./board-data.js";

const cut=100*strongThreshold+"%";
const metrics={
  eq:{label:"BTN勝率",value:r=>r.eq},
  lead:{label:"BB先打ち",value:r=>r.lead},
  bet:{label:"BTNベット",value:r=>r.bet,weight:r=>1-r.lead},
  btn:{label:"BTN "+cut+"以上",value:r=>r.strong[1]},
  bb:{label:"BB "+cut+"以上",value:r=>r.strong[0]},
  chance:{label:"出現率",value:r=>r.chance}
};
export function selector(name,options) {
  const box=el("select");
  box.setAttribute("aria-label",name);
  for (const [value,text] of Object.entries(options)) box.add(new Option(text,value));
  return box;
}
export function metricPicker(chance) {
  const keys=Object.keys(metrics).filter(k=>chance || k!=="chance");
  return selector("比較する値",Object.fromEntries(keys.map(k=>[k,metrics[k].label])));
}
export const metricValue=k=>metrics[k].value;

// Annotate a mean with actual cards when it hides different outcomes.
// For rivers the quantity being compared is the signed gap on each card.
export function spread(members,pick) {
  const river=!!members[0].other;
  let best;
  for (const k of ["eq","lead","bet"]) {
    const {label,value,weight}=metrics[k];
    const valid=members.filter(r=>!weight || weight(r)>=rareReach && (!river || weight(r.other)>=rareReach));
    if (valid.length<2) continue;
    const xs=valid.map(r=>({card:r.card,v:river?value(r.other)-value(r):value(r)})).sort((a,b)=>a.v-b.v);
    const diff=xs.at(-1).v-xs[0].v;
    if (!best || diff>best.diff) best={label,diff,low:xs[0],high:xs.at(-1)};
  }
  const group=el("div","within-type");
  if (!best || best.diff<.0005) return group;
  const label=best.label.endsWith("率")?best.label:best.label+"率";
  group.append(el("span","",label+(river?"の差（②−①）":"")));
  for (const p of [best.low,best.high]) {
    const b=button("",()=>pick(p.card,river));
    b.append(card(p.card,true),el("span","",river?points(p.v):pct(p.v)));
    group.append(b);
  }
  return group;
}

function sequence(board) {
  const line=el("span","sequence");
  line.append(...board.map(c=>card(c,true)));
  return line;
}

function stories(examples,go) {
  const list=el("div","flop-list stories");
  for (const b of examples) {
    const note=runoutNote(b);
    if (!note) continue;
    const link=button("",()=>go(b.id,note.turn,note.river));
    link.append(sequence([...b.cards.slice(0,3),note.turn,note.river]),el("strong","",note.title));
    list.append(link);
  }
  return list;
}

function comparison(data,key,metric) {
  const {b,rows,index,turn}=data;
  const board=turn?.board??b.cards.slice(0,3);
  const row=rows?.choices.find(r=>r.key===key)?.choice;
  if (!row) return {board,missing:rows?"該当なし":"フロップと重複"};
  const {value,weight}=metrics[metric];
  const a=turn?value(row):weighted(rows.members,value,weight);
  const z=turn?value(row.other):value(row);
  return {board:[...board,row.card],a,z,difference:z-a,
    path:turn?[b.id,turn.board[3],row.card]:[b.id,row.card],
    cb:index.cb,barrel:turn?.lines[1].size};
}

// Only read a second street for a river comparison. Reuse the same
// representatives and probabilities as the corresponding individual page.
export function examplePanel({examples,ctx,read,go,initial}) {
  const root=el("div","examples-panel"),body=el("div");
  const hasNotes=examples.some(runoutNote);
  const stages=hasNotes?["解説","代表ターン","代表リバー"]:["代表ターン","代表リバー"];
  const start=(initial??(hasNotes?0:1))-(hasNotes?0:1);
  const fixed=ctx.turn.board[3];
  const indexes=new Map(),pending=new Map();
  const metric=metricPicker(false);
  let key=ctx.row.flags[0],same=true,sorted=false;
  function indexFor(b) {
    if (!indexes.has(b)) indexes.set(b,getStudy(b,read));
    return indexes.get(b);
  }
  function all(river) {
    const useFixed=same;
    const id=!river?"turn":useFixed?fixed:"regular";
    if (!pending.has(id)) pending.set(id,Promise.all(examples.map(async b=>{
      const index=await indexFor(b);
      if (river && useFixed && index.flop.includes(fixed)) return {b,index};
      const turn=river?await getTurn(index,useFixed?fixed:b.cards[3],read):null;
      const members=river?riverRows(turn):turnRows(index);
      return {b,index,turn,rows:{members,choices:representatives(members)}};
    })));
    return pending.get(id);
  }
  function open(i) {
    const stage=i+(hasNotes?0:1);
    if (!stage) {
      body.replaceChildren(stories(examples,go));
      return;
    }
    const river=stage===2;
    const kind=selector("代表カードのタイプ",Object.fromEntries(
      Object.entries(types).filter(([k])=>!river||k!=="draw")));
    if (Array.from(kind.options).some(o=>o.value===key)) kind.value=key;
    else kind.value="over";
    const options=el("div","deck-options");
    options.append(kind,metric);
    const intro=el("p","caption");
    intro.textContent=river?
      "ターンは①両者チェック、②BTNが最もよく使う額にBBがコール。差は同じリバーでの②−①です。":
      "各フロップで全ターンの加重平均と、そのタイプの代表1枚を比較します。差は代表値から平均を引いた値です。";
    const note=el("p","caption","CBはフロップのベット額です。BTNベットはBBチェック後の頻度です。");
    const source=segments(["ターンを"+symbol(fixed)+"に固定","通常表のターン"],same?0:1,k=>{
      same=k===0;load();
    },"比較に使うターン");
    const bar=el("div","section-title");
    const count=el("span","caption");
    const sort=press(button("差の大きい順",()=>{
      sorted=!sorted;press(sort,sorted);draw();
    },"sort"),sorted);
    bar.append(count,sort);
    const labels=el("div","example-labels");
    labels.append(...["ボード・額",river?"①":"平均",river?"②":"代表","差 (pt)"].map(label=>el("span","",label)));
    const list=el("div","cross-board");
    body.replaceChildren(options,...(river?[source]:[]),intro,bar,labels,list,note);
    let data,request=0;
    async function load() {
      const token=++request;
      count.textContent="計算結果を読み込み中…";
      sort.disabled=true;
      list.replaceChildren();
      data=null;
      try {
        const result=await all(river);
        if (token!==request || !body.contains(list)) return;
        data=result;
        sort.disabled=false;
        draw();
      } catch (e) {
        if (token!==request) return;
        indexes.clear();pending.clear();
        count.textContent="読み込みに失敗しました";
        list.replaceChildren(button("再読み込み",load,"text-action"));
      }
    }
    function draw() {
      key=kind.value;
      if (!data) return;
      const rows=data.map(d=>comparison(d,key,metric.value));
      count.textContent=rows.filter(r=>!r.missing).length+" / "+rows.length+" フロップ";
      if (sorted) {
        const score=r=>r.missing?-1:Math.abs(r.difference);
        rows.sort((a,b)=>score(b)-score(a));
      }
      list.replaceChildren(...rows.map(r=>{
        const label=sequence(r.board);
        if (r.missing) {
          const box=el("div","no-choice");
          box.append(label,el("small","",r.missing));
          return box;
        }
        const link=button("",()=>river?go(...r.path,ctx.path):go(...r.path));
        const info=el("span","deal-label");
        info.append(label,el("small","","CB "+r.cb+"%"+(river?" · ② "+r.barrel+"%":"")));
        link.append(info,el("span","",pct(r.a)),el("span","",pct(r.z)),el("span",
          Math.abs(r.difference)<.0005?"flat":r.difference>0?"up":"down",points(r.difference).slice(0,-2)));
        return link;
      }));
    }
    kind.onchange=metric.onchange=draw;
    load();
  }
  root.append(segments(stages,start,open,"解説とカード別の比較"),body);
  open(start);
  return root;
}
