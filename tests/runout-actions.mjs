import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {boardBytes} from "../tools/board-catalog.mjs";
import {getStudy,getTurn,riverRows} from "../viewer/runout-data.js";
import {riverStrategy} from "../viewer/runout-solve.js";
import {solveRiver} from "../viewer/river-solver.js";
import {blocks,combos,cards} from "../viewer/river-cards.js";

const library=process.argv[2] || "library";
const book=JSON.parse(await readFile(join(library,"boards","index.json")));
const manifest=JSON.parse(await readFile(join(library,"runouts.json")));
const flop=book.boards.find(b=>b.id==="k-nine");
const runoutFile=manifest.boards.find(b=>b.id===flop.id).file;
const read=async file=>JSON.parse(gunzipSync(await boardBytes(library,file)));
const index=await getStudy({...flop,runoutFile},read);
const turn=await getTurn(index,"As",read);
const row=riverRows(turn).find(r=>r.card==="2c");
const board=[...turn.board,row.card],mask=board.map(c=>cards.indexOf(c));
const spot={book,index,turn,row,board,path:0};
const near=(a,b,epsilon=1e-9)=>assert(Math.abs(a-b)<epsilon,a+" vs "+b);

// Shim just the browser transport. Run the real solver for both lines.
const nativeWorker=globalThis.Worker;
let running=0;
globalThis.Worker=class {
  constructor(){running++;}
  postMessage(input) {
    this.task=setImmediate(()=>{
      try {this.onmessage({data:{result:solveRiver(input)}});}
      catch(e) {this.onmessage({data:{error:e.message}});}
    });
  }
  terminate(){clearImmediate(this.task);running--;}
};

try {
  const controller=new AbortController();
  const request=riverStrategy(spot,controller.signal);
  controller.abort();
  await assert.rejects(request,{name:"AbortError"});
  assert.equal(running,0);
  const invalid={...spot,row:{...row,steps:0}};
  await assert.rejects(riverStrategy(invalid,new AbortController().signal),/反復上限/);
  assert.equal(running,0);
  for (const [path,point] of [row,row.other].entries()) {
    const street=await riverStrategy({...spot,path},new AbortController().signal);
    assert.equal(running,0);
    assert.equal(street.pot,turn.lines[path].pot);
    assert.equal(street.stack,turn.lines[path].stack);
    const {nodes}=street;
    for (const [seat,expected] of point.actions.entries()) {
      const node=seat?nodes[nodes[0].actions[0].next]:nodes[0];
      assert.equal(node.actor,seat);
      assert.equal(node.actions.length,expected.length);
      assert.deepEqual(node.actions.filter(a=>a.move==="Bet").map(a=>a.pct),book.menu.bets);
      for (const [j,action] of node.actions.entries()) {
        near(action.frequency,expected[j],.000001);
        if (j===0) continue;
        const reply=nodes[action.next];
        for (const [k,p] of point.replies[seat][j-1].entries())
          near(reply.actions[k].frequency,p,.000001);
      }
    }
    for (const node of nodes) {
      near(node.rows.reduce((s,r)=>s+r.weight,0),1);
      for (const {combo,mix,ev} of node.rows) {
        assert.equal(combo,combos[combo.id]);
        assert(!blocks(combo,mask));
        assert.equal(mix.length,node.actions.length);
        assert.equal(ev.length,mix.length);
        assert(ev.every(Number.isFinite));
      }
      for (const [j,action] of node.actions.entries()) {
        if (action.move==="Raise") assert(book.menu.raisePot.includes(action.pct));
        if (action.move==="Jam") assert.equal(action.pct,undefined);
        near(node.rows.reduce((s,r)=>s+r.weight*r.mix[j],0),action.frequency);
      }
    }
  }
} finally {
  if (nativeWorker) globalThis.Worker=nativeWorker;
  else delete globalThis.Worker;
}
console.log("Kh9h4s As 2c: both river action tables match published bets and replies.");
