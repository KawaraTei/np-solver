import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {boardBytes,boardCatalog,boardFile} from "./board-catalog.mjs";
import {getStudy,getTurn,turnRows,riverRows,regularPath} from "../viewer/runout-data.js";
import {follow} from "../viewer/board-data.js";

// The ordinary viewer and the study share one canonical turn and two
// river decisions. Check those links against the actual packed actions.
async function checkBranch(b,path,start,row,read) {
  const {street,node}=await follow(b,[...path].map(Number),read);
  assert.equal(street.board.at(-1),row.card);
  assert.equal(street.pot,start.pot);
  assert.equal(street.stack,start.stack);
  assert.equal(street.reach,start.reach);
  const after=street.nodes[node.actions[0].next];
  for (const [s,choice] of [node,after].entries()) {
    assert.equal(choice.actor,s);
    assert.equal(choice.actions.length,row.actions[s].length);
    for (const [i,a] of choice.actions.entries())
      assert(Math.abs(a.frequency-row.actions[s][i])<=.00000051,"Ordinary frequency mismatch: "+b.id+" "+path);
  }
}

// Keep the extra book separate from the original 3,965 street starts.
// A rebuild of the original book cannot silently point at an older solve.
export async function viewerBoards(library,catalog,strict) {
  const result=await boardCatalog(library,catalog,strict);
  const path=join(library,"runouts.json");
  if (!result || !existsSync(path)) return result;
  const manifest=JSON.parse(await readFile(path));
  const {book,names}=result;
  const runouts=new Set();
  assert.equal(manifest.version,1);
  assert.equal(new Set(manifest.boards.map(b=>b.id)).size,manifest.boards.length);
  const read=async file=>JSON.parse(gunzipSync(await boardBytes(library,file)));
  for (const group of manifest.boards) {
    const b=book.boards.find(b=>b.id===group.id);
    if (!b || group.source!==b.file || manifest.config!==book.config || manifest.source!==book.source) {
      if (strict) throw Error("Rebuild the runout study for "+group.id+".");
      continue;
    }
    assert(group.files.includes(group.file) && group.files.length===50);
    for (const file of group.files) {
      assert(boardFile.test(file) && !names.has(file));
      names.add(file);
      runouts.add(file);
    }
    b.runoutFile=group.file;
    b.runoutBetPath=group.betPath;
    if (!strict) continue;
    const index=await getStudy(b,read);
    for (const row of turnRows(index)) {
      assert(group.files.includes(row.file));
      const turn=await getTurn(index,row.card,read);
      if (row.card===b.cards[3]) {
        assert.equal(regularPath(index,turn,1),group.betPath);
        await checkBranch(b,index.path,index.start,row,read);
        for (const [i,line] of turn.lines.entries())
          await checkBranch(b,regularPath(index,turn,i),line,line.rivers.find(r=>r.card===b.cards[4]),read);
      }
      assert(turn.lines[0].size===null && turn.lines[1].size!==null);
      riverRows(turn);
    }
  }
  return {...result,runouts};
}
