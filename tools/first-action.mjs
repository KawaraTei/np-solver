import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { cards } from "../viewer/river-cards.js";
import { features } from "../viewer/board-study.js";
import { cbChange, experiments, firstAction } from "../viewer/board-horizon.js";
import { rareReach } from "../viewer/board-data.js";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/first-action.mjs library [report.json]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const mode=experiments.find(e=>e.route==="cb");
const total=(rows,f)=>rows.reduce((s,r)=>s+f(r),0);
const near=(x,y,tol=1e-9)=>assert(Math.abs(x-y)<tol,x+" vs "+y);
const reports=[];
for (const b of book.boards.filter(x=>x[mode.file])) {
  const source=b[mode.file];
  const data=JSON.parse(gunzipSync(await boardBytes(library,source)));
  assert.equal(data.source,book.source);
  assert.deepEqual(data.board,b.cards.slice(0,3));
  const board=data.board.map(c=>cards.indexOf(c));
  const checkpoints=data.stages.map((stage,j)=>{
    const {turn,river,steps}=stage, mixes=cbChange(turn,river);
    const {rows,...values}=firstAction(stage,mixes);
    near(total(rows,r=>r.weight),1);
    // Verify that the packed frequencies, EVs and reach reproduce the
    // native profile. An unconstrained best response may also change
    // later play and cannot be worse than the best first action.
    const residual=values.native-river.ev[1];
    near(residual,0,2e-5);
    assert(values.gain>=-1e-9 && values.gain<=river.gain[1]+2e-5);
    assert(values.rareHand<=values.gross && values.rareAction<=values.gross);
    const action=mixes.labels.map((label,i)=>({label,
      contribution:total(rows,r=>r.weight*r.terms[i]),frequency:mixes.rate.map(m=>m[i])}));
    near(total(action,a=>a.contribution),values.gap);
    const metrics={steps,movement:mixes.total,residual,btnGain:river.gain[1],...values,action};
    if (j!==data.stages.length-1) return metrics;
    for (const r of rows) Object.assign(r,features(board,r.combo));
    function by(key) {
      const groups=[];
      for (const [name,items] of Map.groupBy(rows,r=>r[key])) {
        const weight=total(items,r=>r.weight);
        const contribution=total(items,r=>r.weight*r.gap);
        groups.push({name,weight,contribution,gap:contribution/weight,
          rareHand:total(items,r=>r.weight*r.rareHand),rareAction:total(items,r=>r.weight*r.rareAction)});
      }
      near(total(groups,g=>g.weight),1);
      near(total(groups,g=>g.contribution),values.gap);
      return groups.sort((a,b)=>b.contribution-a.contribution);
    }
    const examples=rows.sort((a,b)=>b.weight*b.gap-a.weight*a.gap).slice(0,5)
      .map(({combo,made,draw,mix,weight,ev,native,swapped,gap,rareHand,rareAction})=>
        ({hand:combo.name,made,draw,mix,weight,values:ev[1],native,swapped,gap,rareHand,rareAction}));
    return {...metrics,made:by("made"),draw:by("draw"),examples};
  });
  const now=checkpoints.at(-1),prior=checkpoints.at(-2);
  const drift=prior?Math.abs(now.gap-prior.gap):null;
  const mbb=x=>x==null?"—":(x*1000).toFixed(3);
  console.log(b.id,"first, drift, BR, rare hand / action (mbb)",...[now.gap,drift,now.btnGain,now.rareHand,now.rareAction].map(mbb));
  reports.push({id:b.id,board:data.board,source,drift,checkpoints});
}
assert(reports.length,"Pack paired three-size flops first.");
if (output) await writeFile(output,roundJson({rareReach,reports}));
