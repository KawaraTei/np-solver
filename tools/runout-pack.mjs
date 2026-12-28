import assert from "node:assert/strict";
import {readFile,writeFile,mkdir,rename} from "node:fs/promises";
import {join} from "node:path";
import {gzipSync,gunzipSync} from "node:zlib";
import {boardBytes,filename} from "./board-catalog.mjs";
import {percentage,project,overview} from "./board-pack.mjs";
import {comparedBet} from "../viewer/board-data.js";
import {rangeEquity} from "../viewer/range-equity.js";
import {available,regularPath,studyRanges,turnDecision,turnMix} from "../viewer/runout-data.js";

export const near=(a,b,tolerance=1e-8)=>assert(Math.abs(a-b)<=tolerance,a+" vs "+b);
const round=x=>Math.round(x*1e6)/1e6;
const bb=x=>Math.round(x*100)/100;
const sum=row=>row.reduce((a,b)=>a+b,0);
async function load(path) {
  return JSON.parse(gunzipSync(await readFile(path+".json.gz")));
}

function enter(start) {
  const ranges=start.ranges.map(weights=>{
    const bytes=Buffer.alloc(weights.length*10);
    let i=0;
    for (const [id,w] of weights.entries()) if (w>0) {
      bytes.writeUInt16LE(id,i);bytes.writeDoubleLE(w,i+2);i+=10;
    }
    return bytes.subarray(0,i).toString("base64");
  });
  const data={pot:bb(start.pot),stack:bb(start.stack),reach:start.reach,ranges};
  studyRanges(data).forEach((decoded,s)=>assert.deepEqual([...decoded],start.ranges[s]));
  return data;
}

const opening=(result,n)=>n.actions.map(a=>({
  move:a.move,to:a.to,frequency:a.frequency,
  reply:a.move==="Check"?[]:result.nodes[a.next].actions.map(r=>r.frequency)
}));

function betSizes(spot,pot,menu) {
  assert.equal(spot.lead.length,spot.ip.length);
  return spot.lead.slice(1).map((a,i)=>{
    const b=spot.ip[i+1];
    assert(a.move===b.move && a.to===b.to);
    if (a.move==="Jam") return "All-in";
    assert.equal(a.move,"Bet");
    return percentage(pot,{facing:0,paid:0},a,menu);
  });
}

function measure(spot,profile,before,pot,draws) {
  const opening=[spot.lead,spot.ip];
  const actions=opening.map(row=>{
    assert.equal(row[0].move,"Check");
    near(sum(row.map(a=>a.frequency)),1);
    return row.map(a=>round(a.frequency));
  });
  const replies=opening.map(row=>row.slice(1).map(a=>{
    if (a.frequency===0) return null;
    near(sum(a.reply),1);
    // Fold and call determine the total raised, including jams.
    return [round(a.reply[0]),round(a.reply[1])];
  }));
  assert(spot.gain.every(v=>v>=-1e-7));
  const [bb,btn]=profile.seats;
  return {card:spot.card,chance:profile.joint/(before.joint*draws),eq:round(btn.mean),
    top:[round(bb.top),round(btn.top)],strong:[round(bb.strong),round(btn.strong)],
    lead:round(1-actions[0][0]),bet:round(1-actions[1][0]),actions,replies,
    gap:round(100*sum(spot.gain)/pot),steps:spot.iterations,cutoff:spot.cutoff,ev:spot.ev.map(round)};
}

// Only the BB lead and the BTN decision after a check are included in the
// turn hand comparison. The response to each amount is a separate aggregate.
function mixes(result,node) {
  const ids=result.combos[node.actor];
  const bytes=Buffer.alloc(ids.length*node.actions.length*2);
  let pos=0;
  for (const [i,id] of ids.entries()) {
    const reach=node.mass[i];
    if (!(reach>0)) continue;
    bytes.writeUInt16LE(id,pos);pos+=2;
    const rates=node.actions.map(a=>a.mix[i]);
    near(sum(rates),1);
    const p=rates.map(x=>Math.round(x*65535));
    p[rates.indexOf(Math.max(...rates))]+=65535-sum(p);
    for (const x of p.slice(1)) {bytes.writeUInt16LE(x,pos);pos+=2;}
  }
  return bytes.subarray(0,pos).toString("base64");
}

function afterCheck(r) {
  const check=r.nodes[0].actions.find(a=>a.move==="Check");
  const ip=r.nodes[check.next];
  const called=ip.actions.filter(a=>a.move==="Bet").sort((a,b)=>b.frequency-a.frequency)[0];
  const reply=r.nodes[called.next];
  const call=reply.actions.find(a=>a.move==="Call");
  return {ip,bet:called,advance:call.advance,behind:ip.actions.find(a=>a.move==="Check").advance};
}

function validateDraw(rows,profile) {
  // Deal probability integrates over legal *pairs* of holdings. With both
  // paths kept fixed the law of total expectation applies on either street.
  near(sum(rows.map(r=>r.chance)),1);
  near(sum(rows.map(r=>r.chance*r.eq)),profile.seats[1].mean,.00000051);
}

