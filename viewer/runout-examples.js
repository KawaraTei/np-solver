import {pct} from "./strategy.js";
import {symbol} from "./river-cards.js";
import {button,card,el,press} from "./board-ui.js";
import {lineLabel,getStudy,getTurn,riverRows,turnRows} from "./runout-data.js";
import {representatives,types,weighted} from "./runout-types.js";
import {segments,points,rateLabels,turnNames} from "./runout-report.js";
import {runoutNote} from "./runout-notes.js";
import {strongThreshold} from "./range-equity.js";


const cut=100*strongThreshold+"%";
const metrics={
  eq:{label:rateLabels[0],value:r=>r.eq},
  lead:{label:rateLabels[1],value:r=>r.lead},
  bet:{label:rateLabels[2],value:r=>r.bet,weight:r=>1-r.lead},
  btn:{label:"BTN EQ "+cut+"以上",value:r=>r.strong[1]},
  bb:{label:"BB EQ "+cut+"以上",value:r=>r.strong[0]},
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

function delta(value) {
  return el("span",Math.abs(value)<.0005?"flat":value>0?"up":"down",points(value).slice(0,-2));
}

export function cardReport(ctx,state,pickCard,pickFromDeck) {
  const {river,turn,reps,rows,row}=ctx;
  const root=document.createDocumentFragment(),bar=el("div","section-title");
  const metric=metricPicker(false),list=el("div","types");
  metric.value=state.metric;
  function draw() {
    const {value,weight}=metrics[state.metric];
    const ref=river?null:weighted(rows,value,weight);
    const labels=river?turnNames(turn):[state.mean?"タイプ平均":"代表"];
    const header=el("div","type-labels");
    list.classList.toggle("by-turn",!river);
    const first=river?(state.mean?"タイプ・枚数":"タイプ・代表"):"49枚平均　"+pct(ref);
    header.append(...[first,...labels,"差 (pt)"].map(x=>el("span","",x)));
    list.replaceChildren(header);
    for (const rep of reps) {
      const {choice,members,key}=rep;
      const a=river?(state.mean?weighted(members,value,weight):value(choice)):ref;
      const b=state.mean?weighted(river?members.map(r=>r.other):members,value,weight):value(river?choice.other:choice);
      const label=el("span","type-label",types[key]);
      if (state.mean || !river) label.append(el("small","",members.length+"枚"));
      if (!state.mean) label.append(card(choice.card,true));
      const link=button("",()=>state.mean?pickFromDeck(river,key):pickCard(choice.card,river));
      if (!state.mean) press(link,choice.card===row.card);
      link.append(label,...(river?[el("span","",pct(a))]:[]),el("span","",pct(b)),delta(b-a));
      list.append(link);
    }
  }
  metric.onchange=()=>{state.metric=metric.value;draw();};
  const chooser=segments(["代表","平均"],+state.mean,i=>{state.mean=!!i;draw();},"タイプ別の集計");
  const all=button("全"+rows.length+"枚",()=>pickFromDeck(river),"text-action all-cards");
  all.id="all";
  all.setAttribute("aria-haspopup","dialog");
  bar.append(chooser,metric,all);
  root.append(bar,list);
  draw();
  return root;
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
    labels.append(...["ボード",river?"X-X":"49枚平均",river?"X-B-C":"代表","差 (pt)"].map(label=>el("span","",label)));
    const list=el("div","cross-board");
    body.replaceChildren(options,...(river?[source]:[]),bar,labels,list);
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
        info.append(label,el("small","","F "+lineLabel({size:r.cb})));
        const other=el("span","",pct(r.z));
        if (river) other.append(el("small","","T "+lineLabel({size:r.barrel})));
        link.append(info,el("span","",pct(r.a)),other,delta(r.difference));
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
