import assert from "node:assert/strict";
import { category, combinations, dealCount, drawCount, handCount as H, lowScore,
  names, parseHand, rankText, vector } from "../viewer/td-cards.js";
import { aggregate, total } from "../viewer/td-model.js";
import { options, StreetSolver } from "../viewer/td-solver.js";
import { Study, RangeView, examples } from "../viewer/td-study.js";

const near=(a,b,tol=1e-8)=>assert(Math.abs(a-b)<tol,a+" vs "+b);
const score=s=>lowScore(parseHand(s));
const ordered=["75432","76432","76532","76542","85432","K5432","A5432","A6432",
  "22543","22643","33542","33442","22243","65432","76543",
  "7s5s4s3s2s","22233","22224","6h5h4h3h2h"];
for (let i=1;i<ordered.length;i++) assert(score(ordered[i-1])<score(ordered[i]),ordered[i]);
assert.equal(score("7♠5♠4♠3♠2♣"),score("2h 3d 4d 5d 7d"));
assert.equal(category(score("As2s3s4s5s")),5);
assert.throws(()=>parseHand("As2s3s4sAs"));
assert.throws(()=>parseHand("K432"));
assert.throws(()=>options({cap:5}));
const study=new Study({level:"quick"}), {deck}=study.model;
assert.equal(deck.index.size,H);
assert.equal(total(deck.weight),dealCount);
assert.equal(deck.scores.length,7462);
const id=s=>deck.identify(parseHand(s)).h;
assert.equal(id("7s5s4s3s2c"),id("7d5d4d3d2h"));
assert.equal(deck.order[id("75432")],0);
assert.equal(deck.order[id("87542")],11);
const survivors=deck.unblocked(parseHand("7s5s4s3s2s"));
near(survivors[id("7h5h4h3h2h")],3/4);
near(survivors[id("7s5h4d3c2s")],0);
near(survivors[id("AAKKQ")],1);
near(total(deck.uniform.map((p,i)=>p*survivors[i])),combinations[5]/dealCount);
console.log("2-7 ranking, suit orbits and multiplicities OK");

// Direct comparison to the 47-card deck for the common one- and two-card
// draws, including straight and flush misses and a discarded low card.
const values=Float64Array.from(deck.order,i=>Math.sin(i*.1));
const sums=deck.sums(values);
for (const s of ["Ks7h5d3c2s","Kd7s5s3s2s","A5432","77632"]) {
  const {h,hand}=deck.identify(parseHand(s));
  const ev=deck.expectation(h,sums,values[h]);
  const free=Array.from(names.keys()).filter(c=>!hand.includes(c));
  for (const k of [15,7]) {
    const kept=hand.filter((_,i)=>k>>i&1);
    let actual=0;
    for (let a=0;a<47;a++) {
      if (k===15) actual+=values[deck.identify([...kept,free[a]]).h];
      else for (let b=0;b<a;b++) actual+=values[deck.identify([...kept,free[a],free[b]]).h];
    }
    near(actual/combinations[drawCount[k]],ev[k]);
  }
}
const initial=study.locate("rc2"), view=new RangeView(study,initial);
const outs=(s,k=15)=>view.detail(s).holds[k].low[1]*combinations[drawCount[k]];
near(outs("K7532"),12);
near(outs("Kd7s5s3s2s"),9);
near(outs("A5432"),8);
near(outs("87532"),11);
near(outs("87532",31),1);
// Check all exchange sizes together via the transpose identity.
const keep=Uint8Array.from(deck.order,(_,i)=>i%32);
const advanced=deck.advance(deck.uniform,keep);
near(total(advanced),1);
const ev=vector(32);
let direct=0;
for (let h=0;h<H;h++)
  direct+=deck.uniform[h]*deck.expectation(h,sums,values[h],ev)[keep[h]];
near(direct,total(advanced.map((p,h)=>p*values[h])));
console.log("Conditional draws, flush and straight misses, forward probabilities OK");

