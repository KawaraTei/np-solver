// Each CLI invocation verifies or resumes its own checkpoints. Use separate
// destination folders for a different schedule or a higher-resolution repeat.
import {spawn} from "node:child_process";
import {appendFileSync,readFileSync,existsSync,mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {setPriority,constants,freemem} from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {startBoard} from "./board-pack.mjs";

const [exe,library,planPath,output,mode,steps,first,last,workers,paired,lock]=process.argv.slice(2);
const positive=s=>/^[1-9]\d*$/.test(s);
if(!["turn","river"].includes(mode) || ![first,last,workers].every(positive)
  || (paired && mode!=="river") || (lock && (!paired || !["BTN","BB"].includes(lock)))
  || +first>+last || +workers>(mode==="turn"?8:4))
  throw Error("node tools/feedback-run.mjs <exe> <library> <plan.json> <output> turn|river <steps|matched> <from> <through> <workers> [paired folder [BTN|BB]]");
const plan=JSON.parse(readFileSync(planPath));
if(+last>plan.boards.length || (await startBoard(library,plan)).entry.digest!==(plan.probeRanges?.parent??plan.source))
  throw Error("Check range source and requested board count.");
mkdirSync(output,{recursive:true});
const {source,parent,types,boards,...spec}=plan;
const schedule=boards.map(b=>steps==="matched"?b[mode]?.join(","):steps);
if(schedule.slice(+first-1,+last).some(s=>!s || !s.split(",").every(positive)))
  throw Error("No valid measurement steps for this batch.");
const book=join(output,mode+"-"+first+"-"+last+".json");
writeFileSync(book,JSON.stringify({...spec,boards:boards.slice(+first-1,+last).map(({id,type,cards})=>({id,type,cards}))}));
let index=+first-1,stop=false;
process.on("SIGINT",()=>{stop=true;});
const stamp=()=>new Date().toISOString();
const stopping=()=>stop||existsSync(join(output,mode+".stop"));
function log(msg) {
  appendFileSync(join(output,mode+".log"),stamp()+" "+msg+"\n");
}
async function worker(id) {
  if(id>0) await delay(id*3500);
  while(index<+last && !stopping()) {
    // Keep space for the OS and active work. Let started games finish.
    if(freemem()<2**30*(mode==="river"?14:6)) {await delay(10000); continue;}
    const n=index++,b=plan.boards[n];
    const args=["horizon",book,library,output,mode,b.id,schedule[n],"--sizes"];
    if(lock) args.push("--lock",lock,paired);
    else if(paired) args.push("--prices","--audit",paired);
    else args.push("--prices");
    const game=spawn(exe,args,{windowsHide:true,stdio:["ignore","pipe","pipe"]});
    if(game.pid) {
      try {setPriority(game.pid,constants.priority.PRIORITY_BELOW_NORMAL);}
      catch(e) {log(e.message);}
    }
    log("#"+(n+1)+" "+b.id+" "+schedule[n]+" pid="+game.pid);
    for(const pipe of [game.stdout,game.stderr])
      pipe.on("data",s=>log(s.toString().trimEnd()));
    const code=await new Promise((resolve,reject)=>game.once("error",reject).once("exit",resolve));
    if(code!==0) {
      stop=true;
      process.exitCode=code||1;
      console.error(b.id,"exit",code,"see",join(output,mode+".log"));
      return;
    }
    log("done "+(n+1)+" "+b.id);
    if(n===+first-1 || (n+1)%25===0 || n+1===+last) console.log(stamp(),mode,n+1,b.id);
  }
}
await Promise.all(Array.from({length:+workers},(_,i)=>worker(i)));
