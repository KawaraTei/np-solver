import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { boardBytes, boardCatalog } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { actions, selection, split, improvement, advantage, across, experiments, replyProfile, trend } from "../viewer/board-horizon.js";

const args=process.argv.slice(2);
const mode=experiments[Number(args.includes("--sizes"))];
const [library,output]=args.filter(a=>a!=="--sizes");
if (!library) throw Error("node tools/horizon-study.mjs <library> [report.json] [--sizes]");
const catalog=JSON.parse(await readFile(join(library,"data","index.json")));
const {book}=await boardCatalog(library,catalog,true);
const read=async name=>JSON.parse(gunzipSync(await boardBytes(library,name)));
const sum=(items,fn)=>items.reduce((s,r)=>s+fn(r),0);
const near=(a,b,e=.00015)=>assert(Math.abs(a-b)<e,a+" vs "+b);
const show=(n,d=2)=>n==null?"—":(100*n).toFixed(d);
const reports=[];
const subjects=book.boards.filter(b=>b[mode.file]);
assert(subjects.length,"Pack the paired runs before comparing.");
const profiles=await read(book[mode.profiles]), holdings=await read(book[mode.hands]);
assert.deepEqual(profiles.map(p=>p.id),subjects.map(b=>b.id));

// Measure opposite changes in the two raise frequencies on the *same*
// holding. These marginal changes do not identify a transition matrix.
function raiseShifts([small,big]) {
  const all=new Map(big.map(p=>[p.combo.id,p]));
  const changes=small.map(p=>{
    const other=all.get(p.combo.id);
    near(p.weight,other.weight,1e-10);
    const offset=(x,y)=>p.weight*Math.max(0,Math.min(x,-y));
    return {combo:p.combo.name,made:p.rows[0].made,draw:p.rows[0].draw,
      small:p.rows.map(r=>r.frequency),big:other.rows.map(r=>r.frequency),weight:p.weight,
      towardSmall:offset(p.change,other.change),towardBig:offset(other.change,p.change)};
  });
  const result={};
  for (const key of ["towardSmall","towardBig"]) {
    const total=sum(changes,c=>c[key]);
    const by=axis=>{
      const groups=new Map();
      for (const c of changes) groups.set(c[axis],(groups.get(c[axis])??0)+c[key]);
      return [...groups].filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]);
    };
    result[key]={total,made:by("made"),draw:by("draw"),examples:changes.filter(c=>c[key]>0)
      .sort((a,b)=>b[key]-a[key]).slice(0,4)};
  }
  return result;
}

