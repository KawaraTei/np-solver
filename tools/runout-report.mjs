// Reduced measurements for docs/runouts.md. The per-card tables stay in the
// local library. Frequencies are fractions. Gaps use percent of the pot.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {boardBytes} from "./board-catalog.mjs";
import {viewerBoards} from "./runout-library.mjs";
import {turnRows,riverRows,getStudy,getTurn,turnDecision,studyRanges} from "../viewer/runout-data.js";
import {types,representatives,weighted,relatedActions,relatedHands} from "../viewer/runout-types.js";
import {strongGroups} from "../viewer/runout-report.js";
import {rangeEquity} from "../viewer/range-equity.js";
import {rareReach} from "../viewer/board-data.js";
import {runoutNote} from "../viewer/runout-notes.js";

const [library,output]=process.argv.slice(2);
if (!library || !output) throw Error("node tools/runout-report.mjs <library> <report.json>");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await viewerBoards(library,catalog,false);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const keys=["all",...Object.keys(types),"overAK","flush3","flush4","flush5"];
const mean=(rows,value)=>rows.reduce((n,r)=>n+value(r),0)/rows.length;
const median=xs=>{
  xs.sort((a,b)=>a-b);
  return (xs[Math.floor((xs.length-1)/2)]+xs[Math.floor(xs.length/2)])/2;
};
function tags(board,row) {
  return ["all",...row.flags,
    ...(row.flags.includes("over") && "AK".includes(row.card[0])?["overAK"]:[]),
    ...(row.flags.includes("flush")?["flush"+(board.filter(c=>c[1]===row.card[1]).length+1)]:[])];
}
const summary=members=>({
  count:members.length, probability:members.reduce((s,r)=>s+r.chance,0),
  eq:weighted(members,r=>r.eq),lead:weighted(members,r=>r.lead),bet:weighted(members,r=>r.bet,r=>1-r.lead),
  strong:weighted(members,r=>r.strong[1])
});
const metrics=["eq","strong","lead","bet"];
function turnTypes(all) {
  const output={};
  for (const key of keys) {
    const pairs=all.filter(b=>b.turns[key]);
    if (!pairs.length) continue;
    const out=output[key]={flops:pairs.length,cards:pairs.reduce((n,b)=>n+b.turns[key].count,0)};
    for (const k of metrics) {
      const diff=b=>b.turns[key][k]-b.turns.all[k];
      out[k]={mean:mean(pairs,b=>b.turns[key][k]),shift:mean(pairs,diff),
        higher:pairs.filter(b=>diff(b)>0).length};
    }
  }
  return output;
}

// Same physical five cards on both paths. One vote per ordered deal here,
// NOT a prediction of how often these river decisions will be reached.
function comparePairs(pairs) {
  const n=pairs.length;
  const out={count:n};
  for (const k of metrics) {
    const values=pairs.map(p=>p[k]);
    out[k]={median:median(values),medianAbs:median(values.map(Math.abs)),
      higher:values.filter(x=>x>0).length,atLeast10pt:values.filter(x=>Math.abs(x)>=.1-1e-9).length};
  }
  out.before=median(pairs.map(p=>p.before));
  out.card=median(pairs.map(p=>p.eq-p.before));
  out.cardAbs=median(pairs.map(p=>Math.abs(p.eq-p.before)));
  out.reversed=pairs.filter(p=>p.eq*p.before<0).length;
  out.crossHalf=pairs.filter(p=>p.crossHalf).length;
  // Each path has its own pre-deal ranges. Compare the selected card
  // to its own line's 48-card average before pooling ordered boards.
  out.byLine=["X-X","X-B-C"].map((line,i)=>{
    const shifts={line};
    for (const k of metrics) {
      const v=pairs.map(p=>p.cardShift[i][k]);
      shifts[k]={median:median(v),medianAbs:median(v.map(Math.abs)),higher:v.filter(x=>x>0).length};
    }
    return shifts;
  });
  return out;
}
function makeQuality(target) {return {target,count:0,over:0,largest:0,iterations:0};}
function logQuality(q,r) {
  q.count++;
  if (r.gap>q.target) q.over++;
  q.largest=Math.max(q.largest,r.gap);
  q.iterations+=r.steps;
}

