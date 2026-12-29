import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { active } from "../viewer/strategy.js";

// Keep all five decimal places of the saved strategy. Pure hands only
// need an action index. -1 means the previous action is out of range.
export function handRows(solution,first,point) {
  const nodes = new Map(solution.nodes.map(n=>[n.id,n]));
  function follow(n,move,to,actor) {
    const action = n.actions.find(a=>a.move===move);
    assert.equal(action.to,to);
    let next = nodes.get(action.next);
    // A blind can cold-call or raise before the opener responds.
    while (next.actor!==actor) next = nodes.get(next.actions.find(a=>a.move==="Fold").next);
    return next;
  }
  const reply = follow(first,"ThreeBet",point.three,solution.opener);
  const last = follow(reply,"FourBet",point.four,first.actor);
  const pack = (n,raise,rates) => {
    const actions = ["Fold","Call",raise,"Jam"].map(move=>n.actions.find(a=>a.move===move));
    assert.equal(actions.filter(Boolean).length,n.actions.length);
    assert.equal(n.own.length,169);
    for (const [i,a] of actions.entries()) {
      assert(Math.abs((a?.frequency ?? 0)-rates[i]) < 1e-6);
      if (a) assert.equal(a.mix.length,169);
    }
    return n.own.map((_,i)=>{
      if (!active(n,i)) return -1;
      const mix = actions.map(a=>Math.round((a?.mix[i] ?? 0)*100000));
      assert(Math.abs(mix.reduce((s,p)=>s+p,0)-100000)<=2);
      const pure = mix.indexOf(100000);
      return pure>=0 && mix.every(x=>!x || x===100000) ? pure : mix;
    });
  };
  return [pack(first,"ThreeBet",point.initial),pack(reply,"FourBet",point.reply),
    pack(last,null,point.afterFour)];
}

// Split out the large arrays. Only the size table and an identifier are
// sent initially. A phone fetches one matchup and model on demand.
export function splitHands(group,opener,defender,kind,hands,files,strict) {
  const samples = [group,group.second].filter(Boolean);
  if (!samples.some(s=>s.fixed.some(p=>p.hands))) return;
  const rows = samples.map(s=>s.fixed.map(p=>{
    const {three,four,hands:stages} = p;
    assert(stages?.length===3 && stages.every(a=>a.length===hands.length));
    if (strict) for (const [stage,list] of stages.entries()) {
      for (const hand of list) {
        if (Number.isInteger(hand)) assert(hand >= (stage ? -1 : 0) && hand<=3 && !(stage===2 && hand===2));
        else {
          assert(Array.isArray(hand) && hand.length===4 && hand.every(v=>Number.isInteger(v) && v>=0 && v<=100000));
          assert(Math.abs(hand.reduce((s,p)=>s+p,0)-100000)<=2 && (stage!==2 || hand[2]===0));
        }
      }
    }
    delete p.hands;
    return {three,four,stages};
  }));
  const data = Buffer.from(JSON.stringify({opener,defender,kind,hands,rows}));
  group.rangeFile = "ranges-"+createHash("sha256").update(data).digest("hex").slice(0,20)+".bin";
  // readJson already handles gzipped .bin files. The local server builds
  // the catalogue for a single request, so only compress the group it asks for.
  files.set(group.rangeFile,()=>gzipSync(data));
}
