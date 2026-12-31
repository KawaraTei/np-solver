import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile,mkdir,rmdir} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {digest} from "./pack.mjs";
import {checkAccount,checkBudget} from "./budget.mjs";
import config from "./wrangler.json" with {type:"json"};

const [folder,release,action,...extra] = process.argv.slice(2);
assert(folder && /^[a-f0-9]{32}$/.test(release) && !extra.length &&
  (action===undefined || action==="--apply"),"Specify pack directory, release ID and optionally --apply");
const bucket=config.r2_buckets.find(item=>item.binding==="DATA").bucket_name;
const cli=fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js",import.meta.url));
const wrangler=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args,"--json"],{windowsHide:true}));
const {accounts}=wrangler("whoami");
assert.equal(accounts.length,1,"Expected a single Cloudflare account");
const id=accounts[0].id;
const {token}=wrangler("auth","token");
assert(token && /^[a-f0-9]{32}$/.test(id));
const root="https://api.cloudflare.com/client/v4/";
const path="accounts/"+id+"/";
const target="r2/buckets/"+bucket;
async function request(endpoint,options={}) {
  const response=await fetch(root+endpoint,{
    ...options,redirect:"error",signal:AbortSignal.timeout(120000),
    headers:{Authorization:"Bearer "+token,...options.headers}
  });
  assert(response.ok,"Cloudflare API: "+response.status+" "+endpoint.replace(id,"[account]"));
  return response;
}
async function info(endpoint,headers) {
  const data=await (await request(path+endpoint,{headers})).json();
  assert(data.success && data.result && !data.result_info?.cursor && !data.result_info?.is_truncated,
    "Incomplete Cloudflare inventory: "+endpoint);
  return data.result;
}
async function usage() {
  // Cover the entire current monthly billing period even when it spans 31 days.
  const date=new Date(Date.now()-31.5*86400000).toISOString().slice(0,19)+"Z";
  const query=`query ($id: String!, $date: Time!) {
    viewer {accounts(filter:{accountTag:$id}) {
      r2OperationsAdaptiveGroups(limit:100,filter:{datetime_geq:$date}) {
        dimensions {actionType} sum {requests}
      }
    }}
  }`;
  const result=await (await request("graphql",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({query,variables:{id,date}})})).json();
  assert(!result.errors?.length && result.data?.viewer.accounts.length===1,
    "Cannot confirm R2 operations: "+result.errors?.[0]?.message?.replaceAll(id,"[account]"));
  return result.data.viewer.accounts[0].r2OperationsAdaptiveGroups;
}
async function upload() {
  const key="releases/"+release+".json";
  const manifest=await readFile(resolve(folder,key));
  assert.equal(digest(manifest).slice(0,32),release);
  const planned=[];
  for (const hash of new Set(JSON.parse(manifest).packs)) {
    assert(/^[a-f0-9]{64}$/.test(hash));
    const key="packs/"+hash;
    const bytes=await readFile(resolve(folder,key));
    assert.equal(digest(bytes),hash);
    planned.push({key,hash,size:bytes.length});
  }
  planned.push({key,hash:digest(manifest),size:manifest.length});
  const [subscriptions,all,eu,managed,custom,existing,rows,details]=await Promise.all([
    info("subscriptions"),info("r2/buckets"),info("r2/buckets",{"cf-r2-jurisdiction":"eu"}),
    info(target+"/domains/managed"),info(target+"/domains/custom"),
    info(target+"/objects?per_page=1000"),usage(),info(target)
  ]);
  assert.equal(all.buckets.length,1);
  assert.equal(all.buckets[0].name,bucket);
  assert.equal(details.name,bucket);
  checkAccount(subscriptions,details,eu.buckets,managed,custom);
  const {changes,...summary}=checkBudget(existing,planned,rows);
  console.log({bucket,release,...summary,puts:changes.length,readbacks:planned.length});
  if (!action) return console.log("Dry run. Use --apply to upload.");
  async function verify(file) {
    const endpoint=path+target+"/objects/"+file.key;
    if (changes.includes(file)) {
      const body=await readFile(resolve(folder,file.key));
      assert.equal(digest(body),file.hash);
      const put=await request(endpoint,{method:"PUT",body,
        headers:{"Content-Type":"application/octet-stream","cf-r2-storage-class":"Standard"}});
      await put.arrayBuffer();
    }
    const result=await request(endpoint);
    assert.equal(digest(Buffer.from(await result.arrayBuffer())),file.hash,"Readback failed: "+file.key);
    console.log("Verified",file.key);
  }
  const todo=planned.slice(0,-1);
  await Promise.all(Array.from({length:3},async()=>{
    while (todo.length) await verify(todo.shift());
  }));
  await verify(planned.at(-1));
  console.log("Verified release",release);
}
// Serialize all operators using this checkout, including those using different pack folders.
const lock=fileURLToPath(new URL("../../.local/np-r2-upload.lock",import.meta.url));
await mkdir(new URL("../../.local/",import.meta.url),{recursive:true});
await mkdir(lock);
try { await upload(); } finally { await rmdir(lock); }
