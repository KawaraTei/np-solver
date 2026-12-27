// Hold the preflop ranges and all later options fixed. Each candidate
// is a new game: BB gets to adjust to BTN's restricted betting menu.
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import spec from "../viewer/boards-btn-bb.json" with { type:"json" };
import { startBoard, project } from "./board-pack.mjs";
import { boardCatalog, digest, filename } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { costHands, costGroups } from "../viewer/board-cost-hands.js";

const [mode,folder,...args]=process.argv.slice(2);
if (!folder) throw Error("Specify a comparison folder.");
const {bets,raisePot}=spec.menu;
const [small,...others]=bets;
assert.equal(bets.length,3);
function plan(pct) {
  const flop={lead:[],cbet:[pct],jam:false};
  return {...spec,menu:{...spec.menu,flop}};
}
async function makePlans() {
  await mkdir(folder,{recursive:true});
  for (const pct of others) {
    const path=join(folder,"only-"+pct+".json");
    await writeFile(path,JSON.stringify(plan(pct),null,2)+"\n");
    console.log(path,"CB",pct,"later",bets[1]);
  }
}

if (mode==="plan") await makePlans();
else if (mode==="report") await report(args);
else throw Error("node tools/cbet-cost.mjs plan <folder> | report <folder> <library> <output> [--turn-only | --river=ID,...] [--attach] [ids...]");

