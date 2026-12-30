// Export only the two opening decisions and BB's response to each size.
// Full training files stay local. Never point a published study at a
// different pair of ranges, menu, or batch of board solutions.
import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import spec from "../viewer/boards-btn-bb.json" with {type:"json"};
import { feedbackRows } from "../viewer/feedback-data.js";
import { boardCatalog, filename, horizonMenus } from "./board-catalog.mjs";
import { frequencyWords, percentage, startBoard } from "./board-pack.mjs";

const {menu,later}=horizonMenus(true);
const sum=a=>a.reduce((s,v)=>s+v,0);

function encodeDecision(left,right,size) {
  assert.equal(left.actor,right.actor);
  assert(left.reach>0 && right.reach>0);
  assert.deepEqual(left.actions.map(a=>[a.move,a.to]),right.actions.map(a=>[a.move,a.to]));
  const actions=right.actions.map(a=>({move:a.move,to:a.to,pct:percentage(5.5,right,a,menu)}));
  assert.equal(actions.length,4);
  // Group low and high bytes separately so gzip can exploit the sparsity
  // without quantizing EVs to centiblinds. Both mixes use the common EVs.
  const data=Buffer.alloc(32*size);
  const freq=[];
  for (const [arm,node] of [left,right].entries()) {
    const peak=Math.max(...node.mass);
    freq.push(node.actions.map(a=>a.frequency));
    for (let k=0;k<size;k++) {
      const weight=node.mass[k] && Math.max(1,Math.round(65535*Math.sqrt(node.mass[k]/peak)));
      const mix=frequencyWords(node.actions.map(a=>a.mix[k]));
      for(const [i,w] of [weight,...mix.slice(0,3)].entries()){
        const start=(8*arm+2*i)*size+k;
        data[start]=w&255;
        data[start+size]=w>>>8;
      }
    }
  }
  const f=Buffer.alloc(4);
  for (const [i,a] of right.actions.entries()) {
    for (let k=0;k<size;k++) {
      f.writeFloatLE(a.ev[k]);
      for (let j=0;j<4;j++) data[(16+i*4+j)*size+k]=f[j];
    }
  }
  return {actor:right.actor,actions,freq,table:data.toString("base64")};
}

export function encodeFlop(arms,source,b,steps) {
  const [turn,river]=arms.map(({street:f,version,horizon},a)=>{
    assert.equal(version,2);
    assert.equal(f.source,source);
    assert.equal(f.pot,5.5);
    assert.equal(f.stack,97.5);
    assert.deepEqual(f.board,b.cards);
    assert.deepEqual(f.limits.menu,menu);
    assert.equal(f.result.iterations,steps);
    assert.deepEqual(horizon,{turn:later,river:a?later:null});
    const btn=f.result.nodes[1];
    return {combos:f.result.combos,nodes:[btn,...btn.actions.slice(1).map(c=>f.result.nodes[c.next])]};
  });
  assert.deepEqual(turn.combos,river.combos);
  const combos=turn.combos;
  const decisions=turn.nodes.map((n,i)=>encodeDecision(n,river.nodes[i],combos[n.actor].length));
  const payload={id:b.id,combos,decisions};
  const delta=[];
  for(const [j,node] of decisions.entries()) {
    const decoded=feedbackRows(payload,j);
    for (const [arm,rows] of decoded.rows.entries()) {
      const original=[turn,river][arm].nodes[j];
      for(const [i,a] of original.actions.entries()) {
        for (const [k,row] of rows.entries()) {
          assert(Math.abs(row.mix[i]-a.mix[k])<.00004);
          assert(Math.abs(row.ev[i]-river.nodes[j].actions[i].ev[k])<.00001);
        }
        assert(Math.abs(sum(rows.map(r=>r.weight*r.mix[i]))-node.freq[arm][i])<.0001);
      }
    }
    const [shallow,deep]=decoded.rows;
    delta.push(river.nodes[j].reach*sum(deep.map((row,k)=>row.weight*
      sum(row.ev.map((e,i)=>e*(row.mix[i]-shallow[k].mix[i]))))));
  }
  return {payload,delta};
}

