import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import config from "../viewer/boards-btn-bb.json" with { type: "json" };
import { boardBytes, boardCatalog, digest, filename } from "./board-catalog.mjs";
import { project, overview, startBoard } from "./board-pack.mjs";
import { packProfiles } from "./horizon-profile.mjs";
import { experiments } from "../viewer/board-horizon.js";

const [raw, library, ...ids] = process.argv.slice(2);
if (!library) throw Error("node tools/boards.mjs <results> <library> [board IDs...]");
const root = join(library,"boards");
const {catalog,entry,open,start}=await startBoard(library,config);
const prior=await boardCatalog(library,catalog,false);
const selected = config.boards.filter(b=>!ids.length || ids.includes(b.id));
if (!selected.length || (ids.length && selected.length!==ids.length)) throw Error("Unknown or duplicate board");
const {rake,cap} = catalog;
const files = new Set();
const book = {...config,version:1,config:digest(JSON.stringify(config)),rake,cap,
  open:open.to,pot:start.pot,behind:start.stack,source:entry.digest,boards:[]};
await mkdir(root,{recursive:true});

let bytes = 0, maxBytes = 0;
async function save(payload) {
  const buffer = gzipSync(JSON.stringify(payload),{level:6});
  const dest = filename(buffer);
  if (!files.has(dest)) {
    files.add(dest);
    await writeFile(join(root,dest),buffer);
    bytes += buffer.length;
    maxBytes = Math.max(buffer.length,maxBytes);
  }
  return dest;
}
for (const example of selected) {
  const equity = JSON.parse(gunzipSync(await readFile(join(raw,example.id,"equity.json.gz"))));
  assert.equal(equity.source,entry.digest);
  assert(equity.cutoff<=config.cutoff && equity.cutoff>=0);
  assert.deepEqual(equity.cards,example.cards.slice(0,4));
  const counts = equity.counts;
  const pairs = counts.combos[0].length * counts.combos[1].length;
  assert.equal(Buffer.from(counts.flop,"base64").length,pairs*2);
  assert.equal(Buffer.from(counts.turn,"base64").length,pairs);
  const equityFile = await save(counts);
  const summary = [0,1,2].map(()=>({count:0,nodes:0,above:0,high:0,worstRemoval:0,adapted:0,worstPairLoss:0}));
  async function street(name,depth,at,parent) {
    const file = join(raw,example.id,name+".json.gz");
    const data = JSON.parse(gunzipSync(await readFile(file)));
    assert.equal(data.source,entry.digest,file);
    assert.equal(data.parent,parent,file);
    assert.deepEqual(data.board,example.cards.slice(0,3+depth),file);
    const {limits,result:r} = data;
    assert.deepEqual(limits,{menu:config.menu,cutoff:depth?limits.cutoff:equity.cutoff,rake,cap,
      iterations:config.iterations[depth],interval:config.interval[depth],targetPercent:config.targetPercent[depth]},file);
    const packed = project(data,at,book);
    if (depth===0) assert.deepEqual(data.result.combos,counts.combos);
    const percent = 100*(r.gain[0]+r.gain[1])/data.pot;
    assert(r.iterations>0 && r.iterations<=limits.iterations && r.gain.every(v=>v>=-1e-7));
    if (r.iterations<limits.iterations) assert(percent<=limits.targetPercent+1e-8 && r.iterations%limits.interval===0);
    const s = summary[depth];
    s.count++;
    s.nodes += r.nodes.length;
    if (percent>limits.targetPercent) s.above++;
    s.high = Math.max(s.high,percent);
    s.worstRemoval = Math.max(...r.removed,s.worstRemoval);
    if (packed.cutoff<config.cutoff) s.adapted++;
    s.worstPairLoss=Math.max(packed.pairLoss,s.worstPairLoss);
    packed.children = [];
    for (const [i,next] of r.continuations.entries()) {
      assert(next.reach>0,"No reach for "+file);
      const child = await street(name+"-"+i,depth+1,next,data.key);
      packed.children.push(child.file);
    }
    return {file:await save(packed),packed,percent};
  }
  const {file, packed,percent} = await street("f",0,start,null);
  const previous=prior?.book.boards.find(b=>b.id===example.id && b.equityFile===equityFile);
  const paired={};
  for (const {file:key} of experiments) {
    if (!previous?.[key]) continue;
    const old=await boardBytes(library,previous[key]);
    paired[key]=previous[key];
    files.add(previous[key]);
    bytes+=old.length;
    maxBytes=Math.max(old.length,maxBytes);
  }
  book.boards.push({...example,file,equityFile,...paired,summary,flop:{...overview(packed),
    iterations:packed.iterations,gap:percent,ev:packed.ev,gain:packed.gain}});
  console.log(example.id,summary.map(s=>s.count+" streets, "+s.nodes+" decisions, "+s.above+" at limit").join(" / "));
}
if (prior?.book.costFile) {
  const old=await boardBytes(library,prior.book.costFile);
  const report=JSON.parse(gunzipSync(old));
  assert.equal(report.source,book.source);
  assert.equal(report.config,book.config);
  if (report.boards.every(b=>book.boards.some(v=>v.id===b.id))) {
    book.costFile=prior.book.costFile;
    book.costHands=prior.book.costHands;
    for (const name of Object.values(book.costHands)) {
      const parts=await boardBytes(library,name);
      files.add(name);
      bytes+=parts.length;
      maxBytes=Math.max(maxBytes,parts.length);
    }
    files.add(book.costFile);
    bytes+=old.length;
    maxBytes=Math.max(maxBytes,old.length);
  }
}
for (const size of await packProfiles(library,book,files)) {
  bytes+=size;
  maxBytes=Math.max(maxBytes,size);
}
const temp = join(root,"index-"+process.pid+".tmp");
await writeFile(temp,JSON.stringify({...book,files:[...files]}));
await rename(temp,join(root,"index.json"));
console.log({boards:book.boards.length,files:files.size,bytes,maxBytes});