// Compute the pooled frequencies a second way, directly from the
// decision nodes of both solves. A sum across conditional replies alone
// is invalid because each CB reaches a different distribution of hands.
function responses(profile,slots,checkpoints) {
  const moves=profile.moves;
  const offsets=moves.flatMap((m,i)=>m.slot===0 && i!==0?[i]:[]);
  const raises=offsets.filter(i=>moves[i].move==="Raise");
  assert.equal(raises.length,2);
  const result=[0,...offsets].map(offset=>{
    const {all,parts}=replyProfile(profile,offset);
    const use=offset?[offset]:raises;
    const final=checkpoints.at(-1).moves;
    for (const [i,arm] of [all.rate,all.before].entries()) {
      if (!arm) continue;
      const at=checkpoints.at(-1-i).moves;
      for (const j of [0,1]) {
        const bets=sum(slots,k=>at[k].rate[j]);
        const joint=sum(slots,k=>at[k].rate[j]*sum(use,d=>at[k+d].rate[j]));
        near(arm[j],joint/bets,2e-6);
        if (!i) near(all.joint[j],joint,1e-6);
      }
    }
    for (const {slot,play,reach} of parts) {
      near(play,sum(use,d=>final[slot+d].play),3e-7);
      near(reach,sum(use,d=>final[slot+d].reach),3e-7);
    }
    near(sum(Object.values(all.contribution),x=>x),all.delta);
    for (const axis of ["made","draw"]) {
      const groups=Object.keys(moves[1][axis]).map(n=>replyProfile(profile,offset,axis,n).all);
      for (const j of [0,1]) {
        near(sum(groups,g=>g.mass[j]),all.mass[j],2e-6);
        near(sum(groups,g=>g.joint[j]),all.joint[j]);
      }
    }
    return {name:offset?moves[offset].name:"BB Raise",offset,all,parts};
  });
  for (const field of ["joint","rate","before"]) {
    if (!result[0].all[field]) continue;
    for (const j of [0,1]) {
      near(sum(raises,d=>result[d].all[field][j]),result[0].all[field][j],1e-6);
      if (field!=="joint") near(sum(offsets,d=>result[d].all[field][j]),1,1e-6);
    }
  }
  return result;
}
for (const subject of subjects) {
  const data=await read(subject[mode.file]), counts=await read(subject.equityFile);
  const {menu,later,board,stages}=data;
  assert.equal(data.source,book.source);
  assert.deepEqual(board,subject.cards.slice(0,3));
  const decisions=actions(stages[0].turn);
  const profile=profiles.find(p=>p.id===subject.id);
  assert.equal(profile.steps,stages.at(-1).steps);
  assert.equal(profile.previous,stages.at(-2)?.steps);
  const slots=decisions.flatMap(({slot},i)=>slot===i?[i]:[]);
  assert.equal(slots.length,menu.flop.cbet.length);
  const raises=new Map(slots.map(slot=>[slot,[]]));
  const checkpoints=[];
  for (const [k,stage] of stages.entries()) {
    const both=[stage.turn,stage.river];
    const last=k===stages.length-1;
    const previous=stages[k-1];
    for (const street of both) {
      assert.deepEqual(actions(street),decisions);
      assert.deepEqual(street.board,board);
      assert.equal(street.iterations,stage.steps);
      assert.deepEqual(street.ranges,stage.turn.ranges);
    }
    const measures=both.map(s=>({ev:s.ev,gain:s.gain,improvement:improvement(s),
      rake:s.pot-sum(s.ev,x=>x),seconds:s.seconds}));
    console.log(subject.id,stage.steps,"gain %",...measures.map(s=>show(s.improvement,4)));
    const moves=decisions.map((action,index)=>{
      const {name,to,i}=action;
      const result=selection(stage,action,last?counts:null,previous);
      const {rate,play,reach,movement,overlap,views,pairs,drift}=result;
      const change=rate[1]-rate[0];
      near(change,play+reach);
      if (action.id===decisions[0].id) near(reach,0,1e-10);
      for (const [arm,v] of views.entries()) {
        near(sum(v.rows,r=>r.weight),1,1e-9);
        near(v.total,rate[arm]);
        if (!v.rivals) continue;
        const response=both[arm].nodes[v.action.next].actions[0].frequency;
        near(sum(v.rows,r=>r.fold*r.chosen),v.total*response);
      }
      const facing=slots.length>1?{cb:decisions[action.slot].to,slot:action.slot}:{};
      const base={name,...facing,to,rate,change,play,reach,movement,overlap,drift};
      if (!last) return base;
      const summary=profile.moves[index];
      assert.equal(summary.name,name);
      assert.equal(summary.slot,action.slot);
      if (views[0].action.move==="Raise") raises.get(action.slot).push(pairs);
      near(summary.all.movement,movement,1e-7);
      near(summary.all.overlap,overlap,1e-7);
      const table=holdings[subject.id][index];
      assert.equal(Object.keys(table).length,pairs.length);
      for (const p of pairs) {
        const expected=[...p.rows.map(r=>r.frequency),...p.before??[]];
        const saved=table[p.combo.name];
        assert.equal(saved.length,expected.length);
        saved.forEach((v,i)=>near(v/65535,expected[i],1e-9));
      }
      for (let i=0;i<2;i++) {
        near(summary.all.rate[i],rate[i],1e-7);
        if (previous) near(summary.all.drift[i],drift[i].movement,1e-7);
      }
      const group=axis=>{
        const rows=split(pairs,axis);
        for (let a=0;a<2;++a) near(sum(rows,g=>g.weight[a]*g.rate[a]),rate[a]);
        return rows.map(g=>{
          const m=summary[axis][g.name];
          for (let i=0;i<2;++i) {
            near(m.weight[i],g.weight[i],1e-7);
            near(m.rate[i],g.rate[i],1e-7);
          }
          return [g.name,...g.weight,...g.rate,g.movement,...m.before??[null,null],m.overlap,m.movement,...m.drift??[null,null]];
        });
      };
      function example(p) {
        const r=p.rows[0];
        const value=field=>p.rows.map(r=>r[field]);
        return {combo:p.combo.name,made:r.made,draw:r.draw,tags:r.tags,
          rate:value("frequency"),before:p.before,weight:value("weight"),
          ev:p.rows.map(r=>r.ev[i]),edge:p.rows.map(r=>advantage(r,i)),
          ...(views[0].rivals?{equity:value("equity"),fold:value("fold"),block:value("delta")}:{})};
      }
      const increases=pairs.filter(p=>p.play>0).slice(0,4).map(example);
      const decreases=pairs.filter(p=>p.play<0).slice(0,4).map(example);
      const low=views[0].rivals?views.map(v=>v.lowShare):undefined;
      const refs=pairs.filter(p=>["AsJs","AhJh","4s3s","4h3h"].includes(p.combo.name)).map(example);
      console.log(name,rate.map(x=>show(x)).join(" / "),"Δ",show(change),"move",show(movement),
        "drift",drift?.map(d=>show(d.movement)).join(" / "),"overlap",show(overlap),
        "↑", increases[0]?.combo,"↓",decreases[0]?.combo);
      return {...base,made:group("made"),draw:group("draw"),low,increases,decreases,refs};
    });
    for (const [i,s] of both.entries()) {
      const check=s.nodes[decisions[0].id].actions[0];
      assert.equal(check.move,"Check");
      near(check.frequency+sum(slots,j=>moves[j].rate[i]),1,1e-6);
    }
    for (const slot of slots) {
      const replies=moves.filter((m,i)=>decisions[i].slot===slot && i!==slot);
      for (const i of [0,1]) near(sum(replies,m=>m.rate[i]),1,1e-6);
      for (const field of ["play","reach"]) near(sum(replies,m=>m[field]),0,1e-9);
    }
    checkpoints.push({steps:stage.steps,measures,moves});
  }
  const perBet=slots.map(slot=>{
    assert.equal(raises.get(slot).length,2);
    return {cb:decisions[slot].to,...raiseShifts(raises.get(slot))};
  });
  const {cb,...one}=perBet[0];
  reports.push({id:subject.id,board,menu,later,checkpoints,offsets:slots.length===1?one:perBet,
    replies:slots.length>1?responses(profile,slots,checkpoints):undefined});
}
const directions=profiles[0].moves.map((m,i)=>{
  const groups=axis=>[...new Set(profiles.flatMap(p=>Object.keys(p.moves[i][axis])))].map(name=>{
    const {rows,tally}=across(profiles,i,axis,name);
    return {name,...tally,upOn:rows.filter(r=>r.status==="up").map(r=>r.id),
      downOn:rows.filter(r=>r.status==="down").map(r=>r.id)};
  });
  const facing=reports[0].checkpoints[0].moves[i].cb;
  return {name:m.name,cb:facing,all:across(profiles,i).tally,made:groups("made"),draw:groups("draw")};
});
const replyDirections=reports[0].replies?.map(({name,offset},i)=>{
  const forGroup=(axis,key)=>trend(profiles,p=>replyProfile(p,offset,axis,key)?.all);
  const byAxis=axis=>[...new Set(profiles.flatMap(p=>Object.keys(p.moves[1][axis])))]
    .map(key=>({name:key,...forGroup(axis,key)}));
  const all=forGroup();
  const eligible=reports.map(r=>r.replies[i].all).filter(a=>["up","down","close"].includes(a.status));
  assert.equal(eligible.length,all.count);
  return {name,offset,all,made:byAxis("made"),draw:byAxis("draw")};
});
if (output) await writeFile(output,roundJson({source:book.source,config:book.config,replyDirections,
  arms:["turn","river"],groupColumns:["category","weight0","weight1","rate0","rate1","weightedAbsoluteChange",
    "priorRate0","priorRate1","overlap","withinGroupAbsoluteChange","drift0","drift1"],directions,
  pot:book.pot,behind:book.behind,rake:book.rake,cap:book.cap,cutoff:book.cutoff,reports}));