// Check the forecast projection independently by valuing it against the
// same incoming ranges used to solve a compact last draw.
const {settings,model}=study;
const ref=model.base[1].map((x,h)=>(x+.001*deck.uniform[h])/1.001);
const tiny=model.round(1,[ref,ref],settings,true);
const a=study.tables[1].get(6);
const check=new StreetSolver(tiny,6,settings,true).solve(Math.ceil(settings.iterations*.4));
let sum=0;
for (let i=0;i<tiny.n;i++) for (let j=0;j<tiny.n;j++) {
  near(a[0][i*tiny.n+j],-a[1][j*tiny.n+i]);
  sum+=tiny.reach[0][i]*tiny.reach[1][j]*a[0][i*tiny.n+j];
}
near(check.status.ev[0],sum);
const pre=study.locate("");
const response=study.locate("r");
assert.equal(pre.node.actor,1);
near(pre.pot,1.5);
assert.equal(response.node.actor,0);
near(response.pot,3);
assert.deepEqual(study.locate("c").node.actions.map(a=>a.code),["x","r"]);
near(study.locate("cx").pot,2);
assert.deepEqual(study.locate("rrr").node.actions.map(a=>a.code),["f","c"]);
near(study.locate("rrrc").pot,8);
assert.equal(study.locate("f").end,"fold");
assert.throws(()=>study.locate("fx"));
assert.throws(()=>study.locate("x"));
near(initial.pot,4);
assert.equal(initial.node.actor,1);
const first=study.locate("rc");
assert.equal(first.node.actor,0);
assert(first.node.draw && initial.node.draw);
near(initial.probability,first.probability*first.node.actions[2].frequency);
const mixed=view.report("Ks7h5d3c2s");
assert.equal(mixed.detail.blockers.remaining,2);
assert.equal(new RangeView(study,first).detail("K7532").blockers.remaining,3);
near(total(mixed.detail.blockers.after),1);
near(total(mixed.detail.blockers.shapeAfter),1);
const reply=new RangeView(study,study.locate("rc1")).detail("Ks7h5d3c2s");
near(mixed.detail.vs[1].frequency,first.node.actions[1].frequency);
near(mixed.detail.vs[1].ev[15],reply.holds[15].ev);
assert.deepEqual(mixed.detail.vs[1].mix,reply.mix);
const pat=new RangeView(study,initial,{d:0});
assert.notEqual(pat.key(id("75432")),pat.key(id("7s5s4s3s2s")));
// All suit variants of an all-spade flush are equivalent. Its displayed
// pat EV must not be diluted by different hands in the same training group.
const patRows=pat.rows();
for (const hand of ["7s5s4s3s2s","9s8s7s6s5s"]) {
  const selected=pat.detail(hand);
  near(patRows.find(row=>row.key===selected.key).ev,selected.holds[31].ev);
}
const madeRows=new RangeView(study,initial,{mode:"made"}).rows();
const reach=aggregate(initial.ranges[1],initial.street.round.group,initial.street.round.n);
const value=(a,g)=>a.mix[g]*a.ev[g];
const groupEV=total(reach.map((p,g)=>p*total(initial.node.actions.map(a=>value(a,g)))));
near(total(madeRows.map(row=>row.share*row.ev)),groupEV);
near(total(mixed.rows.map(row=>row.share*row.ev))*mixed.actions[1].frequency,
  total(reach.map((p,g)=>p*value(initial.node.actions[1],g))));
near(total(mixed.rows.map(r=>r.share)),1);
near(total(mixed.rows.map(r=>r.weight*r.mix[1])),mixed.actions[1].frequency);
near(total(mixed.detail.mix),1);
assert.equal(mixed.detail.holds.filter(k=>k.used).length,6);
assert.equal(mixed.detail.key,"7532");
assert.equal(mixed.detail.cards.toReversed().join(""),"Ks7h5d3c2s");
const shape=new RangeView(study,pre).report("K7532");
near(total(shape.rows.map(row=>row.ev*row.share)),.5+shape.status.ev[1]);
assert.equal(shape.detail.ev[0],0);
assert.equal(steps("rc21").node.actions[1].to,1);
assert.equal(steps("rc21xbc11").node.actions[1].to,2);
assert.equal(steps(examples[3].path).node.draw,true);
const last=examples[4].path;
const final=steps(last);
near(final.pot,6);
assert.equal(final.node.actor,0);
assert.equal(final.node.actions[1].to,2);
assert.equal(final.street.status.groups,7462);
const end=study.locate(last+"xbc");
near(end.pot,10);
assert.equal(end.end,"show");
const bb=new RangeView(study,end), btn=new RangeView(study,end,{seat:1});
near(bb.equity.wins+bb.equity.ties+btn.equity.wins,1);
const ranks=aggregate(end.ranges[1],deck.order,deck.scores.length);
const h=bb.detail("87542");
const compatible=deck.unblocked(parseHand("87542"));
const projected=end.ranges[1].map((p,i)=>p*compatible[i]);
near(total(projected),h.blockers.mass);
near(h.blockers.equity,total(projected.map((p,i)=>p*(1+Math.sign(deck.order[i]-h.order))/2))/total(projected));
near(h.win,total(ranks.slice(h.order+1)));
near(h.tie,ranks[h.order]);
assert.equal(rankText(deck.hand(h.h)),"87542");
console.log("Forecast values, action paths, sizing, conditional range and showdown OK");

function steps(path) {
  const p=study.locate(path);
  const {status}=p.street;
  near(total(status.ev),0);
  assert(status.gap>=0 && Number.isFinite(status.gap));
  for (const a of p.ranges) near(total(a),1);
  const report=new RangeView(study,p).report();
  near(total(report.actions.map(x=>x.frequency)),1);
  near(total(report.rows.map(x=>x.share)),1);
  near(total(report.detail.mix),1);
  return p;
}
