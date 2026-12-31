import assert from "node:assert/strict";
import {checkAccount, checkBudget, limits} from "../site/cloud/budget.mjs";
import worker from "../site/cloud/worker.js";

const account = [{rate_plan:{id:"r2_paid"},price:0}];
const check = (plans,enabled) => checkAccount(plans,{storage_class:"Standard"},[],{enabled},{domains:[]});
check(account,false);
assert.throws(()=>check([...account,{rate_plan:{id:"workers_paid"}}],false));
assert.throws(()=>check(account,true));
const stored={key:"packs/"+"0".repeat(64),size:limits.bytes,storage_class:"Standard"};
const add={key:"new",size:1};
assert.equal(checkBudget([stored],[stored],[]).changes.length,0);
assert.throws(()=>checkBudget([stored],[add],[]));
assert.throws(()=>checkBudget([],Array(limits.batch+1).fill(add),[]));
const usage=(actionType,requests)=>[{dimensions:{actionType},sum:{requests}}];
assert.throws(()=>checkBudget([], [add],usage("PutObject",limits.classA)));
assert.throws(()=>checkBudget([], [add],usage("GetObject",limits.total)));
assert.throws(()=>checkBudget([], [add],undefined));

// Even on a cold cache a request must stay within the Workers Free read budget.
let reads=0;
const env={RELEASE:"f".repeat(32), DATA:{async get(key,{range}={}) {
  reads++;
  if (!range) return Response.json({packs:["abc"],files:{"index.json":[0,0,2]}});
  return {range,body:new Response("{}").body};
}}};
const get=path=>worker.fetch(new Request("https://example.org/v1/"+path),env);
assert.equal(await (await get("current")).text(),env.RELEASE);
assert.equal(reads,0);
assert.equal(await (await get(env.RELEASE+"/index.json")).text(),"{}");
assert.equal(reads,2);
console.log("Cloud budget checks OK");
