// The phone and the benchmark use the same rounded summary.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { rareReach } from "../viewer/board-data.js";
import { blockerThreshold } from "../viewer/board-study.js";
import { experiments } from "../viewer/board-horizon.js";

const [library,output]=process.argv.slice(2);
if (!library) throw Error("node tools/raise-blockers.mjs library [report.json]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const mode=experiments.find(m=>m.route==="cb");
const profiles=JSON.parse(gunzipSync(await boardBytes(library,book[mode.profiles])));
const boards=book.boards.filter(b=>b[mode.file]);
assert.deepEqual(profiles.map(p=>p.id),boards.map(b=>b.id));
const pct=v=>v==null?"—":(100*v).toFixed(2);
const reports=[];
for (const [i,p] of profiles.entries()) {
  const board=boards[i], study=p.blockers;
  assert(study && study.blockerThreshold===blockerThreshold && study.rareReach===rareReach,
    "Repack the paired three-size flops with their two latest checkpoints.");
  assert.equal(study.reports.length,2);
  for (const report of study.reports) {
    assert.equal(report.source,board[mode.file]);
    assert.deepEqual(report.steps,[p.previous,p.steps]);
    assert.deepEqual(report.board,board.cards.slice(0,3));
    for (const arm of ["turn","river"]) {
      const {current:c,status}=report[arm];
      console.log(p.id,report.raise,arm,"flop",pct(c.lowRaised),"per CB",pct(c.perCb),
        "of raises",pct(c.amongRaises),"more",pct(c.byBand.more.available),
        pct(c.byBand.more.matched),pct(c.byBand.more.share),status);
    }
    reports.push(report);
  }
}
assert(reports.length,"Pack paired three-size solutions first.");
if (output) await writeFile(output,roundJson({blockerThreshold,rareReach,reports}));
