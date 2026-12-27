// Attach only complete, matched experiments to an existing postflop index.
import assert from "node:assert/strict";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import spec from "../viewer/boards-btn-bb.json" with {type:"json"};
import { boardBytes, boardCatalog, filename } from "./board-catalog.mjs";
import { startBoard, project } from "./board-pack.mjs";
import { decodeRows } from "../viewer/board-data.js";
import { packProfiles } from "./horizon-profile.mjs";
import { experiments } from "../viewer/board-horizon.js";

const [raw, library, ...args]=process.argv.slice(2);
const sizes=args.includes("--sizes");
const ids=args.filter(a=>a!=="--sizes");
const key=experiments[Number(sizes)].file;
if (raw==="--ids") {
  console.log(spec.boards.map(b=>b.id).join(" "));
  process.exit(0);
}
if (!library || !ids.length || ids.length!==new Set(ids).size)
  throw Error("node tools/horizon.mjs <comparisons or --check> <library> [--sizes] <board IDs...>");
const {entry,start,catalog}=await startBoard(library,spec);
const index=await boardCatalog(library,catalog,true);
assert(index,"Build the ordinary board book first.");
const {book,names}=index;
for (const id of ids) assert(book.boards.some(b=>b.id===id),"Build the ordinary board first: "+id);
if (raw==="--check") process.exit(0);
const {menu:{bets,raisePot}}=spec;
const menu={bets:[],raisePot,jam:false,flop:{lead:[],cbet:sizes?bets:[bets[0]],jam:false}};
const later={bets:[bets[1]],raisePot:[],jam:false};
const folder=join(library,"boards");
const original=new Set(book.boards.map(ex=>ex[key]).filter(Boolean));

for (const id of ids) {
  const example=book.boards.find(b=>b.id===id);
  const dir=join(raw,id,sizes?"sizes":"");
  const files=await readdir(dir);
  const points=mode=>files.filter(name=>name.startsWith(mode+"-") && name.endsWith(".json.gz"))
    .map(name=>Number(name.slice(mode.length+1,-8))).sort((a,b)=>a-b);
  const steps=points("turn");
  assert.deepEqual(steps,points("river"),"Finish both arms before packing "+id);
  assert(steps.length && steps.every((n,i)=>Number.isInteger(n) && n>(steps[i-1]??0)));
  const board=example.cards.slice(0,3);
  const {cutoff}=JSON.parse(gunzipSync(await boardBytes(library,example.file)));
  const counts=JSON.parse(gunzipSync(await boardBytes(library,example.equityFile)));
  async function arm(mode,n) {
    const file=join(dir,mode+"-"+n+".json.gz");
    const {street:f,version,horizon,seconds}=JSON.parse(gunzipSync(await readFile(file)));
    assert.equal(version,2,file);
    assert.equal(f.source,entry.digest,file);
    assert.deepEqual(f.board,board,file);
    assert.equal(f.parent,null);
    assert.deepEqual(f.limits,{menu,cutoff,rake:catalog.rake,cap:catalog.cap,
      iterations:n,interval:n,targetPercent:0},file);
    assert.deepEqual(horizon,{turn:later,river:mode==="river"?later:null},file);
    assert.deepEqual(f.result.combos,counts.combos,file);
    assert.equal(f.result.iterations,n);
    assert(f.result.gain.every(x=>Number.isFinite(x) && x>=-1e-7) && seconds>0);
    // Many mixed actions are closer than 0.01bb. Preserve the EV difference.
    const data=project(f,start,{...spec,menu},{floatEv:true});
    for (const [i,node] of data.nodes.entries()) {
      const ids=counts.combos[node.actor];
      const rawNode=f.result.nodes[i];
      for (const r of decodeRows(data,node)) {
        const at=ids.indexOf(r.combo.id);
        rawNode.actions.forEach((a,j)=>{
          assert(Math.abs(r.mix[j]-a.mix[at])<.00005,file);
          assert(Math.abs(r.ev[j]-a.ev[at])<.00001,file);
        });
      }
    }
    return {...data,seconds};
  }
  const stages=[];
  for (const n of steps) stages.push({steps:n,turn:await arm("turn",n),river:await arm("river",n)});
  const bytes=gzipSync(JSON.stringify({version:1,source:entry.digest,board,menu,later,stages}));
  example[key]=filename(bytes);
  await writeFile(join(folder,example[key]),bytes);
  names.add(example[key]);
  console.log(id,steps.join(" / "),bytes.length+" bytes");
}
for (const name of original) if (!book.boards.some(b=>b[key]===name)) names.delete(name);
console.log("comparison",await packProfiles(library,book,names),"bytes");
const temp=join(folder,"horizon-"+process.pid+".tmp");
await writeFile(temp,JSON.stringify({...book,files:[...names]}));
await rename(temp,join(folder,"index.json"));
