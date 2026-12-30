// NL50 cash, BTN vs BB. Isolated holdout: never change the normal board library.
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {cards,combos} from "../viewer/river-cards.js";
import {features,groupLabel} from "../viewer/board-study.js";
import {startBoard} from "./board-pack.mjs";
import book from "../viewer/boards-btn-bb.json" with {type:"json"};

const [command,root,library,out,end="960"]=process.argv.slice(2);
const board=["Ts","9h","5d"],indices=board.map(c=>cards.indexOf(c)),id="t-nine";
const sizes={three:book.menu.bets,four:[...book.menu.bets,50].sort((a,b)=>a-b)};
const schedule=[120,240,480,720,960];
const line=(name)=>({...book,menu:{...book.menu,flop:{lead:[],cbet:sizes[name],jam:false}},
  boards:[{id,type:"T95r",cards:board}]});
const sum=(items,f)=>items.reduce((a,b)=>a+f(b),0);
const near=(a,b)=>assert(Math.abs(a-b)<1e-8, a+" != "+b);
const rounded=(v,p=8)=>+v.toFixed(p);
const labels=["X","B33","B50","B75","B125"];

if(command==="prepare" && root){
  await mkdir(root,{recursive:true});
  for(const name of Object.keys(sizes)){
    const file=join(root,name+".json");
    try{await writeFile(file,JSON.stringify(line(name),null,2)+"\n",{flag:"wx"});}
    catch(e){if(e.code!=="EEXIST") throw e;}
    assert.deepEqual(JSON.parse(await readFile(file)),line(name));
  }
}else if(command==="report" && root && library && out && schedule.includes(+end)){
  const {entry,start,catalog}=await startBoard(library,book);
  const rows={},review={};
  assert(start.pot===5.5 && start.stack===97.5 && catalog.rake===.05 && catalog.cap===4);
  // Compare the same combos at the first BTN decision. Always keep the
  // raw probability mass, even for low-weight hands near the cutoff.
  let kept;
  const variants=[
    ["three","turn"],["four","turn"],["three","river"],["four","river"],
    ["four","turn","turn-bets"],["four","turn","turn-raises"]
  ];
  for(const [name,street,probe] of variants){
    const key=probe||name+"-"+street;
    const expected=line(name), bets=sizes[name];
    assert.deepEqual(JSON.parse(await readFile(join(root,name+".json"))),expected);
    const ordinary={bets:[book.menu.bets[1]],raisePot:[],jam:false};
    const turn=probe?{bets:book.menu.bets,raisePot:probe==="turn-bets"?[]:book.menu.raisePot,jam:false}:ordinary;
    const trace=[];
    let defence;
    for(const n of schedule.filter(n=>n<=+end)){
      const filename=join(root,name,id,"sizes",probe||"",street+"-"+n+".json.gz");
      const {version,seconds,horizon,street:s}=JSON.parse(gunzipSync(await readFile(filename)));
      const r=s.result;
      assert(version===2 && seconds>0 && s.source===entry.digest && s.pot===start.pot && s.stack===start.stack);
      assert.deepEqual(s.board,board);
      assert.deepEqual(horizon,{turn,river:street==="river"?ordinary:null});
      assert.deepEqual(s.limits,{menu:{...expected.menu,bets:[],jam:false},rake:.05,cap:4,cutoff:book.cutoff,
        iterations:n,interval:n,targetPercent:0});
      assert.equal(n,r.iterations);
      assert.deepEqual(r.combos,kept??=r.combos);
      const [check]=r.nodes[0].actions;
      assert(check.move==="Check" && check.frequency===1);
      const btn=r.nodes[check.next], actions=btn.actions;
      assert.equal(btn.actor,1);
      assert.deepEqual(actions.map(a=>a.to),[0,...bets.map(p=>Math.round(s.pot*p)/100)]);
      const fields=["X",...bets.map(v=>"B"+v)], keyed=data=>Object.fromEntries(fields.map((k,i)=>[k,data[i]]));
      const freq=keyed(actions.map(a=>a.frequency));
      const handRows=kept[1].map((c,i)=>{
        const combo=combos[c], f=features(indices,combo);
        const mix=keyed(actions.map(a=>a.mix[i])),ev=keyed(actions.map(a=>a.ev[i]));
        near(sum(fields,k=>mix[k]),1);
        return {hand:combo.hand,combo:combo.name,made:f.made,draw:groupLabel("draw",f.draw),
          weight:btn.mass[i],mix,ev};
      });
      near(sum(handRows,r=>r.weight),1);
      for(const f of fields) near(sum(handRows,r=>r.weight*r.mix[f]),freq[f]);
      near(sum(handRows,r=>r.weight*sum(fields,k=>r.mix[k]*r.ev[k])),r.ev[1]);
      const bb=r.nodes[actions.at(-1).next],reply=bb.actions;
      assert.equal(bb.actor,0);
      assert.deepEqual(reply.map(a=>a.move),["Fold","Call","Raise","Raise"]);
      const byHand=new Map();
      for(const [i,c] of kept[0].entries()){
        const h=combos[c].hand;
        if(!byHand.has(h)) byHand.set(h,{mass:0,mix:[0,0,0,0]});
        const group=byHand.get(h),mass=bb.mass[i]/freq.B125;
        group.mass+=mass;
        reply.forEach((a,j)=>{group.mix[j]+=mass*a.mix[i];});
      }
      near(sum([...byHand.values()],g=>g.mass),1);
      reply.forEach((a,j)=>near(sum([...byHand.values()],g=>g.mix[j]),a.frequency));
      defence=Object.fromEntries([...byHand].filter(([,g])=>g.mass>0).map(([h,g])=>
        [h,{mass:g.mass,fold:g.mix[0]/g.mass,call:g.mix[1]/g.mass,raise:(g.mix[2]+g.mix[3])/g.mass}]));
      const step={n,seconds,frequency:freq,cb:1-freq.X,share:freq.B125/(1-freq.X),
        ev:r.ev[1],gapPct:(r.gain[0]+r.gain[1])*100/s.pot,bbVs125:reply.map(a=>[a.move,a.to,a.frequency])};
      if(rows[key]) step.moved=movement(rows[key],handRows).total;
      trace.push(step);
      rows[key]=handRows;
    }
    const group=axis=>{
      const entries=new Map();
      for(const r of rows[key]){
        if(!entries.has(r[axis])) entries.set(r[axis],[]);
        entries.get(r[axis]).push(r);
      }
      return Object.fromEntries([...entries].map(([label,list])=>{
        const mass=sum(list,r=>r.weight);
        const chosen=sum(list,r=>r.weight*r.mix.B125);
        return [label,{weight:mass,rate:chosen/mass,share:chosen/trace.at(-1).frequency.B125,
          evGap:sum(list,r=>r.weight*(r.ev.B125-r.ev.X))/mass}];
      }));
    };
    const hands=group("hand");
    review[key]={trace,bbVs125: defence,made:group("made"),draw:group("draw"),
      examples:Object.fromEntries(["AA","KK","TT","99","55","ATs","T6s","QJs","KQs","76s","86s","A5s"]
        .filter(h=>h in hands).map(h=>[h,hands[h]]))};
    const result=trace.at(-1);
    console.log(key, result.n, "CB, B125, B125/CB, gap (%):",
      ...[result.cb*100,result.frequency.B125*100,result.share*100,result.gapPct].map(x=>x.toFixed(4)));
  }
  const changes={};
  for(const [left,right] of [
    ["three-turn","four-turn"],["three-river","four-river"],["three-turn","three-river"],
    ["four-turn","four-river"],["four-turn","turn-bets"],["turn-bets","turn-raises"]
  ]) changes[left+" to "+right]=movement(rows[left],rows[right]);
  const csv=[["scenario","combo","hand","made","draw","weight",...labels.map(k=>k+"_pct"),
    ...labels.map(k=>k+"_EV_bb")].join(",")];
  for(const [key,list] of Object.entries(rows)) for(const r of list){
    csv.push([key,r.combo,r.hand,r.made,r.draw,rounded(r.weight,10),
      ...labels.map(k=>k in r.mix?rounded(100*r.mix[k],6):""),
      ...labels.map(k=>k in r.ev?rounded(r.ev[k],6):"")].join(","));
  }
  assert(!csv.some(r=>/NaN|Infinity|undefined/.test(r)));
  const dir=+end===960?out:join(root,"partial");
  await mkdir(dir,{recursive:true});
  const base=join(dir,"t95-nl50-100");
  await writeFile(base+".csv","\ufeff"+csv.join("\n")+"\n");
  await writeFile(base+".json",JSON.stringify({source:entry.digest,board,pot:start.pot,stack:start.stack,review,changes},
    (_,v)=>typeof v==="number"?rounded(v):v)+"\n");
}else{
  throw Error("node tools/t95-check.mjs prepare <folder> | report <folder> <library> <output> [steps]");
}

function movement(left,right){
  let toCheck=0,toBet=0,resized=0;
  left.forEach((a,i)=>{
    const b=right[i];
    assert.equal(a.combo,b.combo);
    near(a.weight,b.weight);
    const diff=labels.slice(1).map(k=>(b.mix[k]||0)-(a.mix[k]||0));
    resized+=a.weight*Math.min(sum(diff,d=>Math.max(0,d)),sum(diff,d=>Math.max(0,-d)));
    toCheck+=a.weight*Math.max(0,b.mix.X-a.mix.X);
    toBet+=a.weight*Math.max(0,a.mix.X-b.mix.X);
  });
  return {toCheck,toBet,resized,total:toCheck+toBet+resized};
}
