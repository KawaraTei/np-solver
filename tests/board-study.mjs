import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { cards, combos, clashes, blocks, strength } from "../viewer/river-cards.js";
import { features, groupLabel, reactions, blockedHands, matchup, analyze, groups, compareRaises } from "../viewer/board-study.js";
import { follow } from "../viewer/board-data.js";

const near=(a,b,epsilon=1e-10)=>assert(Math.abs(a-b)<=epsilon,a+" vs "+b);
const hand=name=>combos.find(c=>c.name===name);
const asBoard=names=>names.match(/../g).map(c=>cards.indexOf(c));
const feature=(board,name)=>features(asBoard(board),hand(name));
assert.equal(feature("As7d2c","Ah5h").made,"トップペア");
assert.equal(feature("As7d2c","7h7c").made,"セット");
assert.equal(feature("As7d2c","4s3s").draw,"ガットショット");
assert.deepEqual(feature("As7d2c","4s3s").tags,["ガットショット（5）","バックドアFD"]);
assert.equal(feature("Kh9h4s","AhJh").draw,"ナッツFD");
assert.equal(feature("Kh9h4s","AsJs").draw,"両バックドア");
assert.equal(groupLabel("draw",feature("QhQs4d","JsTs").draw),"ダブルバックドア");
assert.equal(groupLabel("draw",feature("QhQs4d","JcTc").draw),"バックドアSD");
assert.equal(feature("7s6s5d","As8s").draw,"コンボドロー");
assert.equal(feature("7s6s5d","Js8h").draw,"オープンエンド");
assert.equal(feature("8s6d4c","Th7s").draw,"ダブルガット");
assert.equal(feature("QsQh4d","QdJd").made,"トリップス");
assert.equal(feature("QsQh4d","Ah9s").made,"ボードのペアのみ");
assert.equal(feature("4s5c6d7c","AsKs").draw,"該当なし");
assert.equal(feature("4s5c6d7c8h","AsKs").made,"ボードと同じ5枚");
assert.equal(feature("4s5c6d7c8h","As9s").made,"ストレート");

const rivals=[{combo:hand("AsKs"),weight:3,fold:0},{combo:hand("AhKh"),weight:2,fold:.5},
  {combo:hand("JhTh"),weight:5,fold:1}];
const vs=reactions(rivals,(_,other)=>other.name==="AsKs"?-1:1);
const hero=hand("As3s");
const result=vs(hero);
near(result.baseline,.6);
near(result.fold,6/7);
near(result.equity,1);
near(result.keptRemoved,.75);
near(result.foldRemoved,0);
near(vs(hand("JsTh")).equity,.25);
assert.equal(vs(hand("AsAh")).equity,null);
assert.deepEqual(blockedHands(rivals,hero),[{name:"AKs",weight:.75}]);
assert.deepEqual(blockedHands(rivals,hero,true),[]);

const [folder]=process.argv.slice(2);
if (folder) {
  const data=join(folder,"boards");
  const book=JSON.parse(await readFile(join(data,"index.json")));
  const read=async name=>JSON.parse(gunzipSync(await readFile(join(data,name))));
  const example=book.boards[0], counts=await read(example.equityFile);
  for (const line of ["01","000","00001"]) {
    const {street,node}=await follow(example,Array.from(line,Number),read);
    const board=street.board.map(c=>cards.indexOf(c));
    const difference=matchup(board,counts,node.actor);
    const i=node.actions.findIndex(a=>a.move==="Bet" || a.move==="Raise");
    const view=analyze(street,node,i,counts);
    near(view.total,node.actions[i].frequency,.00015);
    const fold=view.rows.reduce((s,r)=>s+r.chosen*r.fold,0)/view.total;
    near(fold,street.nodes[view.action.next].actions[0].frequency,.0002);
    near(groups(view,"made").reduce((s,g)=>s+g.share,0),1);
    near(groups(view,"draw",true).reduce((s,g)=>s+g.share,0),view.lowShare);
    if (line==="01") {
      const views=[view,analyze(street,node,i+1,counts)];
      const pairs=compareRaises(views,"draw");
      for (const [k,v] of views.entries()) {
        near(pairs.reduce((s,g)=>s+g.rate[k]*g.weight,0),v.total);
        near(pairs.reduce((s,g)=>s+g.share[k],0),1);
      }
      assert(pairs.every(g=>g.pairs.every(p=>p.rows.every(r=>r.combo===p.combo))));
      assert.throws(()=>compareRaises(views,"blocker"));
    }
    // Count all remaining boards independently of the native evaluator.
    const h=view.rows[0].combo;
    const v=view.rivals.find(r=>r.weight>0 && !clashes(r.combo,h)).combo;
    const free=cards.map((_,i)=>i).filter(i=>!board.includes(i) && ![h.a,h.b,v.a,v.b].includes(i));
    const extra=board.length===3 ? combos.filter(c=>!blocks(c,board) && !clashes(c,h) && !clashes(c,v)).map(c=>[c.a,c.b])
      : board.length===4 ? free.map(c=>[c]) : [[]];
    assert.equal(extra.length,[990,44,1][board.length-3]);
    let signed=0;
    for (const rest of extra) {
      const complete=[...board,...rest];
      signed+=Math.sign(strength(complete,h)-strength(complete,v));
    }
    near(difference(h,v),signed/extra.length);
    near(matchup(board,counts,1-node.actor)(v,h),-signed/extra.length);
  }
}
console.log("Hand categories, blockers and continuation equity OK"+(folder?" (packed streets verified)":""));
