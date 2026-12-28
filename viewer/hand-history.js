import { normalizeCards } from "./river-cards.js";

export const historyLimit=2*1024*1024;

function cardList(s) {
  const text=normalizeCards(s).replace(/[\s、,，\[\]]/gu,"");
  if (!/^(?:[AKQJT2-9][shdc]){1,5}$/.test(text)) throw Error("カードの表記を確認してください。例 K♥ 9♥ 4♠");
  return text.match(/../g);
}

// Never infer a board by collecting all card-like strings. Hand histories
// also have private cards, player names, discarded hands and showdown lines.
function mergeBoard(board,street,raw) {
  let next=cardList(raw);
  if (street>3 && next.length===1 && board.length===street-1) next=[...board,...next];
  if (next.length<3 || (street && street!==next.length)) throw Error("ボードの枚数を確認してください。");
  if (board.some((c,i)=>i<3?!next.slice(0,3).includes(c):next[i]!==c))
    throw Error("ストリートごとにボードが一致しません。");
  return next;
}

const heading=/^(?:(?:PokerStars(?: Zoom)?|Poker|GGPoker)\s+)?Hand\s*#\S+/i;
const amount="[$€£¥]?([\\d,]+(?:\\.\\d+)?)";
const seat=new RegExp("^Seat (\\d+): (.+) \\("+amount+"(?: in chips)?\\)","i");
const post=new RegExp("^(.+): posts (small|big) blind "+amount+"(?: |$)","i");
const act=new RegExp("^(.+): (checks|folds|calls|bets|raises)(?: "+amount+"(?: to "+amount+")?)?(?: |$)","i");
const value=s=>Number(s?.replaceAll(",",""));
const moves={checks:"Check",folds:"Fold",calls:"Call",bets:"Bet",raises:"Raise"};

