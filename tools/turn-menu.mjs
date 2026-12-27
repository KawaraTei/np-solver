// Reuse the three-size turn-only control. Each row changes only the next
// set of legal actions. Evaluate BTN at the same BB-check information set.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import book from "../viewer/boards-btn-bb.json" with {type:"json"};
import { cards, combos } from "../viewer/river-cards.js";
import { features } from "../viewer/board-study.js";
import { startBoard, project } from "./board-pack.mjs";
import { horizonMenus } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";

const [library,baseline,probes,output]=process.argv.slice(2);
if (!output) throw Error("node tools/turn-menu.mjs <library> <3-size control> <probes> <output.json>");
const {entry,catalog,start}=await startBoard(library,book);
const id="k-nine", board=book.boards.find(b=>b.id===id).cards.slice(0,3);
const indices=board.map(c=>cards.indexOf(c));
const {bets,raisePot}=book.menu;
const {menu,later}=horizonMenus(true);
const cases={
  control:later,
  "turn-bets":{bets,raisePot:[],jam:false},
  "turn-raises":{bets,raisePot,jam:false},
};
const near=(a,b)=>assert(Math.abs(a-b)<1e-8,a+" vs "+b);
const sum=(rows,f)=>rows.reduce((total,x,i)=>total+f(x,i),0);
let reference;
async function measure(name,turn,n) {
  const root=name==="control"?baseline:probes;
  const path=join(root,id,"sizes",name==="control"?"":name,"turn-"+n+".json.gz");
  const {version,street:f,horizon}=JSON.parse(gunzipSync(await readFile(path)));
  assert.equal(version,2);
  assert.equal(f.source,entry.digest);
  assert.deepEqual(f.board,board);
  assert.deepEqual(horizon,{turn,river:null});
  const {cutoff}=f.limits;
  assert.deepEqual(f.limits,{menu,cutoff,rake:catalog.rake,cap:catalog.cap,iterations:n,interval:n,targetPercent:0});
  const r=f.result;
  assert.equal(r.iterations,n);
  assert(r.gain.every(v=>v>=-1e-7 && Number.isFinite(v)));
  const view=project(f,start,{...book,menu},{floatEv:true});
  const rootCheck=r.nodes[0].actions;
  assert.deepEqual(rootCheck.map(a=>a.move),["Check"]);
  const btn=r.nodes[rootCheck[0].next], actions=btn.actions;
  assert.equal(btn.actor,1);
  assert.deepEqual(view.nodes[rootCheck[0].next].actions.slice(1).map(a=>a.pct),bets);
  const identity={cutoff,combos:r.combos,mass:btn.mass};
  reference??=identity;
  assert.deepEqual(identity,reference);
  const rows=r.combos[1].map((id,i)=>{
    const combo=combos[id];
    const nut=features(indices,combo).tags.includes("ナッツFD");
    const mix=actions.map(a=>a.mix[i]), ev=actions.map(a=>a.ev[i]);
    near(sum(mix,p=>p),1);
    return {hand:combo.name,mass:btn.mass[i],nut,mix,ev,edge:Math.max(...ev.slice(1))-ev[0]};
  });
  const rates=pool=>{
    const total=sum(pool,r=>r.mass);
    assert(total>0);
    return actions.map((_,i)=>sum(pool,r=>r.mass*r.mix[i])/total);
  };
  const mix=rates(rows);
  mix.forEach((v,i)=>near(v,actions[i].frequency));
  near(sum(rows,r=>r.mass*sum(r.ev,(v,i)=>v*r.mix[i])),r.ev[1]);
  const nuts=rows.filter(r=>r.nut);
  const samples=rows.filter(r=>r.nut || ["AsJs","Qh5h","8d6d"].includes(r.hand));
  const anchor=samples.find(s=>s.hand==="AhJh");
  assert(anchor?.nut && samples.length===nuts.length+3);
  const gainPct=100*sum(r.gain,x=>x)/start.pot;
  console.log(name,n,"gain %",gainPct.toFixed(4),"CB / nut FD CB / AhJh CB %",
    ...[mix,rates(nuts),anchor.mix].map(m=>(100*(1-m[0])).toFixed(2)),
    "AhJh check and best bet EV",anchor.ev[0].toFixed(4),Math.max(...anchor.ev.slice(1)).toFixed(4));
  return {name,n,turn,flop:menu,gainPct,ev:r.ev,mix,nutFD:rates(nuts),samples};
}
const reports=[];
for (const [name,turn] of Object.entries(cases))
  for (const n of [720,960]) reports.push(await measure(name,turn,n));
await writeFile(output,roundJson({id,board,source:entry.digest,pot:start.pot,stack:start.stack,
  rake:catalog.rake,cap:catalog.cap,cutoff:reference.cutoff,actions:["Check",...bets],reports}));
