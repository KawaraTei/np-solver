// Sensitivity runs use the same source ranges and turn action tree as
// the viewer. Only the stopping rule and the first bet menu can differ.
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import book from "../viewer/boards-btn-bb.json" with { type: "json" };
import { startBoard, project } from "./board-pack.mjs";
import { mix, selected, study, overlap, roundJson } from "./board-stats.mjs";
import { label } from "../viewer/board-data.js";

const [mode,folder,library,raw,out]=process.argv.slice(2);
const rounds=1440;
const variants=[
  ["long",["k-nine","a-high"]],
  ["restricted",["k-nine"],{lead:[33],cbet:book.menu.bets,jam:false}],
  ["extra50",["k-nine"],{lead:[33],cbet:[...book.menu.bets,50].sort((a,b)=>a-b),jam:false}],
];
function plan(ids,flop) {
  const boards=ids.map(id=>book.boards.find(b=>b.id===id));
  assert(boards.every(Boolean));
  return {...book,boards,menu:flop?{...book.menu,flop}:book.menu,iterations:[rounds,...book.iterations.slice(1)],
    targetPercent:[0,...book.targetPercent.slice(1)]};
}
if (mode==="plan" && folder) {
  await mkdir(folder,{recursive:true});
  for (const [name,ids,flop] of variants) {
    const variant=plan(ids,flop);
    await writeFile(join(folder,name+".json"),JSON.stringify(variant,null,2)+"\n");
    console.log("boards",join(folder,name+".json"),"<library>",join(folder,name),"--flop-only");
  }
} else if (mode==="report" && out) {
  await report();
} else throw Error("flop-compare.mjs plan <experiments> | report <experiments> <library> <ordinary results> <output.json>");

async function report() {
  const {start,entry,catalog}=await startBoard(library,book);
  const cases=[], saved=new Map(), controls=new Map();
  const handNames=["4s3s","4h3h","5d3d","AsJs","AhJh"];
  const read=async path=>JSON.parse(gunzipSync(await readFile(path)));
  const base=["ordinary",variants[0][1]];
  for (const [name,ids,flop] of [base,...variants]) for (const id of ids) {
    const config=name==="ordinary"?book:plan(ids,flop);
    const dir=name==="ordinary"?raw:join(folder,name);
    const f=await read(join(dir,id,"f.json.gz"));
    const eq=await read(join(dir,id,"equity.json.gz"));
    assert.equal(f.source,entry.digest);
    assert.deepEqual(f.board,config.boards.find(b=>b.id===id).cards.slice(0,3));
    assert.deepEqual(f.limits,{menu:config.menu,cutoff:eq.cutoff,rake:catalog.rake,cap:catalog.cap,
      iterations:config.iterations[0],interval:config.interval[0],targetPercent:config.targetPercent[0]});
    assert.equal(eq.source,f.source);
    assert.deepEqual(eq.cards.slice(0,3),f.board);
    assert.deepEqual(eq.counts.combos,f.result.combos);
    if (name==="ordinary") controls.set(id,eq);
    assert.equal(eq.cutoff,controls.get(id).cutoff);
    assert.deepEqual(eq.counts,controls.get(id).counts);
    const street=project(f,start,config);
    if (name!=="ordinary") assert.equal(street.iterations,rounds);
    const lead=street.nodes[0];
    const ip=street.nodes[lead.actions.find(a=>a.move==="Check").next];
    const cbet=ip.actions.findIndex(a=>a.pct===33);
    assert(cbet>=0);
    const bb=street.nodes[ip.actions[cbet].next];
    const gain=100*(street.gain[0]+street.gain[1])/street.pot;
    const run={name,id,board:f.board,cutoff:eq.cutoff,steps:street.iterations,gain,ev:street.ev,flop,lead:mix(lead),ip:mix(ip),bb:mix(bb),bbReach:bb.reach,
      ipHands:selected(street,ip,handNames),bbHands:selected(street,bb,handNames),raises:{}};
    function analyze(node,i,size) {
      const {summary,view}=study(street,node,i,eq.counts);
      const key=other=>[id,size,other].join("/");
      const compare={};
      for (const [other] of [base,...variants]) {
        const prev=saved.get(key(other));
        if (prev) compare[other]={overlap:overlap(prev,view),lowOverlap:overlap(prev,view,true)};
      }
      saved.set(key(name),view);
      return {...summary,compare};
    }
    run.cbet=analyze(ip,cbet,"CB33%");
    for (const [i,action] of bb.actions.entries()) {
      if (action.move!=="Raise") continue;
      const size=label(action,bb,true);
      run.raises[size]=analyze(bb,i,size);
    }
    console.log(id,name,run.steps,"gain %",gain.toFixed(3),...["Check","33%","50%","75%","125%"].map(k=>run.ip[k]?.toFixed(4)??"-"),
      ...Object.values(run.raises).map(a=>[a.rate,a.low,a.compare.ordinary?.overlap].map(v=>v?.toFixed(4)).join("/")));
    cases.push(run);
  }
  await writeFile(out,roundJson({source:entry.digest,menu:book.menu,rake:catalog.rake,cap:catalog.cap,pot:start.pot,cases}));
}
