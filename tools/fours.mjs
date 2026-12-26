import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sizeReports, sizeGuide } from "./size-reports.mjs";
import { fourBetAt } from "../viewer/sizes.js";

const [folder, ...options] = process.argv.slice(2);
if (!folder || options.some(o => !["--all","--models"].includes(o)))
  throw Error("node tools/fours.mjs library [--models] [--all]");
const index = JSON.parse(await readFile(join(folder,"data/index.json")));
const reports = await sizeReports(index,folder,true);
const rows = sizeGuide(reports);
if (!rows) throw Error("No matching raise size studies");
const mbb = v => (v*1000).toFixed(2);
console.log("Open vs seat model | 3B > 4B | best 4B by sample | max loss (mbb) | standard 4B, EV change (mbb)");
for (const {opener,open,defender,standard} of rows) {
  const {models} = reports.get(opener).raises;
  for (const {kind,groups} of options.includes("--models") ? models : models.slice(0,1)) {
    const group = groups[defender];
    const amounts = options.includes("--all") ? group.picks.map(i=>group.fixed[i].three) : [standard[0]];
    for (const t of amounts) {
      const {four,samples,maxLoss} = fourBetAt(group,t);
      const base = t === standard[0] ? standard[1]+" "+samples.map(v=>mbb(v.delta)).join("/") : "—";
      console.log(opener,open,"vs",defender,kind,"|",t,">",four,"|",
        samples.map(v=>v.best).join("/"),"|",mbb(maxLoss),"|",base);
    }
  }
}
