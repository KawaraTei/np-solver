import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {lookup,tools} from "../site/lookup.js";

// Pass a viewer export, e.g. node tests/chat-lookup.mjs .local/site
const dist=process.argv[2]||".local/sites/np-release/.sites-checkout/dist";
const read=async file=>{
  assert.match(file,/^data\/[a-zA-Z0-9.-]+\.(bin|json)$/);
  return new Response(await readFile(join(dist,file)));
};
const raw=async file=>JSON.parse(gunzipSync(await readFile(join(dist,"data",file))));
const call=(name,args,context)=>lookup(name,args,read,context);
for (const tool of tools) {
  assert(tool.strict && !tool.parameters.additionalProperties);
  assert.deepEqual(tool.parameters.required,Object.keys(tool.parameters.properties));
}

const pre={table:"basic",decision:"BTN-BB",stacks:[50,100],hand:"A7o"};
const base=await call("preflop",pre);
const detail=await call("preflop",{...pre,table:"detail",stacks:[100]});
const h=(await (await read("data/index.json")).json()).hands.indexOf("A7o");
for (const result of [base,detail]) {
  const rows=await raw(result.decision+"-hands.bin");
  for (const row of result.results) {
    const expected=rows.find(r=>r.stack===row.stackBB).actions.find(a=>a.move==="Call");
    const action=row.actions.find(a=>a.action==="コール");
    assert.equal(action.evBB,expected.ev[h]);
    assert.equal(action.handPct,+((expected.mix[h]*100).toFixed(5)));
  }
}
assert.equal(detail.sources[0].url,"/#100/BTN.SB.BB.joint-o-f/A7o");
const current={table:"current",decision:"current",stacks:[],hand:"current"};
assert.deepEqual(await call("preflop",current,{page:"preflop",hash:detail.sources[0].url.slice(1)}),detail);
const early=await call("preflop",{table:"detail",decision:"LJ",stacks:[100],hand:"55"});
assert.equal(early.results[0].actor,"LJ");
assert.equal(early.results[0].spot,"LJ のオープン");
assert.equal(early.sources[0].url,"/#100/UTG.field/55");
assert.deepEqual(await call("preflop",current,{page:"preflop",hash:early.sources[0].url.slice(1)}),early);
const respond=await call("preflop",{...pre,decision:"LJ-BB"});
assert(respond.results.every(row=>row.spot.startsWith("LJ ") && row.actor==="BB"));
assert((await call("preflop",{...pre,decision:"BTN-BB-no-such-decision"})).error);
assert((await call("preflop",{...pre,decision:"../../file"})).error);

const flops=await call("flops",{});
assert.equal(flops.rows.length,13);
const broadway=await call("board",{flop:"broadway",line:"X",hand:"J♠8♦"});
assert.equal(broadway.sources[0].url,"/boards.html#broadway/0/Js8d");
assert.equal(broadway.actions.find(a=>a.action==="ベット 125%").rangePct,
  flops.rows.find(b=>b.id==="broadway").cbByPotSizePct["125%"]);
const fixed=await call("board",{flop:"9hKh4s",line:"X-B125-C-X-X",hand:"Kc8c"});
assert.equal(fixed.board.join(""),"Kh9h4s6s2c");
assert(Number.isFinite(fixed.meanEvBB));
assert.deepEqual(await call("board",{flop:"current",line:"current",hand:"current"},
  {page:"boards",hash:fixed.sources[0].url.split(".html")[1]}),fixed);
assert((await call("board",{flop:"k-nine",line:"X-B50",hand:null})).error);
assert((await call("board",{flop:"k-nine",line:"X",hand:"KhQh"})).error);

const turn=await call("runout",{flop:"current",turn:"current",river:null,line:"current",hand:"current"},
  {page:"runouts",hash:"#k-nine/As?act=X",hand:"A5s"});
assert.equal(turn.actor,"BTN");
assert(turn.inRange && turn.actions.every(a=>Number.isFinite(a.evBB)));
const river=await call("runout",{flop:"k-nine",turn:"As",river:"2c",line:"",hand:null});
assert.deepEqual(river.lines.map(l=>l.turnLine),["X-X","X-B75-C"]);
assert.equal(river.sources[1].url,"/runouts.html#k-nine/As/2c/1");
assert(river.lines.every(l=>l.sizes.every(s=>s.bbVsBet?.foldPct>=0)));
console.log("Chat lookups OK: basic/detail, stacks, 13 flops, fixed river, turn and both runout paths.");
