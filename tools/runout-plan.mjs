import {writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import book from "../viewer/boards-btn-bb.json" with {type:"json"};
import {cards} from "../viewer/river-cards.js";

export function turnPlan(boards=book.boards,includeRivers=true) {
  // Do not drop suit variants. Earlier play need not give two suits the same weights.
  return boards.flatMap(({id,cards:board})=>{
    const remaining=cards.filter(c=>!board.slice(0,3).includes(c));
    return remaining.map(turn=>({id,turn,rivers:includeRivers?remaining.filter(c=>c!==turn):[]}));
  });
}

if (import.meta.url===pathToFileURL(resolve(process.argv[1]||"")).href) {
  const [output,...args]=process.argv.slice(2);
  const ids=args.filter(s=>s!=="--turns-only");
  const boards=book.boards.filter(b=>!ids.length || ids.includes(b.id));
  if (!output || ids.length && ids.length!==boards.length) throw Error("node tools/runout-plan.mjs <plan.json> [--turns-only] [board IDs...]");
  const jobs=turnPlan(boards,!args.includes("--turns-only"));
  await writeFile(output,JSON.stringify(jobs,null,2));
  console.log(boards.length+" flops, "+jobs.length+" turns, "+jobs.reduce((n,j)=>n+2*j.rivers.length,0)+" river solves");
}
