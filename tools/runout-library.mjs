import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {boardBytes,boardCatalog,boardFile} from "./board-catalog.mjs";
import {available,getStudy,getTurn,turnRows,riverRows,regularPath} from "../viewer/runout-data.js";
import {follow} from "../viewer/board-data.js";

function checkOpening(street,start,row) {
  const node=street.nodes[0];
  assert.equal(street.board.at(-1),row.card);
  assert.equal(street.pot,start.pot);
  assert.equal(street.stack,start.stack);
  assert.equal(street.reach,start.reach);
  const after=street.nodes[node.actions[0].next];
  for (const [s,choice] of [node,after].entries()) {
    assert.equal(choice.actor,s);
    assert.equal(choice.actions.length,row.actions[s].length);
    for (const [i,a] of choice.actions.entries())
      assert(Math.abs(a.frequency-row.actions[s][i])<=.00000051,"Opening frequency mismatch: "+street.board.join(""));
  }
}

// Keep the extra book separate from the original 3,965 street starts.
// A rebuild of the original book cannot silently point at an older solve.
export async function viewerBoards(library,catalog,strict) {
  const result=await boardCatalog(library,catalog,strict);
  const feedback=join(library,"feedback.json");
  if (result && existsSync(feedback)) {
    const study=JSON.parse(await readFile(feedback));
    if(study.source===result.book.source && study.config===result.book.config) {
      assert(study.version===1 && study.files.includes(study.file));
      for(const name of study.files) {
        assert(boardFile.test(name) && !result.names.has(name));
        result.names.add(name);
      }
      if(strict) {
        const report=JSON.parse(gunzipSync(await boardBytes(library,study.file)));
        assert.equal(report.source,study.source);
        assert.deepEqual([...report.boards.map(b=>b.file),study.file],study.files);
      }
      result.book.feedback={file:study.file,count:study.files.length-1};
    } else if(strict) throw Error("Rebuild the postflop feedback study for the current ranges.");
  }
  const path=join(library,"runouts.json");
  if (!result || !existsSync(path)) return result;
  const manifest=JSON.parse(await readFile(path));
  const {book,names}=result;
  const runouts=new Set();
  assert.equal(manifest.version,2,"Rebuild the runout study to include the turn action tables.");
  assert.equal(new Set(manifest.boards.map(b=>b.id)).size,manifest.boards.length);
  const read=async file=>JSON.parse(gunzipSync(await boardBytes(library,file)));
  for (const group of manifest.boards) {
    const b=book.boards.find(b=>b.id===group.id);
    if (!b || group.source!==b.file || manifest.config!==book.config || manifest.source!==book.source) {
      if (strict) throw Error("Rebuild the runout study for "+group.id+".");
      continue;
    }
    assert(group.files.includes(group.file) && group.files.length===50);
    assert.deepEqual(Object.keys(group.turnFiles).sort(),available(b.cards.slice(0,3)).sort());
    for (const file of [...group.files,...Object.values(group.turnFiles)]) {
      assert(boardFile.test(file) && !names.has(file));
      names.add(file);
      runouts.add(file);
    }
    b.runoutFile=group.file;
    b.runoutBetPath=group.betPath;
    b.turnFiles=group.turnFiles;
    if (!strict) continue;
    const index=await getStudy(b,read);
    for (const row of turnRows(index)) {
      assert(group.files.includes(row.file));
      const turn=await getTurn(index,row.card,read);
      const street=await read(group.turnFiles[row.card]);
      assert.equal(street.source,row.file);
      assert.deepEqual(street.board,turn.board);
      checkOpening(street,index.start,row);
      if (row.card===b.cards[3]) {
        // The canonical turn also appears in the ordinary viewer. All
        // decisions, including rare responses, must decode identically.
        assert.equal(regularPath(index,turn,1),group.betPath);
        const {street:ordinary}=await follow(b,[...index.path].map(Number),read);
        checkOpening(ordinary,index.start,row);
        assert.deepEqual(street.ranges,ordinary.ranges);
        assert.deepEqual(street.nodes,ordinary.nodes.map(({opponent,...node})=>node));
        for (const [i,line] of turn.lines.entries()) {
          const path=regularPath(index,turn,i);
          const river=await follow(b,[...path].map(Number),read);
          checkOpening(river.street,line,line.rivers.find(r=>r.card===b.cards[4]));
        }
      }
      assert(turn.lines[0].size===null && turn.lines[1].size!==null);
      riverRows(turn);
    }
  }
  return {...result,runouts};
}
