// Package the local solver without the Hold'em library or a web server.
import {build} from "esbuild";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";

const source=name=>fileURLToPath(new URL("../viewer/"+name,import.meta.url));
const bundle=async name=>(await build({entryPoints:[source(name)],bundle:true,format:"iife",
  write:false,minify:true,target:"es2023",charset:"utf8"})).outputFiles[0].text;
const target=resolve(process.argv[2]??"artifacts/27td/27TD.html");
assert(target.toLowerCase().endsWith(".html"),"Specify a new HTML file");
const icon="data:image/svg+xml;base64,"+(await readFile(source("mark.svg"))).toString("base64");
let page=(await readFile(source("27td.html"),"utf8")).replaceAll("./mark.svg",icon)
  .replace('<a class="brand" href="./">','<span class="brand">').replace('NP Solver</a>','NP Solver</span>');
for (const [link,name] of page.matchAll(/<link rel="stylesheet" href="\.\/([^"]+)">/g)) {
  const css=await bundle(name);
  page=page.replace(link,()=>"<style>"+css+"</style>");
}
const worker=await bundle("td-worker.js"), ui=await bundle("27td.js");
page=page.replace('<script type="module" src="./27td.js"></script>',()=>
  '<script type="text/plain" id="td-engine">'+worker+'</script><script type="module">'+ui+'</script>');
assert(page.includes('id="td-engine"') && !/(?:src|href)="\.\//.test(page));
await mkdir(dirname(target),{recursive:true});
await writeFile(target,page,{flag:"wx"});
console.log(target,Buffer.byteLength(page),"bytes");
