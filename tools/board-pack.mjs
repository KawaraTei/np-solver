import assert from "node:assert/strict";
import { decodeRows, rangeStride } from "../viewer/board-data.js";
import { combos, blocks, cards, classes, clashes } from "../viewer/river-cards.js";
import { basename, join } from "node:path";
import { readFile } from "node:fs/promises";
import { boardSource, digest } from "./board-catalog.mjs";

export async function startBoard(library,config) {
  const catalog = JSON.parse(await readFile(join(library,"data","index.json")));
  assert.deepEqual(catalog.hands,classes);
  const entry = boardSource(catalog,config);
  assert(entry && basename(entry.file)===entry.file);
  const input = await readFile(join(library,"data",entry.file));
  assert.equal(digest(input),entry.digest);
  const {nodes} = JSON.parse(input);
  const first = nodes[0];
  assert.equal(first.id,config.opening);
  const open = first.actions.find(a=>a.move==="Open");
  const fold = nodes.find(n=>n.id===open.next && n.actor==="SB").actions.find(a=>a.move==="Fold");
  const bb = nodes.find(n=>n.id===fold.next && n.actor==="BB");
  const call = bb.actions.find(a=>a.move==="Call");
  const weights = choice => combos.map(c=>choice.mix[classes.indexOf(c.hand)]);
  const start = {pot:bb.pot+call.to-bb.paid,stack:config.stack-call.to,reach:1,ranges:[weights(call),weights(open)]};
  return {catalog,entry,open,start};
}

const near = (x,y,e=1e-7) => assert(Math.abs(x-y)<e, x+" vs "+y);
const sum = a => a.reduce((x,y)=>x+y,0);
const round = x => Math.round(x*100)/100;

// Independently check the actual surviving IDs, including card removal
// between seats. The two per-seat losses alone do not bound this number.
function auditLoss(indices,weights,ids) {
  const pool=combos.filter(c=>!blocks(c,indices));
  const [left,right]=weights.map(w=>pool.filter(c=>w[c.id]>0));
  const [a,b]=ids.map(row=>new Set(row));
  let total=0, lost=0;
  for (const x of left) {
    const include=a.has(x.id);
    for (const y of right) {
      if (clashes(x,y)) continue;
      const mass=weights[0][x.id]*weights[1][y.id];
      total+=mass;
      if (!include || !b.has(y.id)) lost+=mass;
    }
  }
  assert(total>lost,"No compatible hands after trimming");
  return lost/total;
}

export function frequencyWords(mix) {
  near(sum(mix),1);
  const p = mix.map(v => Math.round(v*65535));
  p[mix.indexOf(Math.max(...mix))] += 65535-sum(p);
  return p;
}

function table(ids, n, floatEv) {
  assert(n.actions.length <= 8);
  const peak = Math.max(...n.mass);
  const data = Buffer.alloc(ids.length*(3+(floatEv?6:4)*n.actions.length));
  let i = 0, omitted = 0;
  for (const [k] of ids.entries()) {
    const ratio = peak ? n.mass[k]/peak : 0;
    const weight = ratio < 1e-7 ? 0 : Math.round(65535*Math.sqrt(ratio));
    i = data.writeUInt16LE(weight,i);
    if (!weight) {
      omitted += n.mass[k];
      // Even an almost unreachable response can block other hands.
      if (n.actions[0].move==="Fold") i=data.writeUInt16LE(Math.round(65535*n.actions[0].mix[k]),i);
      continue;
    }
    const mix = n.actions.map(a => a.mix[k]);
    const p = frequencyWords(mix);
    const mask = p.reduce((f,v,j)=>v ? f | (1<<j) : f,0);
    data[i++] = mask;
    for (const [j,v] of p.entries()) if (v && mask>>(j+1)) i = data.writeUInt16LE(v,i);
    for (const action of n.actions) {
      const value = action.ev[k];
      assert(Number.isFinite(value));
      if (action.move === "Fold") near(value,0);
      else if (floatEv) i = data.writeFloatLE(value,i);
      else i = data.writeInt16LE(Math.round(value*100),i);
    }
  }
  assert(omitted <= .0001*n.reach);
  return data.subarray(0,i).toString("base64");
}

export function percentage(pot,n,a,menu) {
  if (a.move !== "Raise" && a.move !== "Bet") return;
  const bet = a.move === "Bet";
  const candidates = !bet ? menu.raisePot : !menu.flop ? menu.bets :
    n.actor ? menu.flop.cbet : menu.flop.lead;
  const found = candidates.find(x => {
    const amount = x*(pot+2*n.facing)/100;
    return Math.abs(round(n.facing+Math.max(bet ? 1 : n.facing-n.paid,amount)+1e-9)-a.to) < .00001;
  });
  assert(found,"Unknown postflop amount");
  return found;
}