async function report(args) {
  const [library,out,...ids]=args.filter(a=>!a.startsWith("--"));
  assert(library && out,"Specify the library and output file.");
  for (const arg of args.filter(a=>a.startsWith("--")))
    assert(/^--(attach|turn-only|(fixed|multi|river)=.+)$/.test(arg),"Unknown option "+arg);
  const directory=key=>args.find(a=>a.startsWith("--"+key+"="))?.slice(key.length+3)??folder;
  const paths=new Map([[0,directory("multi")],[small,directory("fixed")]]);
  for (const pct of others) {
    const name=join(folder,"only-"+pct);
    assert.deepEqual(JSON.parse(await readFile(name+".json")),plan(pct));
    paths.set(pct,name);
  }
  const subjects=spec.boards.filter(b=>!ids.length || ids.includes(b.id));
  assert(!ids.length || subjects.length===ids.length,"Unknown or duplicate board.");
  const subset=args.find(a=>a.startsWith("--river="))?.slice(8).split(",");
  assert(!(subset && args.includes("--turn-only")));
  const riverIds=new Set(subset??(args.includes("--turn-only")?[]:subjects.map(b=>b.id)));
  assert([...riverIds].every(id=>subjects.some(b=>b.id===id)),"Unknown river board.");
  const arms=riverIds.size?["turn","river"]:["turn"];
  const {catalog,entry,start}=await startBoard(library,spec);
  const later={bets:[bets[1]],raisePot:[],jam:false};
  const sum=xs=>xs.reduce((a,b)=>a+b,0);
  const near=(a,b)=>assert(Math.abs(a-b)<1e-8,a+" vs "+b);
  let steps;
  const boards=[];
  const details=new Map();
  for (const {id,cards} of subjects) {
    const board=cards.slice(0,3);
    const rows={id,board};
    const hands={id,board,source:entry.digest};
    details.set(id,hands);
    let cutoff,combos,mass;
    for (const arm of arms) {
      if (arm==="river" && !riverIds.has(id)) continue;
      const history=[];
      const handRows=[];
      for (const [pct,path] of paths) {
        const sizes=pct?[pct]:bets;
        const menu={bets:[],raisePot,jam:false,flop:{lead:[],cbet:sizes,jam:false}};
        const dir=join(path,id,pct===small?"":"sizes");
        const samples=(await readdir(dir)).filter(f=>f.startsWith(arm+"-")&&f.endsWith(".json.gz"))
          .map(f=>Number(f.slice(arm.length+1,-8))).sort((x,y)=>x-y);
        assert(samples.length>=2 && samples.every((s,i)=>Number.isInteger(s) && s>(samples[i-1]??0)));
        steps??=samples;
        assert.deepEqual(samples,steps,"Finish matching steps for "+dir+" "+arm);
        for (const [i,n] of samples.entries()) {
          const file=join(dir,arm+"-"+n+".json.gz");
          const {version,street:s,horizon,seconds}=JSON.parse(gunzipSync(await readFile(file)));
          const r=s.result;
          assert(version===2 && seconds>0 && s.source===entry.digest && s.parent===null && r.iterations===n,file);
          assert.deepEqual(s.board,board);
          assert.deepEqual(horizon,{turn:later,river:arm==="turn"?null:later});
          cutoff??=s.limits.cutoff;
          assert.deepEqual(s.limits,{menu,cutoff,rake:catalog.rake,cap:catalog.cap,iterations:n,interval:n,targetPercent:0});
          combos??=r.combos;
          assert.deepEqual(r.combos,combos);
          // Validate the exact surviving ranges, action amounts and reach.
          const game=project(s,start,{...spec,menu},{floatEv:true});
          const root=game.nodes[0];
          assert(root.actor===0 && root.actions.length===1 && root.actions[0].move==="Check");
          const btn=r.nodes[root.actions[0].next];
          assert(btn.actor===1 && btn.actions.length===sizes.length+1 && btn.actions[0].move==="Check");
          mass??=btn.mass;
          assert.deepEqual(btn.mass,mass);
          // Reconstruct BTN's EV including the hands that check, not just bets.
          const ev=btn.mass.map((_,j)=>sum(btn.actions.map(a=>a.ev[j]*a.mix[j])));
          near(sum(ev.map((v,j)=>btn.mass[j]*v)),r.ev[1]);
          if (i===samples.length-2) {
            for (const [j,v] of ev.entries()) {
              handRows[j]??=[combos[1][j],mass[j],[],[],[],[]];
              handRows[j][3].push(v);
            }
          } else if (i===samples.length-1) {
            for (const [j,v] of ev.entries()) {
              const split=btn.actions.slice(1).map(a=>a.mix[j]);
              handRows[j][2].push(v);
              handRows[j][4].push(sum(split));
              if (!pct) handRows[j][5]=split;
            }
          }
          const bb=btn.actions.slice(1).map(a=>{
            const node=game.nodes[a.next];
            assert.deepEqual(node.actions.map(v=>v.move),["Fold","Call","Raise","Raise"]);
            assert.deepEqual(node.actions.slice(2).map(v=>v.pct),raisePot);
            return node.actions.map(v=>v.frequency);
          });
          const rake=start.pot-sum(r.ev);
          assert(rake>=-1e-7 && rake<=catalog.cap+1e-7 && r.gain.every(g=>g>=-1e-7));
          const values={ev:r.ev,gain:r.gain,rake,cb:btn.actions.slice(1).map(a=>a.frequency),bb,seconds};
          if (!pct) history.push({n,multi:values,fixed:[]});
          else {
            const {multi,fixed}=history[i];
            const loss=multi.ev[1]-values.ev[1];
            const bbChange=values.ev[0]-multi.ev[0], rakeChange=rake-multi.rake;
            near(loss,bbChange+rakeChange);
            fixed.push({pct,...values,loss,bbChange,rakeChange});
          }
        }
      }
      const last=history.at(-1), prior=history.at(-2);
      const losses=last.fixed.map(r=>r.loss);
      const best=losses.indexOf(Math.min(...losses));
      const most=last.multi.cb.indexOf(Math.max(...last.multi.cb));
      for (const [i,v] of last.fixed.entries()) {
        v.drift=Math.abs(v.loss-prior.fixed[i].loss);
        v.gainSum=sum(last.multi.gain)+sum(v.gain);
        v.close=Math.abs(v.loss)<=Math.max(v.drift,v.gainSum);
      }
      hands[arm]=handRows.filter(row=>row[1]>0);
      const breakdown=last.fixed.map((v,i)=>{
        const list=costHands(board,hands[arm],i);
        near(sum(list.map(h=>h.weight)),1);
        near(sum(list.map(h=>h.part)),v.loss);
        near(sum(list.map(h=>h.before*h.weight)),prior.fixed[i].loss);
        near(sum(list.map(h=>h.weight*h.cb[i+1])),v.cb[0]);
        for (const [j,p] of last.multi.cb.entries()) near(sum(list.map(h=>h.weight*h.split[j])),p);
        function group(key) {
          const groups=costGroups(list,key);
          near(sum(groups.map(g=>g.part)),v.loss);
          return groups.map(({name,weight,loss,part,before,cb})=>({name,weight,loss,part,before,cb:[cb[0],cb[i+1]]}));
        }
        const sample=h=>({hand:h.combo.name,weight:h.weight,loss:h.loss,part:h.part,before:h.before,
          ev:[h.ev[0],h.ev[i+1]],cb:[h.cb[0],h.cb[i+1]],split:h.split});
        list.sort((a,b)=>b.part-a.part);
        return {pct:v.pct,made:group("made"),draw:group("draw"),
          positive:list.filter(h=>h.part>0).slice(0,3).map(sample),
          negative:list.filter(h=>h.part<0).slice(-3).reverse().map(sample)};
      });
      rows[arm]={best:bets[best],most:bets[most],history,breakdown};
      console.log(id,arm,last.n,"EV",last.multi.ev[1].toFixed(6),"loss bb",losses.map(x=>x.toFixed(6)).join("/"),
        "best",bets[best],"most",bets[most]);
    }
    boards.push(rows);
  }
  const summary={};
  for (const arm of arms) {
    const paired=boards.filter(b=>b[arm]);
    const mean=f=>sum(paired.map(f))/paired.length;
    const losses=b=>b[arm].history.at(-1).fixed.map(r=>r.loss);
    const loss=bets.map((_,i)=>mean(b=>losses(b)[i]));
    const byBoard=mean(b=>Math.min(...losses(b)));
    const fewest=Math.min(...loss);
    summary[arm]={count:paired.length,loss,best:bets[loss.indexOf(fewest)],byBoard,extra:fewest-byBoard,
      mostUsed:mean(b=>losses(b)[bets.indexOf(b[arm].most)]),
      matches:paired.filter(b=>b[arm].best===b[arm].most).length};
    console.log(arm,"equal weights",summary[arm]);
  }
  const result=roundJson({source:entry.digest,config:digest(JSON.stringify(spec)),bets,raisePot,
    pot:start.pot,stack:start.stack,rake:catalog.rake,cap:catalog.cap,later,steps,
    seats:["BB","BTN"],replies:["Fold","Call",...raisePot.map(r=>"R"+r)],summary,boards});
  await writeFile(out,result);
  if (args.includes("--attach")) {
    const {book,names}=await boardCatalog(library,catalog,true);
    for (const {id} of boards) assert(book.boards.some(b=>b.id===id),"Build the ordinary book for "+id);
    const dir=join(library,"boards");
    // Keep the initial comparison small. Per-combo EVs load on demand.
    const payload=JSON.parse(result);
    for (const b of payload.boards) for (const arm of arms) if (b[arm]) delete b[arm].breakdown;
    const bytes=gzipSync(JSON.stringify(payload));
    if (book.costFile) names.delete(book.costFile);
    for (const name of Object.values(book.costHands??{})) names.delete(name);
    book.costFile=filename(bytes);
    names.add(book.costFile);
    await writeFile(join(dir,book.costFile),bytes);
    book.costHands={};
    for (const [id,rows] of details) {
      const packed=gzipSync(JSON.stringify({...rows,steps}));
      const name=filename(packed);
      await writeFile(join(dir,name),packed);
      book.costHands[id]=name;
      names.add(name);
    }
    const temp=join(dir,"cost-"+process.pid+".tmp");
    await writeFile(temp,JSON.stringify({...book,files:[...names]}));
    await rename(temp,join(dir,"index.json"));
    console.log("comparison",bytes.length,"bytes");
  }
}
