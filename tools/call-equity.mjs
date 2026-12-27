// Match the published K94 example by distinguishing a flat call from
// all continuations. The reference strategy is never an input.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { decodeRows, rareReach } from "../viewer/board-data.js";
import { experiments } from "../viewer/board-horizon.js";
import { analyze, showdownByReply } from "../viewer/board-study.js";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/call-equity.mjs library [report.json]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const mode=experiments.find(e=>e.route==="cb");
const reports=[];
const near=(a,b)=>assert(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<1e-9,a+" vs "+b);
const mass=g=>g.rate*(g.equity??0);
const pc=x=>x==null?"—":(x*100).toFixed(2);
for (const id of ["k-nine","k-rainbow"]) {
  const b=book.boards.find(b=>b.id===id);
  if (!b?.[mode.file]) continue;
  const source=b[mode.file], counts=await read(b.equityFile);
  const data=await read(source),stage=data.stages.at(-1);
  assert.equal(data.source,book.source);
  const hands=["AsJs","AhJh","Qh5h","8d6d","As5h"];
  for (const arm of ["turn","river"]) {
    const street=stage[arm], root=street.nodes[0];
    assert.equal(root.actions[0].frequency,1);
    const node=street.nodes[root.actions[0].next];
    const chosen=decodeRows(street,node).filter(r=>hands.includes(r.combo.name));
    assert.equal(chosen.length,hands.length);
    const samples=chosen.map(r=>({hand:r.combo.name,checkFrequency:r.mix[0],bets:[]}));
    for (const [i,bet] of node.actions.entries()) {
      if (bet.move!=="Bet") continue;
      const equity=showdownByReply(street,node,bet,counts);
      const all=analyze(street,node,i,counts);
      for (const [index,r] of chosen.entries()) {
        const v=equity(r.combo), original=all.rows.find(x=>x.combo.id===r.combo.id);
        near(v.fold.rate,original.fold);
        near(v.continue.equity,original.equity);
        near(mass(v.fold)+mass(v.continue),v.check);
        assert(v.call && v.raise,"Split unavailable for "+r.combo.name);
        near(v.call.rate+v.raise.rate,v.continue.rate);
        near(mass(v.call)+mass(v.raise),mass(v.continue));
        const s=samples[index];
        if (s.bets.length) near(v.check,s.bets[0].check);
        s.bets.push({pct:bet.pct,frequency:r.mix[i],reach:bet.frequency,thin:bet.frequency<rareReach,
          evVsCheck:r.ev[i]-r.ev[0],...v});
      }
    }
    for (const s of samples) {
      assert.equal(s.bets.length,3);
      console.log(id,arm,s.hand,"check freq, equity, called / continued by CB",pc(s.checkFrequency),
        pc(s.bets[0].check),...s.bets.map(v=>pc(v.call.equity)+"/"+pc(v.continue.equity)));
    }
    reports.push({id,board:data.board,source,steps:stage.steps,arm,samples});
  }
}
assert(reports.length,"Pack a three-size K94 comparison first.");
if (output) await writeFile(output,roundJson({reports}));
