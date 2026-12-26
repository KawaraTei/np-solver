import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sizeReports, sizeGuide } from "./size-reports.mjs";
import { fourBetAt } from "../viewer/sizes.js";
import { blindExamples } from "./size-config.mjs";

const [folder, ...options] = process.argv.slice(2);
if (!folder || options.some(o => !["--all","--models","--published"].includes(o)) ||
    options.includes("--all") && options.includes("--published"))
  throw Error("node tools/fours.mjs library [--models] [--all|--published]");
const index = JSON.parse(await readFile(join(folder,"data/index.json")));
const reports = await sizeReports(index,folder,true);
const rows = sizeGuide(reports);
if (!rows) throw Error("No matching raise size studies");
const mbb = v => (v*1000).toFixed(2);
const examples = options.includes("--published") ? await blindExamples() : null;
console.log("Open vs seat model | 3B > 4B | best 4B by sample | max loss (mbb) | "+
  (examples ? "published" : "standard")+" 4B, EV change (mbb)");
for (const {opener,open,defender,standard} of rows) {
  const example = examples?.[opener]?.bets.find(([seat])=>seat===defender);
  if (examples && !example) continue;
  if (example && examples[opener].open!==open) throw Error("Different opening size for "+opener);
  const reference = example ? example.slice(1) : standard;
  const {models} = reports.get(opener).raises;
  for (const {kind,groups} of options.includes("--models") ? models : models.slice(0,1)) {
    const group = groups[defender];
    const amounts = options.includes("--all") ? group.picks.map(i=>group.fixed[i].three) : [reference[0]];
    for (const t of amounts) {
      const result = fourBetAt(group,t,reference);
      if (!result) throw Error("Missing 3-bet at "+opener+" vs "+defender);
      const {four,samples,maxLoss} = result;
      const base = t === reference[0] ? reference[1]+" "+samples.map(v=>mbb(v.delta)).join("/") : "—";
      console.log(opener,open,"vs",defender,kind,"|",t,">",four,"|",
        samples.map(v=>v.best).join("/"),"|",mbb(maxLoss),"|",base);
    }
  }
}
