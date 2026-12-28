import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {cardTypes,representatives,averages,relatedHands,relatedActions} from "../viewer/runout-types.js";
import {getStudy,getTurn,riverRows,turnRows,studyRanges,studyRiverInput} from "../viewer/runout-data.js";
import {solveRiver} from "../viewer/river-solver.js";
import {strongGroups} from "../viewer/runout-report.js";
import {cards,combos,parseRange,clashes,strength,blocks} from "../viewer/river-cards.js";
import {nodeRanges,decodeRows,follow} from "../viewer/board-data.js";
import {rangeEquity,atPercentile,handEquity,distribution} from "../viewer/range-equity.js";
import {turnPlan} from "../tools/runout-plan.mjs";
import {boardBytes} from "../tools/board-catalog.mjs";

const near=(a,b,t=1e-9)=>assert(Math.abs(a-b)<t,a+" vs "+b);
const tags=(s,card)=>cardTypes(s.split(" "),card).flags;
assert.deepEqual(tags("7s 6s 5d","2c"),["brick"]);
assert.deepEqual(tags("7s 6s 5d","8s"),["over","flush","straight"]);
assert.deepEqual(tags("Kh 9h 4s","4h"),["flush","pair"]);
assert.deepEqual(tags("Kh 9h 4s","As"),["over","draw"]);
assert.deepEqual(tags("As 7d 2c","4h"),["straight"]);
assert.deepEqual(tags("As 7d 2c 9h","Kd"),["high"]);
assert.deepEqual(tags("Js 8s 3s 6d","Ks"),["over","flush"]);
const spades=["Js","8s","3s","As","6s"];
const face={card:"6s",...cardTypes(spades.slice(0,-1),"6s")};
const sample=names=>({rows:names.map(name=>({combo:combos.find(c=>c.name===name),weight:1/names.length}))});
const holdings=relatedHands(spades,face,[sample(["Ks4s","2s2c"]),sample(["9s3h"])]);
assert.deepEqual(holdings.find(row=>row[0]==="3♠より高い♠"),["3♠より高い♠",.5,1]);
assert.deepEqual(holdings.find(row=>row[0]==="K♠持ち"),["K♠持ち",.5,0]);
const jRiver=["Kh","9h","4s","6s","Jc"];
const jRow={card:"Jc",...cardTypes(jRiver.slice(0,4),"Jc")};
const checks=sample(["QhTh","QsTc","AsAh"]).rows.map((r,i)=>({
  ...r,weight:[.1,.4,.5][i],mix:i===1?[.5,.5]:[1,0]
}));
const qt=relatedActions(jRiver,jRow,checks).get("QT");
near(qt.share,.5);near(qt.mix[0],.6);near(qt.mix[1],.4);
const run=["7s","6s","5d","4h","3d"];
const runRow={card:"3d",...cardTypes(run.slice(0,4),"3d")};
assert.deepEqual(relatedHands(run,runRow,[sample(["9s8c","Ah8h"])]),[["8持ち",1],["98",.5]]);
const wheel=["As","2h","3s","4c","5c"];
assert.deepEqual(relatedHands(wheel,{card:"5c",...cardTypes(wheel.slice(0,4),"5c")},[sample(["7s6c"])]),
  [["6持ち",1],["76",1]]);
assert(cardTypes(["5s","4h","Kd"],"3c").straightRanks.includes("A2"));
assert.throws(()=>tags("As 7d 2c","As"));
assert.equal(turnPlan().length,13*49);
const bucket=distribution([{combo:combos[0],weight:19,equity:.45},{combo:combos[1],weight:1,equity:.85}]);
near(bucket.top,.65); near(bucket.strong,.05); near(atPercentile(bucket,.91).equity,.45);
const fixture=[{flags:["flush","over"],eq:.5,lead:.6,bet:.6,chance:.3},
  {flags:["flush"],eq:.55,lead:.6,bet:.6,chance:.7}];
assert.equal(representatives(fixture).find(group=>group.key==="flush").choice,fixture[1]);
near(averages([{chance:.25,lead:1,bet:0},{chance:.75,lead:.5,bet:.8}])[2],.8);

