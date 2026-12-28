// Enumerate suit orbits with rank order and the full two-player SRP deal mass.
import assert from "node:assert/strict";
import {mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import spec from "../viewer/boards-btn-bb.json" with {type:"json"};
import {cards, combos, blocks} from "../viewer/river-cards.js";
import {startBoard} from "./board-pack.mjs";

const [library,folder] = process.argv.slice(2);
if (!folder) throw Error("node tools/feedback-plan.mjs <library> <folder>");
const {entry,start} = await startBoard(library,spec);
const [bb,btn] = start.ranges;
function dealMass(board) {
  let total=0, mass=0;
  const occupied=new Float64Array(52);
  for (const c of combos) if (!blocks(c,board)) {
    total+=btn[c.id];
    occupied[c.a]+=btn[c.id];
    occupied[c.b]+=btn[c.id];
  }
  for (const c of combos) if (!blocks(c,board))
    mass+=bb[c.id]*(total-occupied[c.a]-occupied[c.b]+btn[c.id]);
  return mass;
}

const ranks="AKQJT98765432";
function texture(cs) {
  const [a,b,c]=cs.map(x=>ranks.indexOf(x[0]));
  const suits=new Set(cs.map(x=>x[1])).size;
  if (a===c) return "トリップス";
  if (a===b || b===c) return a===b?"上のペア":"下のペア";
  if (suits===1) return "モノトーン";
  const straight=c-a<=4 || (a===0 && b>=9);
  const high=straight?"ストレート可":a<3?ranks[a]+"ハイ":a<=4?"J・Tハイ":"9ハイ以下";
  return high+"・"+(suits===2?"ツートーン":"レインボー");
}

// The first physical board reached in deck order represents its orbit. Equal
// ranks need special treatment: either member of a pair may match the kicker.
function orbit(cs) {
  const [a,b,c]=cs;
  let pattern;
  if(a[0]===b[0] || b[0]===c[0]) pattern=new Set(cs.map(x=>x[1])).size;
  else pattern=cs.map(x=>cs.findIndex(y=>y[1]===x[1])).join("");
  return a[0]+b[0]+c[0]+pattern;
}
const orbits=new Map();
for(let a=0;a<50;a++) for(let b=a+1;b<51;b++) for(let c=b+1;c<52;c++) {
  const cs=[cards[a],cards[b],cards[c]];
  const key=orbit(cs);
  if(!orbits.has(key)) orbits.set(key,{
    id:"f-"+cs.join("").toLowerCase(),cards:cs,type:texture(cs),count:0,mass:dealMass([a,b,c])
  });
  orbits.get(key).count++;
}
assert.equal(orbits.size,1755);
const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0);
const boards=[...orbits.values()];
assert.equal(sum(boards,b=>b.count),22100);
const all=dealMass([])*17296; // C(48,3) for each compatible pair
for(const b of boards) b.mass=b.mass*b.count/all;
assert(Math.abs(sum(boards,b=>b.mass)-1)<1e-10);
const types=[...Map.groupBy(boards,b=>b.type)].map(([type,list])=>({
  type,mass:sum(list,b=>b.mass),count:sum(list,b=>b.count),orbits:list.length,list
})).sort((a,b)=>b.mass-a.mass);
const key=b=>createHash("sha256").update("feedback-1/"+b.id).digest("hex");
// Uniform order without replacement inside each stratum. Give common textures
// the first slots and apportion later coverage by the mass per additional draw.
for(const t of types) {
  t.list.sort((a,b)=>key(a).localeCompare(key(b)));
  t.list.forEach((b,i)=>{b.draw=i+1; b.priority=t.mass/(i+1);});
}
boards.sort((a,b)=>b.priority-a.priority);
const counts=types.map(({list,...t})=>t);
await mkdir(folder,{recursive:true});
async function plan(file,sequence) {
  const value={...spec,source:entry.digest,types:counts,boards:sequence};
  await writeFile(join(folder,file),JSON.stringify(value,null,2)+"\n");
}
await plan("plan.json",boards);
// The proportional allocation alone would get no trips in 188 draws.
// Reserve four draws for this rare stratum so every texture has a comparison.
const deep=boards.filter((b,i)=>i<188 || (b.type==="トリップス" && b.draw<=4)).map((b,i)=>{
  const turn=i<24?[240,480,960]:[240,480];
  return {...b,turn,river:[120,...turn]};
});
assert.equal(deep.length,192);
await plan("deep.json",deep);
console.table(counts);
console.log("First 12",boards.slice(0,12).map(b=>b.id).join(" "));
