import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {digest} from "../site/cloud/pack.mjs";

// Compare the bytes served by a local or deployed Worker to the original viewer export.
const [origin,dir,release] = process.argv.slice(2);
assert(/^[0-9a-f]{32}$/.test(release));
const base = origin+"/v1/";
const current = await fetch(base+"current");
assert.equal(current.headers.get("cache-control"),"no-store");
assert.equal(await current.text(),release);
const book = JSON.parse(await readFile(join(dir,"boards.json")));
const flop = book.boards[0];
for (const name of ["index.json","boards.json","BTN-summary.bin","BTN-BB-hands.bin",
                    flop.file,flop.runoutFile,book.feedback.file]) {
  const res = await fetch(base+release+"/"+name);
  assert.equal(res.status,200,name);
  assert.equal(res.headers.get("access-control-allow-origin"),"*");
  assert.match(res.headers.get("cache-control"),/immutable/);
  assert.equal(digest(Buffer.from(await res.arrayBuffer())),digest(await readFile(join(dir,name))),name);
}
assert.equal((await fetch(base+release+"/missing.bin")).status,404);
assert.equal((await fetch(base+release+"/index.json",{method:"HEAD"})).status,200);
console.log("Data Worker OK: preflop, board, runout and feedback bytes match", release);
