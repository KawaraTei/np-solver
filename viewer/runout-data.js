import {cards,combos,blocks,formatRange} from "./river-cards.js";
import {RiverChance} from "./river-solver.js";
import {loadGroup,players} from "./board-data.js";
import {bb} from "./strategy.js";
import {cardTypes} from "./runout-types.js";

function buffer(text) {
  const bytes=Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  return new DataView(bytes.buffer);
}

// Each record stores a physical combo and its reach before dealing the new
// card. Keep the exact double so an individual river can be solved again.
export function studyRanges(start) {
  return start.ranges.map(text=>{
    const data=buffer(text);
    const range=new Float64Array(combos.length);
    for (let j=0;j<data.byteLength;j+=10) range[data.getUint16(j,true)]=data.getFloat64(j+2,true);
    return range;
  });
}

export function turnMix(turn,seat) {
  const bytes=buffer(turn.mixes[seat]),count=turn.sizes.length;
  const result=new Map();
  for (let j=0;j<bytes.byteLength;j+=2*(1+count)) {
    const bets=turn.sizes.map((_,i)=>bytes.getUint16(j+2*i+2,true)/65535);
    result.set(bytes.getUint16(j,true),[Math.max(0,1-bets.reduce((a,b)=>a+b,0)),...bets]);
  }
  return result;
}

export function available(board) {
  return cards.filter(c=>!board.includes(c));
}

export function dealRows(board,rows,other) {
  const rest=available(board);
  if (rows.length!==rest.length || other && rows.length!==other.length)
    throw Error("カード別の比較がそろっていません。");
  return rows.map((r,i)=>{
    if (r.card!==rest[i] || other && r.card!==other[i].card)
      throw Error("比較するカードが一致しません。");
    return {...r,...cardTypes(board,r.card),other:other?.[i]};
  });
}

export function turnRows(index) { return dealRows(index.flop,index.turns); }
export function riverRows(turn) { return dealRows(turn.board,turn.lines[0].rivers,turn.lines[1].rivers); }

// The ordinary book contains one fixed fourth and fifth card, with the
// full action tree. Only take this path when the corresponding cards match.
export function regularPath(index,turn,path) {
  const size=turn.lines[path].size;
  const move=turn.sizes.indexOf(size);
  if (size!=null && move<0) throw Error("ターンのベット額が一致しません。");
  return index.path+(size==null?"00":"0"+(move+1)+"1");
}

export function lineLabel({size}) {
  return size==null?"X-X":"X-B"+size+"-C";
}

export function lineDescription({size}) {
  return size==null?"BBチェック、BTNチェック":"BBチェック、BTN "+size+"%ベット、BBコール";
}

export async function getStudy(example,read=loadGroup) {
  if (!example?.runoutFile) throw Error("このフロップの比較は未収録です。");
  const index=await read(example.runoutFile);
  if (index.id!==example.id || index.source!==example.file || index.version!==1 ||
      index.flop.join("")!==example.cards.slice(0,3).join("")) throw Error("フロップの計算条件が一致しません。");
  return index;
}

export async function getTurn(index,card,read=loadGroup) {
  const item=index.turns.find(t=>t.card===card);
  if (!item) throw Error("ターンのカードを確認してください。");
  const turn=await read(item.file);
  if (turn.source!==index.source || turn.board.join("")!==index.flop.join("")+card)
    throw Error("異なるターンのデータです。");
  return turn;
}

// Action groups and re-solves use the same cut after removal as BoardRange.
// The comparison charts use the untrimmed prior on both sides of a deal.
function liveRanges(start,board,cutoff) {
  const mask=board.map(c=>cards.indexOf(c));
  return studyRanges(start).map(range=>{
    for (const c of combos) if (blocks(c,mask)) range[c.id]=0;
    const max=Math.max(...range);
    if (!max) throw Error("このカードに残る手札がありません。");
    return range.map(w=>w>=cutoff*max?w/max:0);
  });
}

// At the second decision only hands with which BB checked remain. The
// compatible mass for each BTN combo changes, even before BTN acts.
export function turnDecision(index,turn,point,seat) {
  const ranges=liveRanges(index.start,turn.board,point.cutoff);
  if (seat) {
    const lead=turnMix(turn,0);
    for (const [id,x] of ranges[0].entries()) ranges[0][id]=x*(lead.get(id)?.[0]??0);
  }
  const mass=new Float64Array(combos.length);
  new RiverChance(combos).evaluate(ranges[1-seat],mass);
  const rows=[];
  let total=0;
  for (const [id,mix] of turnMix(turn,seat)) {
    const weight=mass[id]*ranges[seat][id];
    if (weight>0) {
      total+=weight;
      rows.push({combo:combos[id],weight,mix});
    }
  }
  for (const row of rows) row.weight/=total;
  return rows;
}

export function studyRiverInput(book,index,turn,card,path) {
  const line=turn.lines[path],point=line?.rivers.find(r=>r.card===card);
  if (!point) throw Error("比較したリバーのカードと経路を確認してください。");
  const board=[...turn.board,card];
  const [oop,ip]=liveRanges(line,board,point.cutoff).map(formatRange);
  return {...book.menu,board:board.join(" "),stack:line.stack,pot:line.pot,rake:book.rake,cap:book.cap,oop,ip,
    source:{boardId:index.id,stack:book.stack,seats:players,line:[
      "BTN "+bb(book.open)+" → SB フォールド → BB コール",
      "フロップ　"+lineLabel({size:index.cb}),"ターン　"+lineLabel(line)
    ],river:[]}};
}
