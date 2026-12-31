// Site-only overlay. Keep the offline viewer export usable without sign-in or a server.
import { build } from "esbuild";
import { readFile, writeFile, readdir, copyFile, mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = fileURLToPath(new URL(".", import.meta.url));
if (!process.argv[2]) throw Error("Specify an existing Sites checkout with the viewer export in dist/client.");
const root = await realpath(resolve(process.argv[2]));
const dist = join(root,"dist"), client = join(dist,"client");
const manifest = join(root,".openai","hosting.json");
const config = JSON.parse(await readFile(manifest,"utf8"));
assert(config.project_id && (!config.d1 || config.d1 === "DB"));
assert.equal(await realpath(client),client);
const assets = await readdir(client);
assert(!assets.includes("data"), "Keep exported data outside dist/client");
const origin = (await readFile(join(root,"data-origin.txt"),"utf8")).trim();
assert(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) ||
  /^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Expected a workers.dev origin or local preview");
const pages = assets.filter(file => file.endsWith(".html"));
assert(pages.includes("index.html"));
assert(!assets.some(file => /^(27td\.|td-|game-switch\.js$)/.test(file)),
  "Export the Hold'em viewer with --holdem-only. Triple Draw has its own Site.");
const compile = (entry, outfile, chat = false) => build({
  entryPoints:[join(here,entry)],outfile,bundle:true,format:chat ? "iife" : "esm",
  define:{NP_DATA_ORIGIN:JSON.stringify(origin)},external:chat ? ["./data-source.js"] : [],
  target:"es2022", loader:{".html":"text",".css":"text"},legalComments:"inline",charset:"utf8"
});
await compile("worker.js", join(dist,"server","index.js"));
await compile("../viewer/chat.js",join(client,"np-chat.js"),true);
await compile("../viewer/data-source.js",join(client,"data-source.js"));
for (const name of ["strategy.js","board-data.js"]) {
  await copyFile(join(here,"../viewer",name),join(client,name));
}
for (const file of pages) {
  const path = join(client,file);
  const html = await readFile(path,"utf8");
  if (html.includes('src="./np-chat.js"')) continue;
  assert(html.includes("</head>"));
  await writeFile(path,html.replace("</head>",'  <script defer src="./np-chat.js"></script>\n</head>'));
}
delete config.static;
config.d1 = "DB";
await mkdir(join(root,"drizzle"),{recursive:true});
for (const file of await readdir(join(here,"drizzle"))) {
  await copyFile(join(here,"drizzle",file),join(root,"drizzle",file));
}
await mkdir(join(dist,".openai"),{recursive:true});
for (const path of [manifest,join(dist,".openai","hosting.json")]) {
  await writeFile(path,JSON.stringify(config,null,2)+"\n");
}
console.log("Built Worker, chat and D1 migrations for",pages.join(", "));
