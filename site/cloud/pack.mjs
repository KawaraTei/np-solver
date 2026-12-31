import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdir, readdir, readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Use the exported bytes as-is, including the viewer's gzip and NPT1 encoding.
// Split by stable file-name prefixes so edits don't shift every following pack.
export async function pack(data, output) {
  const index = {packs:[],files:{}};
  const groups = new Map();
  for (const item of await readdir(data,{withFileTypes:true})) {
    const name = item.name;
    assert(item.isFile() && /^(?:b-[a-f0-9]{24}\.bin|ranges-[a-f0-9]{20}\.bin|[A-Za-z0-9.-]+-(?:summary|hands)\.bin|[A-Z]+-sizes\.json|(?:index|boards)\.json)$/.test(name),
      "Unexpected public data file: " + name);
    const group = name.startsWith("b-") ? name.slice(0,3) : name.endsWith(".json") ? "json" : name.split(/[.-]/)[0];
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(name);
  }
  await mkdir(join(output,"packs"),{recursive:true});
  await mkdir(join(output,"releases"),{recursive:true});
  let total = 0;
  for (const group of [...groups.keys()].sort()) {
    let chunks = [], offset = 0;
    async function flush() {
      const bytes = Buffer.concat(chunks);
      const key = digest(bytes);
      await writeFile(join(output,"packs",key),bytes);
      index.packs.push(key);
      total += offset;
      chunks = [];
      offset = 0;
    }
    for (const name of groups.get(group).sort()) {
      const bytes = await readFile(join(data,name));
      assert(bytes.length && bytes.length <= 24*1024**2, name);
      if (offset + bytes.length > 24*1024**2) await flush();
      index.files[name] = [index.packs.length,offset,bytes.length];
      chunks.push(bytes);
      offset += bytes.length;
    }
    await flush();
  }
  assert(index.files["index.json"] && index.files["boards.json"], "Missing viewer indexes");
  const bytes = Buffer.from(JSON.stringify(index));
  const release = digest(bytes).slice(0,32);
  await writeFile(join(output,"releases",release+".json"),bytes);
  return {release,files:Object.keys(index.files).length,packs:index.packs.length,total};
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [data,output] = process.argv.slice(2);
  assert(data && output, "Specify the exported data folder and pack directory");
  console.log(await pack(data,output));
}
