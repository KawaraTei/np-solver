import assert from "node:assert/strict";
import {join} from "node:path";
import {rename,writeFile} from "node:fs/promises";
import spec from "../viewer/boards-btn-bb.json" with {type:"json"};
import {startBoard} from "./board-pack.mjs";
import {boardCatalog} from "./board-catalog.mjs";
import {flopContext,packFlop} from "./runout-pack.mjs";

const [original,folder,library,...ids]=process.argv.slice(2);
if (!library) throw Error("node tools/runout-study.mjs <normal results> <study results> <library> [board IDs...]");
const {catalog,start}=await startBoard(library,spec);
const {book}=await boardCatalog(library,catalog,true);
const examples=book.boards.filter(b=>!ids.length || ids.includes(b.id));
assert(examples.length && (!ids.length || examples.length===ids.length),"Unknown or duplicate board");
const boards=[];
for (const b of examples) {
  const ctx=await flopContext(library,original,book,b,start);
  const result=await packFlop(ctx,folder,library);
  console.log(b.id,ctx.index.cb+"% CB",result.bytes,"bytes");
  boards.push(result);
}
const temp=join(library,"runouts-"+process.pid+".tmp");
await writeFile(temp,JSON.stringify({version:2,config:book.config,source:book.source,boards}));
await rename(temp,join(library,"runouts.json"));
console.log({boards:boards.length,turns:boards.length*49,rivers:boards.length*49*48*2,
  bytes:boards.reduce((n,b)=>n+b.bytes,0)});
