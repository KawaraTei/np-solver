// Conditional on each CB amount, each possible raise faces a different
// continuation range. Compute the opportunity to bluff before looking at
// whether BB actually chose that raise.
import assert from "node:assert/strict";
import { rareReach } from "../viewer/board-data.js";
import { analyze, blockerBand, blockerThreshold } from "../viewer/board-study.js";
import { actions, direction } from "../viewer/board-horizon.js";

const arms=["turn","river"];
const bands=["more","neutral","less"];
const sum=items=>items.reduce((a,b)=>a+b,0);
const ratio=(x,y)=>y>0?x/y:null;
const near=(a,b)=>assert(Math.abs(a-b)<.00015,a+" vs "+b);

function pool(street,counts,raise,examples) {
  const moves=actions(street);
  const empty=()=>({more:0,neutral:0,less:0});
  const amount=empty(), chosen=empty(), matched=empty();
  const best={}, parts=[];
  let cb=0,raised=0;
  for (const [slot,m] of moves.entries()) {
    if (m.slot===slot) continue;
    const node=street.nodes[m.id], action=node.actions[m.i];
    if (action.move!=="Raise" || action.pct!==raise) continue;
    const bet=moves[m.slot], wager=street.nodes[bet.id].actions[bet.i], reach=wager.frequency;
    assert.equal(wager.next,m.id);
    assert.equal(node.actions[1].move,"Call");
    const view=analyze(street,node,m.i,counts);
    near(view.total,action.frequency);
    near(sum(view.rows.map(r=>r.chosen*r.fold)),action.frequency*street.nodes[action.next].actions[0].frequency);
    cb+=reach;
    raised+=reach*action.frequency;
    const part={cb:wager.pct,reach,raised:reach*action.frequency,low:0,lowRaised:0};
    const local=empty();
    for (const r of view.rows) {
      if (!r.low) continue;
      assert(r.delta!=null);
      const band=blockerBand(r.delta);
      const w=reach*r.weight, joint=w*r.frequency;
      amount[band]+=w;
      local[band]+=w;
      chosen[band]+=joint;
      part.low+=w;
      part.lowRaised+=joint;
      if (examples && joint>0 && (!best[band] || joint>best[band].joint))
        best[band]={slot,cb:wager.pct,hand:r.combo.name,made:r.made,draw:r.draw,
          freq:r.frequency,delta:r.delta,equity:r.equity,joint,evVsCall:r.ev[m.i]-r.ev[1]};
    }
    near(part.lowRaised,part.raised*view.lowShare);
    // Keep the observed distribution of CB sizes among low-equity
    // raises, but choose those raises independently of the hand within
    // each CB. This removes any effect of changing the mix of CB sizes.
    if (part.low>0) for (const band of bands)
      matched[band]+=part.lowRaised*local[band]/part.low;
    parts.push(part);
  }
  assert.equal(parts.length,3);
  assert.equal(street.nodes[0].actions[0].frequency,1);
  near(cb,1-street.nodes[street.nodes[0].actions[0].next].actions[0].frequency);
  const low=sum(Object.values(amount)),lowRaised=sum(Object.values(chosen));
  near(low,sum(parts.map(p=>p.low)));
  near(lowRaised,sum(parts.map(p=>p.lowRaised)));
  near(lowRaised,sum(Object.values(matched)));
  const byBand={};
  for (const band of bands) byBand[band]={available:ratio(amount[band],low),
    matched:ratio(matched[band],lowRaised),share:ratio(chosen[band],lowRaised),rate:ratio(chosen[band],amount[band])};
  return {cb,raised,low,lowRaised,perCb:ratio(lowRaised,cb),amongRaises:ratio(lowRaised,raised),
    byBand,...examples?{parts,best}:{}};
}

function summary(current,before) {
  const rare=m=>m.lowRaised<rareReach;
  const pair=m=>[m.byBand.more.matched,m.byBand.more.share];
  const gap=m=>rare(m)?null:pair(m)[1]-pair(m)[0];
  return {current,before,gap:gap(current),
    status:direction(pair(current),pair(before),rare(current)||rare(before))};
}

export function blockerReports(id,source,data,counts) {
  const reports=[];
  const [prior,latest]=data.stages.slice(-2);
  assert(prior && prior.steps<latest.steps);
  const menu=actions(latest.turn);
  const raises=[...new Set(menu.map(m=>latest.turn.nodes[m.id].actions[m.i])
    .filter(a=>a.move==="Raise").map(a=>a.pct))];
  assert.equal(raises.length,2);
  for (const raise of raises) {
    const report={id,board:latest.turn.board,source,raise,
      steps:[prior.steps,latest.steps]};
    for (const arm of arms) {
      report[arm]=summary(pool(latest[arm],counts,raise,true),pool(prior[arm],counts,raise,false));
    }
    const samples=[report.turn,report.river];
    const rare=samples.some(x=>x.status==="small");
    const gap=m=>m.byBand.more.share-m.byBand.more.matched;
    report.change=direction(samples.map(x=>gap(x.current)),samples.map(x=>gap(x.before)),rare);
    reports.push(report);
  }
  return {blockerThreshold,rareReach,reports};
}
