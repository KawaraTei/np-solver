import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { actions, selection, split, improvement, advantage } from "../viewer/board-horizon.js";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/horizon-study.mjs <library> [report.json]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const sum=(items,fn)=>items.reduce((s,r)=>s+fn(r),0);
const near=(a,b,e=.00015)=>assert(Math.abs(a-b)<e,a+" vs "+b);
const show=(n,d=2)=>n==null?"—":(100*n).toFixed(d);
const reports=[];
for (const subject of book.boards.filter(b=>b.horizonFile)) {
  const data=await read(subject.horizonFile), counts=await read(subject.equityFile);
  const {menu,later,board,stages}=data;
  assert.equal(data.source,book.source);
  assert.deepEqual(board,subject.cards.slice(0,3));
  const decisions=actions(stages[0].turn);
  const checkpoints=[];
  for (const [k,stage] of stages.entries()) {
    const both=[stage.turn,stage.river];
    const last=k===stages.length-1;
    const previous=stages[k-1];
    for (const street of both) {
      assert.deepEqual(actions(street),decisions);
      assert.deepEqual(street.board,board);
      assert.equal(street.iterations,stage.steps);
      assert.deepEqual(street.ranges,stage.turn.ranges);
    }
    const measures=both.map(s=>({ev:s.ev,gain:s.gain,improvement:improvement(s),
      rake:s.pot-sum(s.ev,x=>x),seconds:s.seconds}));
    console.log(subject.id,stage.steps,"gain %",...measures.map(s=>show(s.improvement,4)));
    const moves=decisions.map(action=>{
      const {name,to,i}=action;
      const result=selection(stage,action,last?counts:null,previous);
      const {rate,play,reach,movement,overlap,views,pairs,drift}=result;
      const change=rate[1]-rate[0];
      near(change,play+reach);
      if (action.id===decisions[0].id) near(reach,0,1e-10);
      for (const [arm,v] of views.entries()) {
        near(sum(v.rows,r=>r.weight),1,1e-9);
        near(v.total,rate[arm]);
        if (!v.rivals) continue;
        const response=both[arm].nodes[v.action.next].actions[0].frequency;
        near(sum(v.rows,r=>r.fold*r.chosen),v.total*response);
      }
      const base={name,to,rate,change,play,reach,movement,overlap,drift};
      if (!last) return base;
      const group=axis=>{
        const rows=split(pairs,axis);
        for (let a=0;a<2;++a) near(sum(rows,g=>g.weight[a]*g.rate[a]),rate[a]);
        return rows.map(g=>[g.name,...g.weight,...g.rate,g.movement]);
      };
      function example(p) {
        const r=p.rows[0];
        const value=field=>p.rows.map(r=>r[field]);
        return {combo:p.combo.name,made:r.made,draw:r.draw,tags:r.tags,
          rate:value("frequency"),before:p.before,weight:value("weight"),
          ev:p.rows.map(r=>r.ev[i]),edge:p.rows.map(r=>advantage(r,i)),
          ...(views[0].rivals?{equity:value("equity"),fold:value("fold"),block:value("delta")}:{})};
      }
      const increases=pairs.filter(p=>p.play>0).slice(0,4).map(example);
      const decreases=pairs.filter(p=>p.play<0).slice(0,4).map(example);
      const low=views[0].rivals?views.map(v=>v.lowShare):undefined;
      const refs=pairs.filter(p=>["AsJs","AhJh","4s3s","4h3h"].includes(p.combo.name)).map(example);
      console.log(name,rate.map(x=>show(x)).join(" / "),"Δ",show(change),"move",show(movement),
        "drift",drift?.map(d=>show(d.movement)).join(" / "),"overlap",show(overlap),
        "↑", increases[0]?.combo,"↓",decreases[0]?.combo);
      return {...base,made:group("made"),draw:group("draw"),low,increases,decreases,refs};
    });
    for (const field of ["play","reach"]) near(sum(moves.slice(1),m=>m[field]),0,1e-9);
    checkpoints.push({steps:stage.steps,measures,moves});
  }
  reports.push({id:subject.id,board,menu,later,checkpoints});
}
assert(reports.length,"Pack the paired runs before comparing.");
if (output) await writeFile(output,roundJson({source:book.source,config:book.config,
  arms:["turn","river"],groupColumns:["category","weight0","weight1","rate0","rate1","weightedAbsoluteChange"],
  pot:book.pot,behind:book.behind,rake:book.rake,cap:book.cap,cutoff:book.cutoff,reports}));
