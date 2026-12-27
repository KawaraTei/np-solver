// Four paired conditions on the same preflop ranges and unordered hands.
// Changing the menu and changing the betting horizon are separate contrasts.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { cbChange, experiments, improvement } from "../viewer/board-horizon.js";
import { cards } from "../viewer/river-cards.js";
import { features } from "../viewer/board-study.js";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/cbet-study.mjs <library> [report.json]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const sum=(items,f)=>items.reduce((n,v)=>n+f(v),0);
const near=(x,y,tol=1e-9)=>assert(Math.abs(x-y)<tol,x+" vs "+y);
const pt=x=>(x*100).toFixed(2);

function summarize(a,b,details=false,old) {
  const {labels,rate,hands,toCheck,toBet,resized,total}=cbChange(a,b);
  near(sum(hands,h=>h.weight),1);
  for (const [i,r] of rate.entries()) {
    near(sum(r,x=>x),1,1e-6);
    r.forEach((p,j)=>near(p,sum(hands,h=>h.weight*h.mix[i][j]),.00015));
  }
  near(total,sum(hands,h=>h.weight*sum(h.change,Math.abs))/2);
  near(toCheck-toBet,rate[1][0]-rate[0][0],.00015);
  assert(resized>=0 && total<=1+1e-9);
  const stats={labels,rate,bet:rate.map(row=>1-row[0]),toCheck,toBet,resized,total};
  if (!details) return stats;
  const board=a.board.map(s=>cards.indexOf(s));
  const prior=old&&new Map(cbChange(...old).hands.map(h=>[h.combo.id,h]));
  for (const h of hands) {
    const {made,draw}=features(board,h.combo);
    Object.assign(h,{made,draw});
  }
  function by(key) {
    const groups=new Map();
    for (const h of hands) {
      if (!groups.has(h[key])) groups.set(h[key],[]);
      groups.get(h[key]).push(h);
    }
    return [...groups].map(([name,g])=>{
      const weight=sum(g,h=>h.weight);
      return {name,weight,rate:rate.map((r,i)=>r.map((_,j)=>sum(g,h=>h.weight*h.mix[i][j])/weight)),
        toBet:sum(g,h=>h.weight*Math.max(0,-h.change[0])),
        toCheck:sum(g,h=>h.weight*Math.max(0,h.change[0])),resized:sum(g,h=>h.weight*h.offset)};
    }).sort((x,y)=>y.weight-x.weight);
  }
  const top=f=>hands.filter(h=>f(h)>0).sort((x,y)=>y.weight*f(y)-x.weight*f(x)).slice(0,4)
    .map(({combo,made,draw,weight,mix,ev,offset})=>({hand:combo.name,made,draw,weight,mix,ev,offset,
      prior:prior?.get(combo.id).mix}));
  return {...stats,made:by("made"),draw:by("draw"),examples:{
    resized:top(h=>h.offset),toBet:top(h=>-h.change[0]),toCheck:top(h=>h.change[0])}};
}

const reports=[];
for (const b of book.boards.filter(b=>b[experiments[1].file])) {
  const multi=await read(b[experiments[1].file]);
  const fixed=b[experiments[0].file] && await read(b[experiments[0].file]);
  for (const data of [multi,fixed].filter(Boolean)) {
    assert.deepEqual(data.board,b.cards.slice(0,3));
    assert.equal(data.source,book.source);
    assert.deepEqual(data.later,multi.later);
    assert.deepEqual(data.menu.raisePot,multi.menu.raisePot);
  }
  const checkpoints=multi.stages.map(({steps,turn,river},i)=>{
    const prev=multi.stages[i-1];
    const noSize=fixed?.stages.find(s=>s.steps===steps);
    const last=i===multi.stages.length-1;
    const measures=[turn,river].map(s=>({improvement:improvement(s),ev:s.ev,seconds:s.seconds}));
    const horizon=summarize(turn,river,last,prev&&[prev.turn,prev.river]);
    const drift=prev&&[cbChange(prev.turn,turn).total,cbChange(prev.river,river).total];
    const wider=noSize&&[summarize(noSize.turn,turn),summarize(noSize.river,river)];
    const fixedBet=noSize&&summarize(noSize.turn,noSize.river);
    if (fixedBet) near(fixedBet.resized,0);
    if (last) console.log(b.id,steps,"CB %",horizon.rate.map(r=>r.slice(1).map(pt).join("/")).join(" -> "),
      "to check / to bet / resized / total",...[horizon.toCheck,horizon.toBet,horizon.resized,horizon.total].map(pt),
      "drift",...drift?.map(pt)??[],"fixed",...fixedBet?.bet.map(pt)??[]);
    return {steps,measures,horizon,drift,wider,fixedBet};
  });
  reports.push({id:b.id,board:multi.board,checkpoints});
}
assert(reports.length,"Pack paired --sizes runs before comparing.");
if (output) await writeFile(output,roundJson({source:book.source,config:book.config,arms:["turn","river"],
  pot:book.pot,behind:book.behind,rake:book.rake,cap:book.cap,cutoff:book.cutoff,reports}));
