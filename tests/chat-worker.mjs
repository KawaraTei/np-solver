import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import localWorker from "../site/worker.js";

const dist=process.argv[2]||".local/sites/np-release/.sites-checkout/dist";
const hosted=process.argv.includes("--hosted");
const worker=hosted ? (await import(pathToFileURL(join(dist,"server/index.js")))).default : localWorker;
const release=hosted ? await (await import(pathToFileURL(join(dist,"client/data-source.js")))).pageRelease() : null;
let reads=0;
const db=new DatabaseSync(":memory:");
db.exec(await readFile(new URL("../site/drizzle/0000_chat.sql",import.meta.url),"utf8"));
const env={
  OPENAI_API_KEY:"test-key", CHAT_OWNER_EMAIL:"owner@example.org",
  DB:{prepare(sql) {
    const statement=db.prepare(sql);
    return {bind:(...args)=>({first:async()=>statement.get(...args)??null})};
  }},
  ASSETS:{async fetch(req) {
    assert(!hosted);
    const path=new URL(req.url).pathname;
    assert.match(path,/^\/data\/[a-zA-Z0-9.-]+\.(bin|json)$/);
    return new Response(await readFile(join(dist,path)));
  }}
};

const origin="https://solver.example.org";
const context={page:"preflop",hash:"#100/BTN-BB/A7o",label:"BTN対BB 100bb A7o"};
const draw={page:"27td",hash:"#line=rc2",label:"27TD · 第1ドロー BTNの交換枚数"};
async function send(id,question,changes={}) {
  const headers={origin,"content-type":"application/json"};
  if (id) {
    headers["oai-authenticated-user-id"]=id;
    headers["oai-authenticated-user-email"]=id+"@example.org";
  }
  const body=question?JSON.stringify({id,question,context,history:[],accepted:true,...changes}):undefined;
  const req=new Request(origin+"/api/chat",{method:body?"POST":"GET",headers,body});
  const res=await worker.fetch(req,env);
  return {status:res.status,...await res.json()};
}

const originalFetch=globalThis.fetch, now=Date.now;
let calls=0;
const completed=(...output)=>Response.json({status:"completed",output});
const message=text=>completed({type:"message",content:[{type:"output_text",text}]});
try {
  Date.now=()=>Date.parse("2026-12-29T14:59:59Z");
  globalThis.fetch=async(url,options)=>{
    if (hosted && url!=="https://api.openai.com/v1/responses") {
      assert(new URL(url).pathname.startsWith("/v1/"+release+"/"));
      assert.equal(options.headers,undefined);
      reads++;
      return originalFetch(url,options);
    }
    calls++;
    assert.equal(url,"https://api.openai.com/v1/responses");
    assert.equal(options.headers.Authorization,"Bearer test-key");
    const {input,store,model}=JSON.parse(options.body);
    assert.equal(model,"gpt-6.2-sol");
    assert.equal(store,false);
    const request=JSON.parse(input[0].content);
    assert.deepEqual(request.context,context);
    if (request.question==="failure") return new Response(null,{status:503});
    if (request.question!=="lookup") return message("回答");
    if (input.length===1) return completed({type:"function_call",call_id:"lookup1",name:"preflop",
      arguments:JSON.stringify({table:"current",decision:"current",stacks:[],hand:"current"})});
    const result=input.at(-1);
    assert.equal(result.type,"function_call_output");
    assert.equal(result.call_id,"lookup1");
    const [row]=JSON.parse(result.output).results;
    const action=row.actions.find(a=>a.action==="コール");
    return message(row.hand+"のコール率は"+action.handPct+"%です。");
  };

  assert.equal((await send(null)).signedIn,false);
  assert.equal((await send(null,"anon")).status,401);
  assert.equal((await send("user","other",{id:"owner"})).status,409);
  assert.equal((await send("user","declined",{accepted:false})).status,400);
  assert.equal(calls,0);
  const limit=(await send("user")).remaining;
  assert.equal(limit,10);
  assert.equal((await send("user","lookup",{release:"../other"})).status,400);
  const found=await send("user","lookup",{release});
  assert.equal(found.status,200);
  if (hosted) assert(reads>0);
  assert.match(found.answer,/^A7oのコール率は[\d.]+%です。$/);
  assert.equal(found.sources[0].url,"/"+context.hash);
  assert.equal(calls,2);
  assert.equal(found.remaining,limit-1);

  const failed=await send("user","failure");
  assert.equal(failed.status,502);
  assert.equal(failed.remaining,limit-1);
  assert.equal((await send("user")).remaining,limit-1);
  const before=calls;
  const attempts=await Promise.all(Array.from({length:limit+1},()=>send("user","ask")));
  assert.equal(attempts.filter(r=>r.status===200).length,limit-1);
  assert.equal(attempts.filter(r=>r.status===429).length,2);
  assert.equal(calls-before,limit-1);
  assert.equal((await send("user")).remaining,0);
  assert.equal((await send("another")).remaining,limit);

  env.CHAT_OWNER_EMAIL="OWNER@example.org";
  const owner=await Promise.all(Array.from({length:limit+1},()=>send("owner","ask")));
  assert(owner.every(r=>r.status===200 && r.remaining===null));
  assert.equal(db.prepare("SELECT used FROM chat_usage WHERE visitor='owner'").get(),undefined);
  Date.now=()=>Date.parse("2026-12-29T15:00:00Z");
  assert.equal((await send("user")).remaining,limit);
  assert.equal((await send("user","ask")).remaining,limit-1);
  const beforeDraw=calls;
  assert.equal((await send("owner","draw",{context:draw})).status,400);
  assert.equal(calls,beforeDraw);
  console.log("Chat Worker OK: sign-in, identity, lookup, refund, concurrent limit, exemption, JST reset.");
} finally {
  Date.now=now;
  globalThis.fetch=originalFetch;
  db.close();
}