// Keep per-fold diagnostics and unused comparison models in the benchmark.
// The first browser request needs only the displayed results.
export function viewerReport({version,source,overall,boards,types,preflop},river) {
  const {gain,btn,bestAfter}=overall;
  const {profiles,boundary,fractions,observations}=preflop;
  const named=fn=>Object.fromEntries(Object.keys(profiles).map(k=>[k,fn(k)]));
  const cv=named(k=>{
    const {gain,rmse}=preflop.cv[k];
    return {gain,rmse};
  });
  const pre={profiles,boundary,fractions,cv};
  if(observations) {
    const {source,comparison}=observations;
    const scores=spot=>named(k=>({scores:comparison[spot][k].scores}));
    pre.observations={source,comparison:{BTN:scores("BTN"),"BTN-BB":scores("BTN-BB")}};
  }
  if(river) {
    assert.equal(river.source,source);
    assert.equal(river.boards.length,types.length*2);
    assert.equal(new Set(river.boards).size,river.boards.length);
    assert(river.boards.every(id=>boards.some(b=>b.id===id)));
    const pair=["integrated-repeat","river-repeat"];
    pre.river={count:river.boards.length,profiles:{},boundary:{}};
    for(const seat of ["BB","BTN"]) {
      const models=pair.map(k=>river.profiles[k][seat]);
      for(const p of models) {
        assert.deepEqual(p.moves,profiles.base[seat].moves);
        assert.deepEqual(p.to,profiles.base[seat].to);
        assert(p.mix.every(a=>a.length===169) && p.ev.every(a=>a.length===169));
      }
      pre.river.profiles[seat]=models;
      pre.river.boundary[seat]=pair.map(k=>river.boundary[seat==="BB"?"bbCall":"btnOpen"][k]);
    }
    if(river.observations) {
      assert.equal(river.observations.digest,source);
      const {source:chart,comparison}=river.observations;
      if(observations) assert.deepEqual(chart,observations.source);
      const scores=spot=>pair.map(k=>comparison[spot][k].scores);
      pre.river.observations={source:chart,BB:scores("BTN-BB"),BTN:scores("BTN")};
    }
  }
  return {version,source,overall:{gain,btn,bestAfter},preflop:pre,
    boards:boards.map(({id,cards,type,probability,gain,btn,bb,file})=>({id,cards,type,probability,gain,btn,bb,file})),
    types:types.map(({type,mass,sample,gain,btn})=>({type,mass,sample,gain,btn}))};
}

async function pack(root,library,includeRiver) {
  const {entry,catalog}=await startBoard(library,spec);
  const {book}=await boardCatalog(library,catalog,true);
  const report=JSON.parse(await readFile(join(root,'summary.json')));
  assert.equal(report.source,entry.digest);
  const deep=JSON.parse(await readFile(join(root,'deep.json')));
  assert.deepEqual(report.boards.map(b=>b.id),deep.boards.map(b=>b.id));
  let river;
  if(includeRiver) {
    river=JSON.parse(await readFile(join(root,'interaction.json')));
    const selection=JSON.parse(await readFile(join(root,'rerun-integrated','river.json')));
    assert.equal(selection.parent,entry.digest);
    assert.equal(selection.source,river.shifted);
    assert.deepEqual(selection.boards.map(b=>b.id),river.boards);
    for(const t of deep.types) assert.equal(selection.boards.filter(b=>b.type===t.type).length,2);
  }
  const files=[];
  let total=0;
  async function save(data) {
    const bytes=gzipSync(JSON.stringify(data),{level:9});
    const name=filename(bytes);
    const path=join(library,"boards",name);
    await writeFile(path+".tmp",bytes);
    await rename(path+".tmp",path);
    total+=bytes.length;
    files.push(name);
    return name;
  }
  for(const b of report.boards) {
    const arms=await Promise.all(["turn","river"].map(async mode=>{
      const group=mode==="turn"?"paired":"audit";
      const path=join(root,group,b.id,"sizes",mode+"-"+b.steps+".json.gz");
      return JSON.parse(gunzipSync(await readFile(path)));
    }));
    const {payload,delta}=encodeFlop(arms,report.source,b,b.steps);
    assert(Math.abs(delta[0]-b.gain[0])<.00005 && Math.abs(sum(delta.slice(1))-b.gain[1])<.00005);
    b.file=await save(payload);
  }
  const file=await save(viewerReport(report,river));
  const manifest={version:1,source:book.source,config:book.config,files,file};
  const target=join(library,"feedback.json");
  await writeFile(target+".tmp",JSON.stringify(manifest));
  await rename(target+".tmp",target);
  console.log(report.boards.length,"flops,",total,"bytes");
}

if (import.meta.main) {
  const [root,library,option]=process.argv.slice(2);
  if (!library || (option && option!=="--river")) throw Error("node tools/feedback-pack.mjs <experiment> <library> [--river]");
  await pack(root,library,option==="--river");
}
