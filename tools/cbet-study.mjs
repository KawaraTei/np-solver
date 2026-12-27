// Pair the two horizons with the same preflop ranges and three CB sizes.
// Keep earlier matched single-size observations separate where available.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { across, cbChange, cbProfile, cbConditions, experiments, improvement } from "../viewer/board-horizon.js";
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
const profiles=await read(book[experiments[1].profiles]);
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
  // Check the small phone summary against the actual combo weights.
  const profile=profiles.find(p=>p.id===b.id);
  const {horizon,steps}=checkpoints.at(-1);
  assert.equal(profile.steps,steps);
  function checkRates(mix,rate,tolerance) {
    for (const [i,actions] of rate.entries()) {
      near(mix.all.rate[i],1-actions[0],tolerance);
      mix.parts.forEach((s,j)=>near(s.rate[i],actions[j+1],tolerance));
    }
  }
  checkRates(cbProfile(profile),horizon.rate,.00015);
  for (const key of ["made","draw"]) for (const group of horizon[key])
    checkRates(cbProfile(profile,key,group.name),group.rate,.000001);
  const conditions=cbConditions(await read(b.file),multi.stages.at(-1));
  const {total,parts}=conditions;
  assert.deepEqual(parts.filter(p=>p.rate[1]!=null).map(p=>p.name),horizon.labels.slice(1));
  for (const [i,p] of total.rate.entries()) {
    near(sum(parts,r=>r.rate[i]??0),p,1e-6);
    if (i) near(horizon.bet[i-1],p);
  }
  for (const r of [...parts,total]) near((r.rate[1]??0)-r.rate[0],r.play+r.reach,.0003);
  for (const key of ["play","reach"]) near(sum(parts,r=>r[key]),total[key]);
  reports.push({id:b.id,board:multi.board,conditions,checkpoints});
}
assert(reports.length,"Pack paired --sizes runs before comparing.");
assert.deepEqual(profiles.map(p=>p.id),reports.map(b=>b.id));
// One vote per board, including an explicit missing category. Never treat
// an unavailable draw as a check. A size can go from absent to frequent
// even when the initial bet is too rare to compare its composition.
function directionsFor(axis,name) {
  const mixes=profiles.map(p=>cbProfile(p,axis,name));
  const columns=mixes.find(Boolean).parts;
  const tally=select=>{
    const result={up:[],down:[],close:[],small:[],pending:[],missing:[]};
    mixes.forEach((m,i)=>result[m?select(m).status:"missing"].push(profiles[i].id));
    return result;
  };
  const parts=columns.map(({i},j)=>{
    const byStatus=tally(m=>m.parts[j]);
    for (const row of across(profiles,i,axis,name).rows)
      if (row.status!=="small") assert(byStatus[row.status].includes(row.id));
    return {action:profiles[0].moves[i].name,...byStatus};
  });
  return {name,cb:tally(m=>m.all),parts};
}
const groups=axis=>[...new Set(profiles.flatMap(p=>Object.keys(p.moves[0][axis])))]
  .map(name=>directionsFor(axis,name));
const directions={all:directionsFor(),made:groups("made"),draw:groups("draw")};
if (output) await writeFile(output,roundJson({source:book.source,config:book.config,arms:["turn","river"],
  pot:book.pot,behind:book.behind,rake:book.rake,cap:book.cap,cutoff:book.cutoff,directions,reports}));
