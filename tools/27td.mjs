import {writeFile} from "node:fs/promises";
import {Study, RangeView, examples} from "../viewer/td-study.js";
import {seats} from "../viewer/td-solver.js";
import {actionName,actionText,stage} from "../viewer/td-text.js";

const [path=examples[1].path,hand=examples[1].hand,level,cap,output]=process.argv.slice(2);
try {
  const start=performance.now();
  const study=new Study({level,cap:cap===undefined ? undefined : Number(cap)});
  const position=study.locate(path==="-" ? "" : path);
  const view=new RangeView(study,position,{mode:"made"});
  const report=view.report(hand);
  const {detail,actions,rows,...summary}=report;
  const result={settings:study.settings,...summary,
    history:report.history.map(actionText),
    street:report.end ?? stage(report.r,report.draw),seat:seats[report.actor],
    hand:detail?.cards.toReversed().join(" "),
    actions:actions.map((a,i)=>({
      action:actionName(a,true),frequency:a.frequency,handFrequency:detail.mix[i],groupEV:detail.ev[i]
    })),
    holds:detail?.holds?.map(({k,used,d,ev,low})=>({
      draw:d,keep:detail.cards.filter((_,i)=>k>>i&1).reverse().join(" "),
      used,handEV:ev,seven:low[0],eightOrBetter:low[1],nineOrBetter:low[2]
    })).sort((a,b)=>b.handEV-a.handEV),
    seconds:+((performance.now()-start)/1000).toFixed(3),
    peakMiB:+(process.resourceUsage().maxRSS/1024).toFixed(1)};
  if (output) await writeFile(output,JSON.stringify({...result,rows})+"\n",{flag:"wx"});
  if (result.holds) result.holds=result.holds.filter(a=>a.used);
  console.log(JSON.stringify(result,null,2));
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}
