// SRP river convergence check on the two turn paths used by the viewer.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {boardCatalog,boardBytes} from "./board-catalog.mjs";
import {follow,riverInput} from "../viewer/board-data.js";
import {RiverSolver} from "../viewer/river-solver.js";
import {combos,parseBoard} from "../viewer/river-cards.js";
import {matchup,reactions} from "../viewer/board-study.js";

const [lib,out]=process.argv.slice(2);
if(!out) throw Error("node tools/feedback_river_check.mjs library results.json");
const catalog=JSON.parse(await readFile(join(lib,"data","index.json")));
const {book}=await boardCatalog(lib,catalog,true);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(lib,name)));
const cards=new Map(combos.map(c=>[c.name,c]));
const results=[];
const sum=xs=>xs.reduce((a,b)=>a+b,0);

async function enter(example,path,bet) {
  const state=await follow(example,[...path,0],read);
  if(!bet) return [...path,0,0];
  const choices=state.node.actions;
  const selected=choices.filter(a=>a.move==="Bet").sort((a,b)=>b.frequency-a.frequency)[0];
  const call=state.street.nodes[selected.next].actions.findIndex(a=>a.move==="Call");
  assert(call>=0);
  return [...path,0,choices.indexOf(selected),call];
}

function inspect(result,to) {
  const {nodes,hands,input,status}=result;
  const btn=nodes[nodes[0].actions[0].next];
  const sizes=btn.actions.filter(a=>a.move!=="Check");
  const bet=to?sizes.find(a=>a.to===to):sizes.sort((a,b)=>b.frequency-a.frequency)[0];
  const bb=nodes[bet.next];
  const call=bb.actions.find(a=>a.move==="Call");
  const pot=input.pot+2*bet.to;
  const net=pot-Math.min(input.cap,pot*input.rake);
  const equityNeeded=bet.to/net;
  const versus=matchup(parseBoard(input.board));
  const vsCall=reactions(hands.map((name,i)=>({
    combo:cards.get(name),weight:bb.own[i],fold:1-call.mix[i]
  })).filter(h=>h.weight>0),versus);
  const bluffs=[], catches=[];
  for(const [i,hand] of hands.entries()) {
    // Exact all-combo equity vs the betting range reproduces a flat call.
    if(bb.reach[i]>1e-12){
      assert(Math.abs(call.ev[i]-(bb.equity[i]*net-bet.to))<1e-7);
      if(Math.abs(bb.equity[i]-equityNeeded)<=.03)
        catches.push({hand,eq:bb.equity[i],call:call.mix[i],ev:call.ev[i],weight:bb.reach[i]});
    }
    const weight=btn.reach[i]*bet.mix[i];
    if(weight>1e-10){
      const eq=vsCall(cards.get(hand)).equity;
      if(eq!=null && eq<.1) bluffs.push({hand,eq,bet:bet.mix[i],weight});
    }
  }
  const top=rows=>rows.sort((a,b)=>b.weight-a.weight).slice(0,4);
  return {steps:status.iteration,gapPercent:status.percent,to:bet.to,bet:bet.frequency,
    bbCheck:nodes[0].actions[0].frequency,bbCall:call.frequency,equityNeeded,
    lowEquity:sum(bluffs.map(h=>h.weight))/bb.probability,bluffs:top(bluffs),catches:top(catches)};
}

for(const id of ["a-high","k-nine"]){
  const example=book.boards.find(b=>b.id===id);
  const flop=await enter(example,[],true);
  for(const bet of [false,true]){
    const path=await enter(example,flop,bet);
    const state=await follow(example,path,read);
    assert.equal(state.depth,2);
    const input=riverInput(book,example,state);
    const solver=new RiverSolver({...input,iterations:8000,target:0});
    solver.step(2000);
    const first=solver.result();
    solver.step(6000);
    const last=inspect(solver.result());
    const prior=inspect(first,last.to);
    console.log(id,path.join(""),input.pot,last.to,prior.gapPercent,last.gapPercent);
    results.push({id,board:input.board,line:input.source.line,path:path.join(""),pot:input.pot,prior,last});
  }
}
await writeFile(out,JSON.stringify(results,null,2)+"\n");
