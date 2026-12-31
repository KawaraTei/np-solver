import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {digest} from "./pack.mjs";
import config from "./wrangler.json" with {type:"json"};

const [folder,release,previous] = process.argv.slice(2);
const valid = id => /^[a-f0-9]{32}$/.test(id);
assert(folder && valid(release) && (!previous || valid(previous)), "Specify pack directory, release ID and optional previous ID");
const cli = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js",import.meta.url));
const bucket = config.r2_buckets.find(item=>item.binding==="DATA").bucket_name;
const manifest = id => "releases/" + id + ".json";
async function remote(action,key,...args) {
  const {stdout} = await promisify(execFile)(process.execPath,
    [cli,"r2","object",action,bucket+"/"+key,"--remote",...args],
    {encoding:"buffer",maxBuffer:32*1024**2,windowsHide:true});
  return stdout;
}
async function publish(key,hash) {
  const file = resolve(folder,key);
  assert.equal(digest(await readFile(file)),hash);
  await remote("put",key,"--file",file);
  assert.equal(digest(await remote("get",key,"--pipe")),hash,"R2 readback failed: "+key);
}
const bytes = await readFile(resolve(folder,manifest(release)));
assert.equal(digest(bytes).slice(0,32),release);
const known = new Set();
if (previous) {
  const old = await remote("get",manifest(previous),"--pipe");
  assert.equal(digest(old).slice(0,32),previous);
  for (const hash of JSON.parse(old).packs) known.add(hash);
}
const packs = JSON.parse(bytes).packs;
const todo = packs.filter(hash=>!known.has(hash));
console.log("Changed packs:",todo.length,"of",packs.length);
await Promise.all(Array.from({length:3},async()=>{
  while (todo.length) {
    const hash = todo.shift();
    assert(/^[a-f0-9]{64}$/.test(hash));
    await publish("packs/"+hash,hash);
    console.log("Verified",hash);
  }
}));
// Staging a release never changes the live Worker. Deploy RELEASE separately.
await publish(manifest(release),digest(bytes));
console.log("Verified release",release);