const turnQuality=makeQuality(book.targetPercent[1]),riverQuality=makeQuality(book.targetPercent[2]);
const allPairs=[],flops=[];
for (const b of book.boards.filter(x=>x.runoutFile)) {
  const index=await getStudy(b,read);
  const rows=turnRows(index),reps=representatives(rows);
  const note=runoutNote(b);
  const record={id:b.id,file:b.runoutFile,flop:index.flop,cb:index.cb,reach:index.start.reach,
    turns:{},turnSizes:{},paired:{},excluded:0};
  for (const key of keys) {
    const members=rows.filter(r=>tags(index.flop,r).includes(key));
    if (!members.length) continue;
    const rep=reps.find(x=>x.key===key);
    record.turns[key]={...summary(members),example:rep?.choice.card};
  }
  const pairs=[];
  let min=Infinity;
  for (const row of rows) {
    logQuality(turnQuality,row);
    const turn=await getTurn(index,row.card,read);
    const [a,d]=turn.lines;
    min=Math.min(min,a.reach,d.reach);
    record.turnSizes[d.size]=(record.turnSizes[d.size]||0)+1;
    const centers=turn.lines.map(l=>summary(l.rivers));
    const prior=centers.map(c=>c.eq);
    const before=prior[1]-prior[0];
    const finals=riverRows(turn);
    if (row.card===note?.turn) {
      const river=finals.find(v=>v.card===note.river);
      assert(river,"Unknown example river on "+b.id);
      const pair=[river,river.other];
      const board=[...turn.board,river.card];
      const profiles=turn.lines.map(l=>rangeEquity(board,studyRanges(l)));
      record.example={
        turn:row.card,turnTypes:row.flags,turnEq:row.eq,turnLead:row.lead,turnBet:row.bet,
        size:d.size,reach:turn.lines.map(l=>l.reach),prior,
        river:river.card,riverTypes:river.flags,eq:pair.map(v=>v.eq),delta:river.other.eq-river.eq,
        strong:pair.map(v=>v.strong[1]),lead:pair.map(v=>v.lead),bet:pair.map(v=>v.bet),
        actions:["Check",...turn.sizes],
        hands:["BB","BTN"].map((name,seat)=>{
          const seats=profiles.map(p=>p.seats[seat]);
          const actions=relatedActions(board,river,turnDecision(index,turn,row,seat));
          return {name,strong:strongGroups([board,board],seats),
            related:relatedHands(board,river,seats),turn:Object.fromEntries(actions)};
        })
      };
    }
    for (const v of finals) {
      const w=v.other;
      for (const r of [v,w]) logQuality(riverQuality,r);
      if (Math.min(index.start.reach,a.reach,d.reach)<rareReach) {
        record.excluded++;
        continue;
      }
      const cardShift=[v,w].map((card,i)=>({
        eq:card.eq-centers[i].eq,strong:card.strong[1]-centers[i].strong,
        lead:card.lead-centers[i].lead,bet:card.bet-centers[i].bet
      }));
      pairs.push({keys:tags(turn.board,v),eq:w.eq-v.eq,before,cardShift,strong:w.strong[1]-v.strong[1],
        lead:w.lead-v.lead,bet:w.bet-v.bet,crossHalf:(w.eq-.5)*(v.eq-.5)<0});
    }
  }
  record.minTurnReach=min;
  if (note) assert(record.example,"Unknown example turn on "+b.id);
  if (pairs.length) record.paired=comparePairs(pairs);
  assert.equal(pairs.length+record.excluded,49*48);
  allPairs.push(...pairs);
  flops.push(record);
  console.log(b.id,record.cb+"%",record.turnSizes,record.paired.count);
}
assert(flops.length,"Pack the study before reporting it.");
const riverTypes={};
for (const key of keys) {
  const paired=allPairs.filter(v=>v.keys.includes(key));
  if (paired.length) riverTypes[key]=comparePairs(paired);
}
const report={source:book.source,config:book.config,turnQuality,riverQuality,rareReach,
  turnTypes:turnTypes(flops),riverTypes,flops};
const json=JSON.stringify(report,(_,v)=>typeof v==="number"?+v.toFixed(6):v,2);
await writeFile(output,json+"\n");
console.log({turnQuality,riverQuality,pairs:allPairs.length});