export async function flopContext(library,original,book,b,start) {
  const raw=await load(join(original,b.id,"f"));
  assert.equal(raw.source,book.source);
  assert.deepEqual(raw.board,b.cards.slice(0,3));
  assert.deepEqual(JSON.parse(JSON.stringify(overview(project(raw,start,book)))),{
    lead:b.flop.lead,ip:b.flop.ip,facingLead:b.flop.facingLead,facingCbet:b.flop.facingCbet
  });
  const {advance,bet}=afterCheck(raw.result);
  const cb=comparedBet(b.flop,true,null);
  near(cb.to,bet.to);
  const initial=raw.result.continuations[advance];
  const counts=JSON.parse(gunzipSync(await boardBytes(library,b.equityFile)));
  const before=rangeEquity(raw.board,initial.ranges,counts);
  return {book,b,raw,advance,initial,before,counts,index:{version:1,id:b.id,source:b.file,flop:raw.board,
    cb:cb.pct,cbTo:bet.to,path:"0"+cb.move+"1",start:enter(initial),turns:[]}};
}

export async function turnDetail(ctx,folder,card) {
  const {book,b,raw,initial,before}=ctx;
  const path=join(folder,b.id,card),t=await load(path);
  assert.equal(t.source,book.source);
  assert.equal(t.parent,raw.key);
  assert.deepEqual(t.board,[...raw.board,card]);
  near(t.pot,initial.pot);near(t.stack,initial.stack);near(t.reach,initial.reach);
  assert.deepEqual(t.limits,{menu:book.menu,cutoff:t.limits.cutoff,rake:book.rake,cap:book.cap,
    iterations:book.iterations[1],interval:book.interval[1],targetPercent:book.targetPercent[1]});
  const {result:r}=t;
  const {ip,bet,advance,behind}=afterCheck(r);
  const point={card,lead:opening(r,r.nodes[0]),ip:opening(r,ip),cutoff:t.limits.cutoff,
    gain:r.gain,iterations:r.iterations,ev:r.ev};
  const profile=rangeEquity(t.board,initial.ranges);
  const row=measure(point,profile,before,t.pot,45);
  const turn={source:b.file,board:t.board,sizes:betSizes(point,t.pot,book.menu),
    mixes:[mixes(r,r.nodes[0]),mixes(r,ip)],lines:[]};
  for (const node of [r.nodes[0],ip]) {
    const entries=turnMix(turn,node.actor);
    const marginal=new Map(turnDecision(ctx.index,turn,row,node.actor).map(r=>[r.combo.id,r.weight]));
    const massDiff=r.combos[node.actor].reduce((sum,id,i)=>sum+
      Math.abs((marginal.get(id)||0)*node.reach-node.mass[i]),0);
    near(massDiff,0,.00004);
    for (const [a,action] of node.actions.entries()) {
      const p=r.combos[node.actor].reduce((s,id,i)=>s+node.mass[i]*(entries.get(id)?.[a]||0),0)/node.reach;
      near(p,action.frequency,.00005);
    }
  }
  for (const at of [behind,advance]) {
    const series=await load(path+"-"+at+".series");
    const start=r.continuations[at];
    assert.equal(series.parent,t.key);
    assert.equal(series.advance,at);
    assert.deepEqual(series.points.map(p=>p.card),available(t.board));
    const from=rangeEquity(t.board,start.ranges);
    const sizes=betSizes(series.points[0],start.pot,book.menu);
    const rivers=series.points.map(p=>{
      assert.deepEqual(betSizes(p,start.pot,book.menu),sizes);
      assert(p.iterations>0 && p.iterations<=book.iterations[2]);
      assert(p.cutoff>=0 && p.cutoff<=book.cutoff);
      const profile=rangeEquity([...t.board,p.card],start.ranges);
      return measure(p,profile,from,start.pot,44);
    });
    validateDraw(rivers,from);
    const size=at===behind?null:percentage(t.pot,ip,bet,book.menu);
    turn.lines.push({...enter(start),size,sizes,rivers});
  }
  // Keep the ordinary hand-table encoding, including each node's own
  // blocker-adjusted mass and EVs. The turn viewer doesn't need the extra
  // opponent priors used to analyse blockers in the full ordinary book.
  const street=project(t,initial,book);
  for (const node of street.nodes) delete node.opponent;
  return {row,turn,street};
}

export async function packFlop(ctx,folder,library) {
  const {index,b}=ctx;
  const files=[];
  const turnFiles={};
  let betPath;
  let bytes=0;
  const save=async payload=>{
    const buf=gzipSync(JSON.stringify(payload),{level:7});
    const file=filename(buf);
    const path=join(library,"boards",file);
    const tmp=path+"."+process.pid+".tmp";
    await writeFile(tmp,buf);
    await rename(tmp,path);
    bytes+=buf.length;
    return file;
  };
  await mkdir(join(library,"boards"),{recursive:true});
  for (const card of available(index.flop)) {
    const {row,turn,street}=await turnDetail(ctx,folder,card);
    if (card===b.cards[3]) betPath=regularPath(index,turn,1);
    const file=await save(turn);
    files.push(file);
    index.turns.push({...row,file});
    // Bind the full action tree to the exact summaries for this card, while
    // keeping the existing study index and its content-addressed notes stable.
    turnFiles[card]=await save({...street,source:file});
  }
  validateDraw(index.turns,ctx.before);
  const file=await save(index);
  files.push(file);
  return {id:b.id,source:b.file,file,files,bytes,betPath,turnFiles};
}
