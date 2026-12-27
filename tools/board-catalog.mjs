import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { groupKey } from "../viewer/strategy.js";
import { experiments } from "../viewer/board-horizon.js";
import spec from "../viewer/boards-btn-bb.json" with { type: "json" };

export const boardFile = /^b-[0-9a-f]{24}\.bin$/;
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const filename = bytes => "b-" + digest(bytes).slice(0,24) + ".bin";
// Wall time is useful in performance reports, but cannot change the play.
// Retain all checkpoints, full packed rows, EVs, betting menus and ranges.
export function guideKey(book,board,study) {
  return digest(JSON.stringify([book.rake,book.cap,board.equityFile,study],
    (key,value)=>key==="seconds"?undefined:value)).slice(0,24);
}
export const boardSource = (catalog,book) => catalog.entries.find(e =>
  e.stack===book.stack && groupKey(e)===book.opening && e.opener==="BTN" && e.caller==="SB" && e.solveOpen);

export function horizonMenus(sizes) {
  const {bets,raisePot}=spec.menu;
  return {
    menu:{bets:[],raisePot,jam:false,flop:{lead:[],cbet:sizes?bets:[bets[0]],jam:false}},
    later:{bets:[bets[1]],raisePot:[],jam:false}
  };
}

export async function boardCatalog(library, catalog, strict) {
  const path = join(library,"boards","index.json");
  if (!existsSync(path)) return;
  const {files, ...book} = JSON.parse(await readFile(path));
  if (book.source!==boardSource(catalog,book)?.digest || book.rake!==catalog.rake || book.cap!==catalog.cap ||
      book.config !== digest(JSON.stringify(spec))) {
    if (strict) throw Error("Stale postflop book. Rebuild it from the current BTN / BB library and board menu.");
    return;
  }
  assert(book.version===1 && book.boards.length>0);
  const names = new Set(files);
  assert.equal(names.size,files.length);
  assert(files.every(file=>boardFile.test(file)));
  if (book.costFile) {
    assert(names.has(book.costFile));
    for (const [id,file] of Object.entries(book.costHands))
      assert(book.boards.some(b=>b.id===id) && names.has(file));
  }
  for (const mode of experiments) {
    if (book[mode.profiles]) assert(names.has(book[mode.profiles]));
    if (book[mode.hands]) assert(names.has(book[mode.hands]));
  }
  for (const e of book.boards) {
    const b = spec.boards.find(b=>b.id===e.id);
    assert(names.has(e.file) && names.has(e.equityFile) && b && e.type===b.type);
    for (const mode of experiments) if (e[mode.file]) assert(names.has(e[mode.file]));
    if (strict && e.guideKey) {
      const study=JSON.parse(gunzipSync(await boardBytes(library,e.cbFile)));
      assert.equal(guideKey(book,e,study),e.guideKey,"Stale guide for "+e.id);
    }
    assert.deepEqual(e.cards,b.cards);
  }
  return {book, names};
}

export async function boardBytes(library,name) {
  assert(boardFile.test(name));
  const bytes = await readFile(join(library,"boards",name));
  assert.equal(filename(bytes),name,"Corrupt board data");
  return bytes;
}
