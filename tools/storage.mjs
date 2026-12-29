// Describe the assets referenced by the active catalogues.
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { viewerBoards } from "./runout-library.mjs";
import { experiments } from "../viewer/board-horizon.js";

const [library="library", cache, site] = process.argv.slice(2);

function total(lengths) {
  const bytes = lengths.reduce((a,b)=>a+b,0);
  return {files:lengths.length, bytes, MiB:+(bytes/2**20).toFixed(2)};
}

// Catalogues refer to direct children. Recurse only for optional directory totals.
async function measure(folder, recursive=false) {
  const result = new Map();
  async function visit(path) {
    const entries = await readdir(join(folder,path),{withFileTypes:true});
    for (const entry of entries) {
      const name = join(path,entry.name);
      if (recursive && entry.isDirectory()) await visit(name);
      if (entry.isFile()) result.set(name,(await stat(join(folder,name))).size);
    }
  }
  await visit("");
  return result;
}

function split(folder, sizes, names) {
  const current = new Set(["index.json", ...names]);
  const bytes = name => {
    assert(sizes.has(name), "Missing regular file in " + folder + " / " + name);
    return sizes.get(name);
  };
  return {
    current:total([...current].map(bytes)),
    unlisted:total([...sizes.keys()].filter(k=>!current.has(k)).map(bytes))
  };
}

const data = join(library,"data");
const catalog = JSON.parse(await readFile(join(data,"index.json")));
const result = {
  strategies:catalog.entries.length,
  data:split(data,await measure(data),catalog.entries.map(e=>e.file))
};
const boards = await viewerBoards(library,catalog,true);
if (boards) {
  const folder = join(library,"boards");
  const sizes = await measure(folder);
  const {book,names} = boards;
  result.boards = {count:book.boards.length, ...split(folder,sizes,names)};
  const mode = experiments.find(m=>m.route==="cb");
  const paired = book.boards.filter(b=>b[mode.file]);
  const files = new Set([book[mode.profiles], book[mode.hands], ...paired.map(b=>b[mode.file])].filter(Boolean));
  result.boards.threeSizesIncluded = {count:paired.length, ...total([...files].map(k=>sizes.get(k)))};
  if (book.feedback) {
    const manifest=JSON.parse(await readFile(join(library,"feedback.json")));
    result.boards.feedbackIncluded={count:book.feedback.count,...total(manifest.files.map(k=>sizes.get(k)))};
  }
  if (boards.runouts) result.boards.runoutsIncluded = {
    count:book.boards.filter(b=>b.runoutFile).length,...total([...boards.runouts].map(k=>sizes.get(k)))
  };
}
if (cache) result.cache = total([...(await measure(cache,true)).values()]);
if (site) result.site = total([...(await measure(site,true)).values()]);
console.log(JSON.stringify(result,null,2));
