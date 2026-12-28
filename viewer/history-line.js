import { cards } from "./river-cards.js";
import { decodeRows, follow, label, players, streets } from "./board-data.js";
import { bb } from "./strategy.js";
import { mapCards } from "./history-match.js";

export function preflopDifference(hand,book) {
  if (hand.unsupported) return hand.unsupported;
  if (!hand.line) return "ボードのみの照合です。";
  const diff=[];
  if (Math.abs(hand.open-book.open)>.00001) diff.push("BTNのオープンが"+bb(hand.open));
  if (Math.abs(hand.stack-book.stack)>.00001) diff.push("実効スタックが"+bb(hand.stack));
  if (diff.length) return "履歴は"+diff.join("、")+"です。";
  if (hand.incomplete) return "読み取れないアクションがあります。";
}

const close=(x,y)=>Math.abs(x-y)<.020001;

function actionIndex(node,action) {
  return node.actions.findIndex(a=>{
    if (a.move==="Jam") return action.jam && ["Bet","Raise"].includes(action.move) && close(a.to,action.amount);
    if (a.move!==action.move) return false;
    if (a.move==="Check" || a.move==="Fold") return true;
    if (a.move==="Call") return close(a.to-node.paid,action.amount);
    return !action.jam && close(a.to,action.amount);
  });
}

function describe(action) {
  if (action.jam) return "オールイン";
  const name={Check:"チェック",Fold:"フォールド",Call:"コール",Bet:"ベット",Raise:"レイズ"}[action.move];
  if (!["Bet","Raise"].includes(action.move) || !Number.isFinite(action.amount)) return name;
  return name+" "+bb(action.amount);
}

// Each row opens the decision BEFORE the observed action, including a fold
// or the first size that's missing. Never advance by rounding to another bet.
export async function decisions(hand,match,book,read) {
  const rows=[],path=[];
  const pre=preflopDifference(hand,book);
  if (pre) return {rows,stop:pre};
  const hole=hand.hole && match.map ? mapCards(hand.hole,match.map)
    .sort((a,b)=>cards.indexOf(a)-cards.indexOf(b)).join("") : null;
  for (let d=0;d<=hand.board.length-3;d++) {
    if (d>0 && match.length<d+3) return {rows,stop:streets[d]+"のカードが表と異なります。"};
    const line=hand.line[d];
    for (let i=0;;i++) {
      const {street,node,depth,end}=await follow(match.example,path,read);
      if (end || d!==depth) return {rows,stop:"表と手順が異なります。"};
      const action=line[i];
      if (action && action.actor!==node.actor) return {rows,stop:"手番が表と一致しません。"};
      const hero=node.actor===hand.hero;
      const pick=hero && hole && decodeRows(street,node).some(r=>r.combo.name===hole)?hole:"";
      const row={path:[...path],depth,seat:players[node.actor],hero,pick,outside:!!(hero && hole && !pick),
        actual:action?describe(action):"次の判断"};
      rows.push(row);
      if (!action) return {rows,stop:d<hand.board.length-3?"次のストリートまでの手順が不足しています。":""};
      const choice=actionIndex(node,action);
      if (choice<0) return {rows,stop:streets[d]+"の"+row.seat+"の"+row.actual+"は未収録です。直前の判断まで開けます。"};
      const a=node.actions[choice];
      if (a.move==="Bet" || a.move==="Raise") row.size=label(a,node,true)+"・"+bb(a.to);
      path.push(choice);
      if (a.next!=null) continue;
      if (i!==line.length-1) return {rows,stop:"ストリートの終わりが一致しません。"};
      if (a.advance==null) return {rows};
      break;
    }
  }
  return {rows};
}
