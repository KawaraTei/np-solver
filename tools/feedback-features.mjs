// Use the same hand and draw categories the action viewer displays.
import { readFile,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cards,combos,blocks } from "../viewer/river-cards.js";
import { features } from "../viewer/board-study.js";

const [root]=process.argv.slice(2);
if(!root) throw Error("node tools/feedback-features.mjs <folder>");
const {source,boards}=JSON.parse(await readFile(join(root,"deep.json")));
const made=[],draw=[];
function key(list,name) {
  if (!list.includes(name)) list.push(name);
  return list.indexOf(name);
}
const rows={};
for (const board of boards) {
  const indices=board.cards.map(c=>cards.indexOf(c));
  const data=Buffer.alloc(2*combos.length,255);
  for(const c of combos) {
    if(blocks(c,indices)) continue;
    const hand=features(indices,c);
    data[2*c.id]=key(made,hand.made);
    data[2*c.id+1]=key(draw,hand.draw);
  }
  rows[board.id]=data.toString("base64");
}
await writeFile(join(root,"features.json"),JSON.stringify({source,made,draw,rows}));
console.log(boards.length,"flops",made.length,"hands",draw.length,"draws");
