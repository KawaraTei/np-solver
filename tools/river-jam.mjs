// Reproduce the actual transfer from a board link into the river solver.
// Inspect two or more holdings with the same betting history.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardCatalog, boardBytes } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { follow, riverInput } from "../viewer/board-data.js";
import { combos, parseBoard } from "../viewer/river-cards.js";
import { analyze, reactions, blockedHands, matchup, features } from "../viewer/board-study.js";
import { RiverSolver } from "../viewer/river-solver.js";

const [library,id,path,out,...names]=process.argv.slice(2);
if (!library || !id || !/^[0-7]+$/.test(path) || !out || !names.length)
  throw Error("node tools/river-jam.mjs library middle 01102102 report.json Qs9h Qs9d");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const example=book.boards.find(b=>b.id===id);
assert(example,"Unknown board");
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const state=await follow(example,[...path].map(Number),read);
assert(state.depth===2 && !state.end,"Open a river decision");
const {street,node,trail}=state;
const jam=node.actions.findIndex(a=>a.move==="Jam");
assert(jam>=0,"No all-in available here");
const input=riverInput(book,example,state,names[0]);
const board=parseBoard(input.board);
const byName=new Map(combos.map(c=>[c.name,c]));
const versus=matchup(board);
const points=[...new Set([street.iterations,2000,8000,20000])].sort((a,b)=>a-b);
const solver=new RiverSolver({...input,iterations:points.at(-1),target:0});
const prize=paid=>{
  const gross=input.pot+2*paid;
  return gross-Math.min(input.cap,gross*input.rake)-paid;
};
function summarize(rivals,row) {
  return names.map(name=>{
    const c=byName.get(name);
    const {mix,ev,weight,fold,delta,keptRemoved,foldRemoved,equity}=row(c);
    assert(weight>0 && fold!=null && equity!=null,name);
    const edge=ev[jam]-Math.max(...ev.filter((_,i)=>i!==jam));
    return {name,...features(board,c),weight,mix,ev,edge,fold,delta,keptRemoved,foldRemoved,equity,
      blockedContinues:blockedHands(rivals,c).slice(0,5)};
  });
}
const view=analyze(street,node,jam);
const original=summarize(view.rivals,c=>view.rows.find(r=>r.combo===c));
const stages=[];
for (const end of points) {
  solver.step(end-solver.iteration);
  const result=solver.result();
  let n=result.nodes[0];
  for (const t of trail.filter(t=>t.depth===2)) {
    const a=n.actions[Number(path[t.i])];
    assert.deepEqual([a.move,a.to],[t.action.move,t.action.to]);
    n=result.nodes[a.next];
  }
  assert.equal(n.actor,node.actor);
  assert.deepEqual(n.actions.map(a=>[a.move,a.to]),node.actions.map(a=>[a.move,a.to]));
  const reply=result.nodes[n.actions[jam].next];
  assert.deepEqual(reply.actions.map(a=>a.move),["Fold","Call"]);
  const rivals=result.hands.map((name,i)=>({combo:byName.get(name),weight:reply.own[i],fold:reply.actions[0].mix[i]}))
    .filter(r=>r.weight>0);
  const effect=reactions(rivals,versus);
  const selected=summarize(rivals,c=>{
    const i=result.hands.indexOf(c.name);
    const {equity,fold,...rest}=effect(c);
    // Uncalled excess comes back. The fold payoff uses only matched chips.
    const called=equity*(prize(input.stack)+input.stack)-input.stack;
    const direct=n.paid+fold*prize(n.facing)+(1-fold)*called;
    const ev=n.actions.map(a=>a.ev[i]);
    assert(Math.abs(ev[jam]-direct)<1e-7,"All-in EV disagrees with enumeration");
    return {...rest,equity,fold,weight:n.reach[i]/n.probability,ev,mix:n.actions.map(a=>a.mix[i])};
  });
  console.log(end,result.status.percent.toFixed(5)+"% pot",...selected.map(s=>
    s.name+" "+(100*s.mix[jam]).toFixed(2)+"% edge "+s.edge.toFixed(4)+"bb Fold change "+(100*s.delta).toFixed(3)+"pt"));
  stages.push({status:result.status,reach:n.probability,selected});
}
await writeFile(out,roundJson({id,path,source:book.source,board:input.board,pot:input.pot,stack:input.stack,
  rake:input.rake,cap:input.cap,menu:book.menu,actor:node.actor,actions:node.actions.map(a=>[a.move,a.to]),
  rare:state.rare,iterations:street.iterations,original,stages}));
