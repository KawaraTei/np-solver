import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { actions, selection, split, experiments } from "../viewer/board-horizon.js";
import { overlap } from "../viewer/board-study.js";
import { boardBytes, filename, guideKey } from "./board-catalog.mjs";
import { roundJson } from "./board-stats.mjs";
import { blockerReports } from "./blocker-report.mjs";

const sum=(items,f)=>items.reduce((s,x)=>s+f(x),0);

// Use the conditional mass within this category, separately for each
// solve. BB's holding weights can change when BTN changes its CB range.
function summarize(now,old) {
  const views=[0,1].map(i=>({rows:now.pairs.map(p=>p.rows[i])}));
  const out={weight:now.weight,rate:now.rate,overlap:overlap(...views)};
  const normalized=(r,i,g)=>r.weight/g.weight[i];
  const shift=p=>p.change*(normalized(p.rows[0],0,now)+normalized(p.rows[1],1,now))/2;
  out.movement=sum(now.pairs,p=>Math.abs(shift(p)));
  out.play=sum(now.pairs,shift);
  out.reach=sum(now.pairs,p=>(p.rows[0].frequency+p.rows[1].frequency)/2*
    (normalized(p.rows[1],1,now)-normalized(p.rows[0],0,now)));
  if (old) {
    out.before=old.rate;
    out.beforeWeight=old.weight;
    const prior=new Map(old.pairs.map(p=>[p.combo.id,p.rows]));
    assert.equal(prior.size,now.pairs.length);
    out.drift=views.map(({rows},i)=>sum(rows,r=>{
      const last=prior.get(r.combo.id)[i];
      return Math.abs(r.frequency-last.frequency)*(normalized(last,i,old)+normalized(r,i,now))/2;
    }));
  }
  return out;
}

function profile(id,{stages}) {
  const current=stages.at(-1), previous=stages.at(-2);
  const hands=[];
  const moves=actions(current.turn).map(action=>{
    const all=s=>({...selection(s,action),weight:[1,1]});
    const now=all(current),old=previous && all(previous);
    const combos=new Map(old?.pairs.map(p=>[p.combo.id,p.rows])??[]);
    hands.push(Object.fromEntries(now.pairs.map(p=>{
      const before=combos.get(p.combo.id)??[];
      return [p.combo.name,[...p.rows,...before].map(r=>Math.round(r.frequency*65535))];
    })));
    const groups=axis=>{
      const before=new Map(old?split(old.pairs,axis).map(g=>[g.name,g]):[]);
      return Object.fromEntries(split(now.pairs,axis).map(g=>[g.name,summarize(g,before.get(g.name))]));
    };
    return {name:action.name,move:now.views[0].action.move,slot:action.slot,
      all:summarize(now,old),made:groups("made"),draw:groups("draw")};
  });
  return {summary:{id,steps:current.steps,previous:previous?.steps,moves},hands};
}

// One lazy, content-addressed file for the entire comparison. Rebuild
// it from exactly the paired boards still present after each repack.
export async function packProfiles(library,book,names) {
  const sizes=[];
  for (const mode of experiments) sizes.push(...await packExperiment(library,book,names,mode));
  return sizes;
}

async function packExperiment(library,book,names,mode) {
  for (const key of [mode.profiles,mode.hands]) {
    if (book[key]) names.delete(book[key]);
    delete book[key];
  }
  const profiles=[], holdings={};
  for (const b of book.boards.filter(b=>b[mode.file])) {
    const data=JSON.parse(gunzipSync(await boardBytes(library,b[mode.file])));
    assert.equal(book.source,data.source);
    assert.deepEqual(b.cards.slice(0,3),data.board);
    if (mode.route==="cb") b.guideKey=guideKey(book,b,data);
    const {summary:p,hands}=profile(b.id,data);
    if (mode.route==="cb" && p.previous) {
      const counts=JSON.parse(gunzipSync(await boardBytes(library,b.equityFile)));
      p.blockers=blockerReports(b.id,b[mode.file],data,counts);
    }
    if (profiles.length) assert.deepEqual(p.moves.map(m=>m.name),profiles[0].moves.map(m=>m.name));
    profiles.push(p);
    holdings[b.id]=hands;
  }
  if (!profiles.length) return [];
  async function save(key,data) {
    const bytes=gzipSync(roundJson(data));
    book[key]=filename(bytes);
    await writeFile(join(library,"boards",book[key]),bytes);
    names.add(book[key]);
    return bytes.length;
  }
  return [await save(mode.profiles,profiles),await save(mode.hands,holdings)];
}