function parseHand(lines) {
  let board=[], hole, dealt, button, big, small, depth=-1, summary=false;
  const seats=new Map(), actions=[[],[],[],[]];
  let unsupported, incomplete=false;
  if (lines.length===1 && !/^(?:\*+|flop\b|board\b)/i.test(lines[0]))
    return {board:mergeBoard([],0,lines[0])};
  for (const line of lines) {
    if (line.length>4096) throw Error("長すぎる行があります。改行を含む履歴を選んでください。");
    if (heading.test(line) && /Omaha|Short Deck|Tournament|Pot Limit|Hold.em Limit|\bPLO\b/i.test(line))
      unsupported="キャッシュのNLホールデム以外の履歴です。";
    if (/^\*+\s*(?:FIRST|SECOND|THIRD|RUN IT TWICE)|^Board\s*\d+[: ]/i.test(line))
      throw Error("複数のボードがあります。確認したいボードのカードだけを入力してください。");
    const street=/^(?:\*+\s*)?(FLOP|TURN|RIVER|Board)\b[\s*:：]*(.*)$/i.exec(line);
    if (street && (/^\*/.test(line) || /^\[|^(?:10|[2-9AKQJT])[shdc♠♥♦♣]/iu.test(street[2]))) {
      const count={flop:3,turn:4,river:5,board:0}[street[1].toLowerCase()];
      const raw=street[2].match(/^(?:\[[^\]]+\]\s*)+/)?.[0]||street[2];
      board=mergeBoard(board,count,raw);
      if (count) depth=count-3;
      continue;
    }
    if (/^\*+\s*(?:SUMMARY|SHOW ?DOWN)/i.test(line)) summary=true;
    if (summary) continue;
    const hand=/^Dealt to (.+) \[([^\]]+)\]/i.exec(line);
    if (hand) {
      if (hole) throw Error("複数の手札があります。1ハンドずつ読み込んでください。");
      dealt=hand[1]; hole=cardList(hand[2]);
      if (hole.length!==2) throw Error("手札は2枚の履歴に対応しています。");
    }
    const dealer=/^Table .*Seat #(\d+) is the button/i.exec(line);
    if (dealer) button=dealer[1];
    const seated=seat.exec(line);
    if (seated) seats.set(seated[1],{name:seated[2],chips:value(seated[3])});
    const blind=post.exec(line);
    if (blind) {
      const side={name:blind[1],paid:value(blind[3])};
      if (blind[2].toLowerCase()==="big") {
        if (big) unsupported="追加のブラインドがあります。";
        big=side;
      } else {
        if (small) unsupported="追加のブラインドがあります。";
        small=side;
      }
    } else if (/: posts |: straddles/i.test(line)) unsupported="アンティまたは追加のブラインドがあります。";
    const a=act.exec(line);
    if (a) actions[depth+1].push({name:a[1],move:moves[a[2].toLowerCase()],amount:value(a[4]??a[3]),
      to:!!a[4],jam:/\ball.in\b/i.test(line.slice(a[1].length+1))});
    else if (depth>=0 && /:\s+\S/.test(line) && !/: (?:doesn't show hand|shows |mucks hand)/i.test(line)) incomplete=true;
  }
  if (!board.length) throw Error("フロップが見つかりません。");
  const btn=seats.get(button);
  const bb=[...seats.values()].find(s=>s.name===big?.name);
  const pre=actions[0].filter(a=>a.move!=="Fold");
  const [raise,call]=pre;
  const last=actions[0].slice(-3);
  if (pre.filter(a=>a.move==="Raise").length>1) unsupported="3ベット以上のポットは未収録です。";
  else if (pre.filter(a=>a.move==="Call").length>1) unsupported="プリフロップに複数のコールがあります。";
  if (!btn || !bb || !big?.paid || !small || small.paid*2!==big.paid || btn===bb ||
      small.name===btn.name || last.length!==3 || last[0]!==raise || last[1].name!==small.name || last[1].move!=="Fold" ||
      last[2]!==call || pre.length!==2 || raise.move!=="Raise" || !raise.to ||
      !(raise.amount>big.paid) || raise.name!==btn.name || call.move!=="Call" || call.name!==bb.name ||
      Math.abs(call.amount+big.paid-raise.amount)>.00001 || !Number.isFinite(call.amount) || raise.jam || call.jam)
    unsupported??="BTNオープン・SBフォールド・BBコールの手順を確認できません。";
  if (unsupported) return {board,hole,unsupported};
  const actor=name=>name===bb.name?0:name===btn.name?1:null;
  const line=actions.slice(1).map(street=>street.map(a=>({
    actor:actor(a.name),move:a.move,jam:a.jam,
    amount:a.move!=="Raise" || a.to?a.amount/big.paid:NaN
  })));
  return {board,hole,hero:actor(dealt),open:raise.amount/big.paid,
    stack:Math.min(bb.chips,btn.chips)/big.paid,line,incomplete};
}

export function readHands(text) {
  if (!text.trim()) throw Error("履歴かボードを入力してください。");
  if (text.length>historyLimit) throw Error("履歴を2MB以内に分けてください。");
  if (/[\u0000\uFFFD]/.test(text)) throw Error("UTF-8のテキストを選んでください。");
  const hands=[],skipped=[];
  let lines=[];
  function finish() {
    if (!lines.length) return;
    const number=hands.length+skipped.length+1;
    try {
      const result=parseHand(lines);
      const names=[...result.board,...(result.hole||[])];
      if (new Set(names).size!==names.length) throw Error("同じカードが重複しています。");
      hands.push({number,...result});
    } catch (e) {
      skipped.push({number,reason:e.message});
    }
    lines=[];
  }
  for (const raw of text.split(/\r\n?|\n/)) {
    const line=raw.trim();
    if (!line) continue;
    if (heading.test(line)) finish();
    lines.push(line);
  }
  finish();
  if (!hands.length) throw Error(skipped.length===1?skipped[0].reason:"読み取れるフロップがありません。1ハンドずつ確認してください。");
  return {hands,skipped};
}
