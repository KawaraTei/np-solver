import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { sizingConfig, alternateSeed, contrastBets } from "./size-config.mjs";

const [command, folder, ...args] = process.argv.slice(2);
const kinds = ["Both", "AfterThreeBet", "AfterCall", "None"];
const threeBets = [contrastBets[0], (contrastBets[0]+contrastBets[1])/2, contrastBets[1]];
const coldFour = 23.8;
const coldKey = "Cold-" + coldFour;
const config = await sizingConfig(command === "prepare" ? +(args[0] ?? 2) : 1);
const seeds = [config.chance.seed, alternateSeed];
const plan = {stack:100, opening:"CO.field", field:true,
  searches:[{defenders:["BTN"], threeBets, fourFactors:[2]}]};
const save = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + "\n");
if (command === "prepare") {
  await mkdir(folder,{recursive:true});
  for (const seed of seeds)
    await save(join(folder,seed+".json"),{...config,chance:{...config.chance,seed}});
  for (const forceFolds of kinds)
    await save(join(folder,forceFolds+".json"),{...plan,forceFolds});
  // At the middle size the standard blind reply is already 23.8bb.
  await save(join(folder,"Cold.json"),{...plan,coldFour,searches:[
    {...plan.searches[0],threeBets:[threeBets[0],threeBets.at(-1)]}
  ]});
} else if (command === "report") {
  await report(folder,args);
} else throw Error("node tools/blinds.mjs prepare <plans> [workers] | report <out.json> <scan directories...>");

function close(a,b) { assert(Math.abs(a-b) < 1e-6, a+" != "+b); }

// A third player entering closes the other blind's lane. Branch rates
// are conditional on the BTN move and on any earlier blind having folded.
function behind(nodes, start, move, forced) {
  let n = start;
  let pass = 1, call = 0, raise = 0, jam = 0;
  const sizes = [];
  for (const seat of ["SB","BB"]) {
    assert.equal(n.actor,seat);
    const options = n.actions;
    assert.equal(options.length===1,forced);
    for (const a of options) {
      if (a.move === "Call") call += pass*a.frequency;
      else if (a.move === "Jam") jam += pass*a.frequency;
      else if (a.move === move) {
        sizes.push(a.to);
        raise += pass*a.frequency;
      }
      else assert.equal(a.move,"Fold");
    }
    const fold = options.find(a => a.move === "Fold");
    pass *= fold.frequency;
    n = nodes.get(fold.next);
  }
  close(pass+call+raise+jam,1);
  if (move === "FourBet") assert.equal(n.actor,"CO");
  else assert.equal(n,undefined);
  return {pass,call,raise,jam,sizes};
}

function summarize(r, kind) {
  const nodes = new Map(r.solution.nodes.map(n=>[n.id,n]));
  const first = nodes.get(plan.opening + "-BTN");
  const [fold,call,raise,jam] = first.actions;
  assert.deepEqual(first.actions.map(a => a.move), ["Fold","Call","ThreeBet","Jam"]);
  assert(nodes.get(fold.next).actions.some(a => a.move==="ThreeBet"));
  assert(nodes.get(jam.next).actions.some(a => a.move==="Call"));
  const afterCall = behind(nodes,nodes.get(call.next),"Squeeze",["Both","AfterCall"].includes(kind));
  const afterThree = behind(nodes,nodes.get(raise.next),"FourBet",["Both","AfterThreeBet"].includes(kind));
  const reply = r.summary.actions.find(a => a.move==="ThreeBet");
  close(afterThree.pass,reply.passed);
  if (kind===coldKey || (kind==="None" && raise.to===threeBets[1]))
    assert.deepEqual(afterThree.sizes,[coldFour,coldFour]);
  const opener = Object.fromEntries(reply.next.map(a=>[a.move,a.frequency]));
  close(Object.values(opener).reduce((a,b)=>a+b,0),1);
  const values = r.trend.slice(-3).map(t => t.defender);
  close(values.at(-1),r.summary.defenderEv);
  assert.equal(r.solution.history.length,r.context.accuracy.rounds+1);
  return { three:raise.to, four:reply.next.find(a=>a.move==="FourBet").to,
    ev:r.summary.defenderEv, last3:values, gain:r.summary.gain, call:call.frequency,
    raise:raise.frequency, jam:jam.frequency, afterCall, afterThree, opener };
}

async function report(file, folders) {
  let base;
  const results = new Map();
  for (const dir of folders) {
    const entries = JSON.parse(await readFile(join(dir,"scan.json")));
    for (const [name,hash] of Object.entries(entries)) {
      assert.equal(name,basename(name));
      if (!name.startsWith("CO-BTN-")) continue;
      const bytes = await readFile(join(dir,name));
      assert.equal(createHash("sha256").update(bytes).digest("hex"),hash);
      const r = JSON.parse(bytes);
      const [{threeBet:t,fourBets}] = r.lines;
      if (r.lines.length !== 1 || fourBets.length !== 1 || !threeBets.includes(t) || fourBets[0]!==t*2) continue;
      assert(r.flat && !r.swapPosition && r.defender==="BTN");
      const {algorithm,chance:{seed,...chance},...other} = r.context;
      assert(other.field && other.open===2.3 && other.source===plan.opening && other.stack===plan.stack);
      base ??= {...other,chance};
      assert.deepEqual(base,{...other,chance});
      const [version,kind="None",extra] = algorithm.split("/");
      assert(version==="field-sizes-1" && !extra && seeds.includes(seed) && [...kinds,coldKey].includes(kind));
      const key = [seed,kind,t].join("/");
      assert(!results.has(key),key);
      const row = summarize(r,kind);
      assert(row.three===t && row.four===2*t);
      results.set(key,row);
    }
  }
  const tests = [];
  const cold = [...results.keys()].some(k => k.includes("/"+coldKey+"/"));
  for (const seed of seeds) {
    const variants = [];
    for (const forceFolds of kinds) {
      const pairs = threeBets.map(t => {
        const key = [seed,forceFolds,t].join("/");
        assert(results.has(key),"Missing "+key);
        return results.get(key);
      });
      const [first,,last] = pairs;
      const trend = last.last3.map((v,i) => v-first.last3[i]);
      variants.push({forceFolds,pairs,difference:last.ev-first.ev,trend});
      console.log(seed,forceFolds, "11.5 minus 7.5 EV", trend.map(v=>v.toFixed(6)).join(" "));
    }
    // First enable one branch at a time, then measure how far the
    // combination is from the sum of those two effects.
    const [neither,callOnly,raiseOnly,both] = variants.map(v => v.difference);
    const effects = {call:callOnly-neither, raise:raiseOnly-neither,
      interaction:both-raiseOnly-callOnly+neither, total:both-neither};
    let fixed;
    if (cold) {
      const pairs = threeBets.map(t => results.get([seed,t===threeBets[1] ? "None" : coldKey,t].join("/")));
      assert(pairs.every(Boolean),"Incomplete cold 4-bet control");
      const difference = pairs.at(-1).ev-pairs[0].ev;
      fixed = {coldFour,pairs,difference};
      effects.cold = difference-both;
    }
    console.log(seed,effects);
    tests.push({seed,variants,effects,fixed});
  }
  await writeFile(file,JSON.stringify({base,tests},(_,v)=>typeof v==="number" ? +v.toFixed(8) : v)+"\n");
}
