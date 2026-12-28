import {combos} from "./river-cards.js";
import {studyRiverInput} from "./runout-data.js";

const byName=new Map(combos.map(c=>[c.name,c]));

// The solver groups both players' combos by strength, not deck order.
// Its reach already includes compatible opponent hands and previous actions.
function actionTable({hands,nodes,input},board) {
  const order=hands.map(name=>byName.get(name));
  const decisions=nodes.map(({actor,paid,facing,probability,actions,reach})=>{
    const rows=[];
    for (const [i,p] of reach.entries()) {
      if (p>0) rows.push({combo:order[i],weight:p/probability,
        mix:actions.map(a=>a.mix[i]),ev:actions.map(a=>a.ev[i])});
    }
    rows.sort((a,b)=>a.combo.id-b.combo.id);
    return {actor,paid,facing,reach:probability,rows,
      actions:actions.map(({move,pct,to,next,frequency})=>({move,pct,to,next,frequency}))};
  });
  return {nodes:decisions,board,pot:input.pot,stack:input.stack};
}

export async function riverStrategy({book,index,turn,board,path,row},signal) {
  signal.throwIfAborted();
  const input=studyRiverInput(book,index,turn,board[4],path);
  // Match the published solve exactly, including the point's range cutoff.
  const iterations=(path?row.other:row).steps;
  const worker=new Worker(new URL("./river-worker.js",import.meta.url),{type:"module"});
  let abort;
  try {
    const result=await new Promise((resolve,reject)=>{
      abort=()=>reject(signal.reason);
      signal.addEventListener("abort",abort,{once:true});
      worker.onerror=worker.onmessageerror=()=>reject(new Error("リバーの計算に失敗しました。"));
      worker.onmessage=({data})=>{
        if (data.error) reject(new Error(data.error));
        else if (data.result) resolve(data.result);
      };
      worker.postMessage({...input,iterations,target:0});
    });
    signal.throwIfAborted();
    return actionTable(result,board);
  } finally {
    signal.removeEventListener("abort",abort);
    worker.terminate();
  }
}
