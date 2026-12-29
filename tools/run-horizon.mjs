// Keep the ordinary comparison serial. A viewer may already have a full
// solve even when the large, local training directory has been moved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import spec from "../viewer/boards-btn-bb.json" with {type:"json"};
import { experiments } from "../viewer/board-horizon.js";
import { boardBytes, boardCatalog, horizonMenus } from "./board-catalog.mjs";
import { startBoard } from "./board-pack.mjs";

const [library,raw,...args]=process.argv.slice(2);
const requested=args.filter(a=>!["--plan","--sizes"].includes(a));
const ids=!requested.length?["k-nine","a-high"]:
  requested.length===1 && requested[0]==="--all"?spec.boards.map(b=>b.id):requested;
if (!raw || ids.length!==new Set(ids).size || ids.some(id=>!spec.boards.some(b=>b.id===id)))
  throw Error("node tools/run-horizon.mjs <library> <results> [--plan] [--all | board IDs]");
const points=[120,240,480,720,960];
const {entry,start,catalog}=await startBoard(library,spec);
const index=await boardCatalog(library,catalog,true);
if (!index) throw Error("先に Solve-Boards.cmd で通常表を作成してください。");
const {menu,later}=horizonMenus(true);
const mode=experiments.find(e=>e.route==="cb");
const unpack=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
async function complete(b) {
  if (!b[mode.file]) return false;
  const existing=await unpack(b[mode.file]);
  assert.equal(existing.version,1);
  assert.equal(existing.source,entry.digest);
  assert.deepEqual(existing.board,b.cards.slice(0,3));
  assert.deepEqual(existing.menu,menu);
  assert.deepEqual(existing.later,later);
  const {cutoff}=await unpack(b.file);
  for (const stage of existing.stages) {
    for (const street of [stage.turn,stage.river]) {
      assert.equal(street.iterations,stage.steps);
      assert.deepEqual(street.board,existing.board);
      assert.equal(street.pot,start.pot);
      assert.equal(street.stack,start.stack);
      assert.equal(street.cutoff,cutoff);
    }
  }
  return points.every(n=>existing.stages.some(stage=>stage.steps===n));
}

const queue=[];
console.log("BTNのCB "+menu.flop.cbet.join(" / ")+"% ・ リバーのベットなし／あり ・ "+points.at(-1)+"反復");
for (const id of ids) {
  const b=index.book.boards.find(b=>b.id===id);
  if (!b) throw Error(id+" の通常表がありません。先に Solve-Boards.cmd を実行してください。");
  const done=await complete(b);
  console.log(done?"収録済み":"計算対象",id,b.cards.slice(0,3).join(" "));
  if (!done) queue.push(id);
}
console.log("計算対象 "+queue.length+" / "+ids.length+" ボード");
if (args.includes("--plan") || !queue.length) process.exit(0);

// Let the CLI receive the console's Ctrl+C and finish writing its checkpoint.
let interrupted=false;
process.on("SIGINT",()=>{interrupted=true;});
async function run(program,argv) {
  if (interrupted) process.exit(130);
  const code=await new Promise((resolve,reject)=>{
    spawn(program,argv,{stdio:"inherit",windowsHide:true})
      .once("error",reject).once("exit",(code,signal)=>resolve(signal==="SIGINT"?130:code??1));
  });
  if (interrupted || code===130) process.exit(130);
  if (code!==0) process.exit(code);
}
const project="src/NpSolver";
await run("dotnet",["build","-c","Release",project,"-p:UseSharedCompilation=false"]);
for (const id of queue) {
  for (const arm of ["turn","river"]) {
    await run("dotnet",["run","-c","Release","--no-build","--project",project,"--",
      "horizon","viewer/boards-btn-bb.json",library,raw,arm,id,points.join(","),"--sizes"]);
  }
  await run(process.execPath,["tools/horizon.mjs",raw,library,"--sizes",id]);
}
await run(process.execPath,["tools/horizon-study.mjs",library,join(raw,"report--sizes.json"),"--sizes"]);
