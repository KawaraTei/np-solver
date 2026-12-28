import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { seats } from "../viewer/strategy.js";
import { sizingConfig, alternateSeed, contrastBets, blindExamples, searchWindows } from "./size-config.mjs";

const [folder, concurrency="3"] = process.argv.slice(2);
if (!folder) throw Error("node tools/size-plans.mjs <folder> [workers]");
const base = await sizingConfig(+concurrency);
const stack = base.focus.stack;
const co = JSON.parse(await readFile(new URL("../config/size-field-co.json",import.meta.url)));
assert.equal(co.stack,stack);
const [grid, ...coExamples] = co.searches;
const examples = await blindExamples(co);
await mkdir(folder,{recursive:true});
const save = (id, value) => writeFile(join(folder,id+".json"),JSON.stringify(value,null,2)+"\n");
await save("screen",base);
await save("alternate",{...base,chance:{...base.chance,seed:alternateSeed}});
const fine = await sizingConfig(+concurrency,true);
const {publicFlops, ...noPublic} = fine.focus;
const moreIterations = {...fine,chance:base.chance,focus:noPublic};
const morePrivate = {...fine,focus:noPublic};
for (const [id, cfg] of [["fine",fine],["iterations",moreIterations],["private",morePrivate]]) {
  await save(id,cfg);
  await save(id+"-alt",{...cfg,chance:{...cfg.chance,seed:alternateSeed}});
}
const control = {stack,opening:co.opening,searches:[
  {defenders:grid.defenders,threeBets:contrastBets,fourFactors:[2]}]};
await save("CO-control",control);
await save("CO-control-field",{...control,field:true});
const matched = {stack, opening:co.opening, searches:[{...grid,addMinimum:true},...coExamples]};
await save("CO-fine",matched);
// The first comparison reached the largest available 3-bet for both
// blinds. Bracket it and fill the 1bb gaps for every seat equally.
const extended = {...matched,searches:[...matched.searches,
  {...grid,threeBets:[14.5,16,18,8.5,10.5,12.5,6.5],addMinimum:true,addReference:false}]};
await save("CO-extended",extended);

// An extra plan can run while the main scan is still active. It must not
// reuse its directory. Merge both directories through tools/sizes.mjs.
function halfSteps(opener,plan) {
  const additions = [];
  for (const [d,{min,max}] of Object.entries(searchWindows[opener])) {
    const active = plan.searches.filter(g=>g.defenders.includes(d));
    const seen = new Set(active.flatMap(g=>g.threeBets));
    if (active.some(g=>g.addReference))
      seen.add(base.sizing.direct.lines.find(l=>l.opener===opener && l.defender===d).threeBet);
    const threeBets = [];
    for (let t=min;t<=max;t+=0.5) if (!seen.has(t)) threeBets.push(t);
    if (threeBets.length) additions.push({defenders:[d],threeBets,fourFactors:grid.fourFactors,addMinimum:true});
  }
  assert(additions.length);
  return {...plan,searches:additions};
}
await save("CO-extra-fine",halfSteps("CO",extended));
const wide = JSON.parse(await readFile(new URL("../config/size-co.json",import.meta.url)));
assert.equal(wide.opening,co.opening);
const [menu] = wide.searches;
await save("CO-wide",{ ...wide, searches:[
  {...menu,addMinimum:true},
  {defenders:menu.defenders,threeBets:grid.threeBets,fourFactors:[3.25]},
  {...menu,swapPosition:true},
  {...menu,mode:"Menu"}
] });
for (const op of seats.slice(0,-1)) {
  const field = base.threeWay.field.openers.includes(op);
  const joint = base.threeWay.lines.find(l => l.opener === op && l.solveOpen && l.stack === stack);
  const opening = field ? op+".field" : joint ? op+"."+joint.caller+".BB.joint" : op;
  const defenders = seats.slice(seats.indexOf(op)+1);
  // The CLI schedules field work independently of this file's order.
  // In direct comparisons, try the blinds first.
  const searches = defenders.toReversed().map(d => {
    const ip = !["SB","BB"].includes(d) || op === "SB";
    return {...grid,defenders:[d],threeBets:ip ? [6.5,...grid.threeBets] : [...grid.threeBets,16],
      addMinimum:true};
  });
  if (op === "CO") searches.push(...coExamples);
  else for (const [d,t,f] of examples[op]?.bets ?? [])
    searches.push({defenders:[d],threeBets:[t],fourBets:[f],fourFactors:grid.fourFactors,addMinimum:true});
  const plan = {stack,opening,searches};
  await save(op+"-direct",plan);
  if (field || joint) await save(op+"-field",{...plan,field:true});
  const extra = halfSteps(op,plan);
  await save(op+"-extra-direct",extra);
  if (field || joint) await save(op+"-extra-field",{...extra,field:true});
  console.log(opening,defenders.join(" "),field || joint ? "direct + field" : "direct");
}
