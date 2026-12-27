import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { follow, label } from "../viewer/board-data.js";
import { boardBytes,boardCatalog } from "./board-catalog.mjs";
import { mix, overlap, roundJson, selected, study } from "./board-stats.mjs";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/board-study.mjs <library> [output.json]");
const index=JSON.parse(await readFile(join(library,"data","index.json")));
const {book,names}=await boardCatalog(library,index,true);
const pct=v=>v==null?"-":(100*v).toFixed(1);
const reports=[];
for (const b of book.boards) {
  const cache=new Map();
  async function read(name) {
    assert(names.has(name));
    if (!cache.has(name)) cache.set(name,JSON.parse(gunzipSync(await boardBytes(library,name))));
    return cache.get(name);
  }
  const counts=await read(b.equityFile);
  const lines=[];
  const flop=await read(b.file);
  const oop=flop.nodes[0], opener=flop.nodes[oop.actions.find(a=>a.move==="Check").next];
  // BB check, BTN 33% / BB call, turn 75% / BB call, river 75%.
  // Each size is identified by its percentage before recording the link.
  const path=[];
  const traverse=()=>follow(b,path,read);
  async function choose(move,pct) {
    const {node}=await traverse();
    const i=node.actions.findIndex(a=>a.move===move && (pct==null || pct===a.pct));
    assert(i>=0);
    path.push(i);
  }
  for (const [d,bet] of [33,75,75].entries()) {
    if (d) await choose("Call");
    await choose("Check");
    const turn=await traverse();
    await choose("Bet",bet);
    const {street,node,depth,rare}=await traverse();
    assert(node.actor===0 && depth===d);
    const sizes={},views=[];
    for (const [i,a] of node.actions.entries()) {
      if (a.move!=="Raise" && a.move!=="Jam") continue;
      const {summary,view}=study(street,node,i,counts);
      if (a.move==="Raise") views.push(view);
      sizes[label(a,node,true)]=summary;
    }
    const same=views.length===2?overlap(...views):null;
    const gap=100*(street.gain[0]+street.gain[1])/street.pot;
    lines.push({path:path.join(""),pot:street.pot,iterations:street.iterations,gap,entry:street.reach,
      reach:node.reach,rare,ip:mix(turn.node),bb:mix(node),sizes,overlap:same});
    const display=Object.values(sizes).map(s=>pct(s.rate)+"/"+pct(s.low)).join(" ");
    console.log(b.id,path.join(""),"reach",pct(node.reach),"rate/low",display,"overlap",pct(same),rare?"*":"");
  }
  reports.push({id:b.id,cards:b.cards,summary:b.summary,lead:mix(oop),
    btn:selected(flop,opener,["AsJs","AhJh"]),lines});
}
if (output) await writeFile(output,roundJson({source:book.source,config:book.config,
  groupColumns:["category","withinGroup","shareOfAllChoosingSize"],reports}));
