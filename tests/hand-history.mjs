import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import boards from "../viewer/boards-btn-bb.json" with { type:"json" };
import { readHands } from "../viewer/hand-history.js";
import { closestBoards, mapCards } from "../viewer/history-match.js";
import { decisions, preflopDifference } from "../viewer/history-line.js";

// Synthetic six-max table. Mixed order, a global suit permutation, fractional
// chip sizes and the last fold all have to survive a round trip through the UI.
const sample=`PokerStars Hand #880001: Hold'em No Limit ($0.25/$0.50 USD) - 2026/01/01
Table 'Test' 6-max Seat #4 is the button
Seat 4: Sunny Day ($50 in chips)
Seat 5: Small ($50 in chips)
Seat 6: Big ($51 in chips)
Small: posts small blind $0.25
Big: posts big blind $0.50
*** HOLE CARDS ***
Dealt to Sunny Day [Ac Jc]
Sunny Day: raises $0.75 to $1.25
Small: folds
Big: calls $0.75
*** FLOP *** [4d Kc 9c]
Big: checks
Sunny Day: bets $0.91
Big: calls $0.91
*** TURN *** [4d Kc 9c] [6d]
Big: checks
Sunny Day: checks
*** RIVER *** [4d Kc 9c 6d] [2h]
Big: checks
Sunny Day: bets $3.43
Big: folds
*** SUMMARY ***
Total pot $4.57
Board [4d Kc 9c 6d 2h]`;
const parse=text=>readHands(text).hands[0];
const best=(h,book=boards)=>closestBoards(book.boards,h.board)[0];
const hand=parse(sample);
assert.equal(hand.hero,1);
assert.equal(hand.open,2.5);
assert.equal(hand.stack,100);
assert.equal(JSON.stringify(hand).includes("Sunny Day"),false);
assert.equal(best(hand).length,5);
assert.equal(best(hand).example.id,"k-nine");
assert.deepEqual(mapCards(hand.hole,best(hand).map),["Ah","Jh"]);
const batch=readHands([sample.split("*** FLOP")[0],sample,sample.replace("Stars Hand","Stars Zoom Hand")].join("\n").replaceAll("\n","\r\n"));
assert.deepEqual(batch.hands.map(h=>h.number),[2,3]);
assert.equal(batch.skipped.length,1);
assert.equal(best(parse("9♥ 4♠ K♥")).same,true);
assert.equal(best(parse("Board [4c 9s Kd]")).example.id,"k-rainbow");
assert.equal(best(parse("4c 9d Kc")).length,0);
assert.equal(best(parse("10♦ 8♦ 3♦")).example.id,"monotone");
assert.equal(best(parse("3h 3s 8h")).example.id,"low-pair");
assert.equal(best(parse("Ac5s4s")).example.id,"a-two-tone");
assert.equal(best(parse("7d6c5s")).example.id,"low-straight");
assert.throws(()=>parse(sample.replace("Ac Jc","4d Jc")),/重複/);
assert.throws(()=>parse(sample.replace("TURN *** [4d","TURN *** [3d")),/一致/);
assert.throws(()=>parse("Dealt to X [As Ks]\nX: shows [Jc Jh]"),/フロップ/);
assert.throws(()=>parse("*** FIRST FLOP *** [As 7d 2c]"),/複数/);
const three=parse(sample.replace("Small: folds","Small: raises $4.00 to $5.25"));
assert.match(three.unsupported,/3ベット/);
assert.match(parse(sample.replace("Small: folds","")).unsupported,/手順/);
assert.match(preflopDifference(parse(sample.replace("$50 in chips","$30 in chips")),boards),/60bb/);

const [folder]=process.argv.slice(2);
if (folder) {
  const dir=join(folder,"boards");
  const book=JSON.parse(await readFile(join(dir,"index.json")));
  const cache=new Map();
  const read=async name=>{
    if (!cache.has(name)) cache.set(name,JSON.parse(gunzipSync(await readFile(join(dir,name)))));
    return cache.get(name);
  };
  const trace=h=>decisions(h,best(h,book),book,read);
  const complete=await trace(hand);
  assert.equal(complete.rows.length,8);
  assert.deepEqual(complete.rows.map(r=>r.path.join("")),["","0","01","011","0110","01100","011000","0110002"]);
  assert.equal(complete.rows[1].pick,"AhJh");
  assert.equal(complete.rows.at(-1).actual,"フォールド");
  const missing=await trace(parse(sample.replace("bets $0.91","bets $1.38")));
  assert.equal(missing.rows.length,2);
  assert.match(missing.stop,/2\.76bb/);
  const turn=await trace(parse(sample.replaceAll("6d","7d")));
  assert.equal(turn.rows.length,3);
  assert.match(turn.stop,/ターン/);
  const nearby=await trace(parse(sample.replaceAll("4d","5d")));
  assert(!nearby.rows.some(r=>r.pick||r.depth>0));
  assert.equal((await trace(three)).rows.length,0);
  const raised=await trace(parse(sample.split("Big: calls $0.91")[0]+"Big: raises $2.29 to $3.20\nSunny Day: folds"));
  assert.equal(raised.rows[2].size,"R50%・6.39bb");
  assert.equal(raised.rows.at(-1).path.join(""),"012");
}
console.log("OK PokerStars hand import"+(folder?" and published decision paths":""));