const tied=rangeEquity(["As","Ks","Qs","Js","Ts"],[parseRange("2h3d"),parseRange("5h6d")]);
near(tied.seats[1].top,.5);near(tied.seats[0].mean,.5);

// A separate, direct enumeration of legal deals including ties. An opponent
// blocked by one hand must lend no mass to it even with a large weight.
const ranges=[parseRange("AhJh:0.4 AdJd 6s6c:0.5"),parseRange("AhAd 8d7d:0.3 2c2s:0.7")];
const board=["Kh","9h","4s","6s"],indices=board.map(c=>cards.indexOf(c));
const sweep=rangeEquity(board,ranges);
let mass=0,win=0;
for (const a of combos.filter(c=>ranges[0][c.id])) {
  let m=0,w=0;
  for (const b of combos.filter(c=>ranges[1][c.id] && !clashes(a,c))) {
    for (let i=0;i<cards.length;i++) {
      const final=[...indices,i];
      if (indices.includes(i) || blocks(a,final) || blocks(b,final)) continue;
      const p=ranges[0][a.id]*ranges[1][b.id]/44;
      m+=p;
      w+=p*(1+Math.sign(strength(final,a)-strength(final,b)))/2;
    }
  }
  if (m) near(handEquity(sweep.seats[0],a.name).equity,w/m);
  mass+=m;win+=w;
}
near(sweep.joint,mass);near(sweep.seats[0].mean,win/mass);
const library=process.argv[2];
if (library) {
  const book=JSON.parse(await readFile(join(library,"boards","index.json")));
  const b=book.boards.find(b=>b.id==="k-nine");
  const read=async file=>JSON.parse(gunzipSync(await boardBytes(library,file)));
  const counts=await read(b.equityFile);
  for (const path of ["","0","03","031","03102","031021"]) {
    const {street,node}=await follow(b,[...path].map(Number),read);
    const input=nodeRanges(street,node);
    const {seats}=rangeEquity(street.board,input,counts);
    const rows=decodeRows(street,node);
    const weights=new Map(seats[node.actor].rows.map(r=>[r.combo.id,r.weight]));
    const diff=rows.reduce((sum,r)=>sum+Math.abs((weights.get(r.combo.id)??0)-r.weight),0);
    assert(diff<.0005,path+" joint mass error "+diff);
    if (street.board.length===4) {
      const raw=rangeEquity(street.board,input);
      for (const s of [0,1]) {
        near(raw.seats[s].mean,seats[s].mean);
        near(raw.seats[s].top,seats[s].top);
      }
    }
  }
  if (existsSync(join(library,"runouts.json"))) {
    const refs=JSON.parse(await readFile(join(library,"runouts.json")));
    const group=refs.boards.find(g=>g.id===b.id);
    if (group) {
      const index=await getStudy({...b,runoutFile:group.file},read);
      const turn=await getTurn(index,b.cards[3],read);
      assert.equal(turnRows(index).length,49);
      assert.equal(riverRows(turn).length,48);
      const final=riverRows(turn).find(r=>r.card===b.cards[4]);
      const profiles=turn.lines.map(l=>rangeEquity(b.cards,studyRanges(l)));
      const groups=strongGroups([b.cards,b.cards],profiles.map(p=>p.seats[1]));
      for (const [i,point] of [final,final.other].entries()) {
        const seat=profiles[i].seats[1];
        near(seat.mean,point.eq,1e-6);
        near(seat.strong,groups.reduce((sum,g)=>sum+g[i+1],0));
        // Drive the independent JS tree from the exact ranges sent to the
        // editable river page. Both turn paths must reproduce the C# rates.
        const input=studyRiverInput(book,index,turn,final.card,i);
        const solved=solveRiver({...input,target:0,iterations:point.steps});
        for (const [s,actions] of point.actions.entries()) {
          const node=solved.nodes[s];
          assert.equal(node.actor,s);
          for (const [j,x] of actions.entries()) near(node.actions[j].frequency,x,5e-5);
        }
      }
      console.log("Packed turn and both editable river lines match independent equity and strategy calculations.");
    }
  }
}
console.log("Runout classes, weighted tail, card removal, ties and equity"+(library?" on published decisions":"")+" passed.");