// Project every direct response, including leads and check-raises. The
// overview uses the same node frequencies as the detailed action table.
export function overview(street) {
  const lead = street.nodes[0];
  const ip = street.nodes[lead.actions.find(a=>a.move==="Check").next];
  const actions = n => n.actions.map(({move,to,pct,frequency})=>({move,to,pct,frequency}));
  const replies = n => n.actions.flatMap((a,i)=>{
    if (a.move!=="Bet") return [];
    const node = street.nodes[a.next];
    return [{pct:a.pct, to:a.to, move:i, reach:node.reach, actions:actions(node)}];
  });
  return {lead:actions(lead),ip:actions(ip),facingLead:replies(lead),facingCbet:replies(ip)};
}

export function project(raw, start, book, {floatEv=false}={}) {
  const {result:r,board,reach} = raw;
  const pot = round(raw.pot), stack = round(raw.stack);
  near(start.pot,pot);
  near(start.stack,stack);
  near(start.reach,reach);
  near(r.nodes[0].reach,1);
  const indices = board.map(c=>cards.indexOf(c));
  const cutoff=raw.limits.cutoff;
  assert(cutoff>=0 && cutoff<=book.cutoff);
  const pairLoss=auditLoss(indices,start.ranges,r.combos);
  assert(pairLoss<=book.maxPairLoss+1e-10,"Too much compatible reach was removed. Re-solve "+board.join(""));
  const floatWeights=cutoff<book.cutoff;
  const stride=rangeStride(board,floatWeights);
  const ranges = r.combos.map((ids,seat)=>{
    const w = start.ranges[seat];
    const high = Math.max(...ids.map(i=>w[i]));
    assert(high>0);
    assert.deepEqual(ids,combos.filter(c=>!blocks(c,indices) && w[c.id]>0 && w[c.id]>=cutoff*high).map(c=>c.id));
    const buf = Buffer.alloc(stride*ids.length);
    for (const [j,id] of ids.entries()) {
      buf.writeUInt16LE(id,j*stride);
      if (stride===10) buf.writeDoubleLE(w[id]/high,j*stride+2);
      else if (floatWeights) buf.writeFloatLE(w[id]/high,j*stride+2);
      else buf.writeUInt16LE(Math.max(1,Math.round(w[id]/high*65535)),j*stride+2);
    }
    return buf.toString("base64");
  });
  const branches = new Set();
  const nodes = r.nodes.map(n=>{
    near(sum(n.mass),n.reach);
    if (n.reach>0) near(sum(n.actions.map(a=>a.frequency)),1);
    const actions = n.actions.map(a=>{
      const {move,to,next,advance,frequency} = a;
      if (next!=null) {
        const child = r.nodes[next];
        assert.equal(child.actor,1-n.actor);
        near(child.reach,n.reach*frequency);
        near(child.paid,n.facing);
        near(child.facing,to);
      } else if (advance!=null) {
        const after = r.continuations[advance];
        assert(board.length<5 && !branches.has(advance));
        branches.add(advance);
        near(after.reach,n.reach*frequency);
        near(after.pot,pot+2*to);
        near(after.stack,stack-to);
        assert(after.stack>0);
      } else assert(move==="Fold" || to===stack || board.length===5);
      return {move,to,next,advance,frequency,pct:percentage(pot,n,a,book.menu)};
    });
    return {actor:n.actor,paid:n.paid,facing:n.facing,reach:n.reach,actions,
      table:table(r.combos[n.actor],n,floatEv)};
  });
  assert.equal(branches.size,r.continuations.length);
  // Preserve the opponent's own reach BEFORE removing the decision maker's
  // cards. Reconstructing it from joint mass would double count blockers.
  function priors(id,weights) {
    const n = r.nodes[id], seat = n.actor;
    if (!n.actions.some(a=>a.next!==null)) return;
    if (id!==0) {
      const opp=weights[1-seat], high=Math.max(...opp);
      assert(high>0);
      const buf=Buffer.alloc((floatWeights?4:2)*opp.length);
      for (const [j,p] of opp.entries()) {
        if (floatWeights) buf.writeFloatLE(p/high,4*j);
        else buf.writeUInt16LE(Math.round(Math.sqrt(p/high)*65535),2*j);
      }
      nodes[id].opponent=buf.toString("base64");
    }
    for (const a of n.actions) {
      if (a.next===null) continue;
      const next=weights.slice();
      next[seat]=weights[seat].map((v,i)=>v*a.mix[i]);
      priors(a.next,next);
    }
  }
  priors(0,r.combos.map((ids,s)=>ids.map(i=>start.ranges[s][i])));
  const {iterations,ev,gain,removed} = r;
  const street = {board,pot,stack,reach,iterations,ev,gain,removed,cutoff,pairLoss,ranges,nodes};
  if (floatWeights) street.floatWeights=true;
  if (floatEv) street.floatEv=true;
  // Verify the actual viewer decoder against the independently computed totals.
  for (const n of nodes) {
    const rows = decodeRows(street,n);
    for (const [i,a] of n.actions.entries()) {
      near(rows.reduce((s,r)=>s+r.weight*r.mix[i],0),a.frequency,.00015);
    }
  }
  return street;
}
