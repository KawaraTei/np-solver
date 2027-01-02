import {Library, active, decisionKey, describe, directId, expected, label, rare, seatText, unpackResponse} from "../viewer/strategy.js";
import {decodeRows, follow, handRows, label as boardLabel, players, rareReach} from "../viewer/board-data.js";
import {unpackBoard} from "../viewer/board-transfer.js";
import {cards, classes, combos, normalizeCards} from "../viewer/river-cards.js";
import {getStudy, getTurn, lineLabel} from "../viewer/runout-data.js";
import {averages} from "../viewer/runout-types.js";

const tool = (name, description, properties) => ({
  type:"function", name, description, strict:true,
  parameters:{type:"object", properties, required:Object.keys(properties), additionalProperties:false}
});
const string = description => ({type:"string", description});
const hand = {type:["string","null"], description:"AA、A7o、JTs、またはスート指定のJs8d。レンジ全体はnull。表示中の手はcurrent。"};
const flop = string("収録フロップのIDかスート付き3枚（例 Kh9h4s）。ボード別・ターン比較で表示中ならcurrent。");
const line = string("確認する判断の直前までのアクション。先頭は空文字、BBチェック後のBTNはX、75%のCBへの応答はX-B75。C=コール、R50=50%レイズ、J=オールイン。表示中の手順はcurrent。");
export const tools = [
  tool("preflop", "公開プリフロップ表の頻度・EV。基本表と100bb詳細は別計算。異なるスタックは同じ表で比較する。", {
    table:{type:"string", enum:["basic","detail","current"], description:"基本表、100bb詳細、または表示中のプリフロップ局面そのもの。"},
    decision:string("初手はBTN等、オープンに応じる席はBTN-BB等。基本表では続けて-rが3ベット後、-r-rが4ベット後、-jがオールイン後、SB-BB-lがリンプ後。table=currentではcurrent。"),
    stacks:{type:"array",items:{type:"integer"},description:"実効スタックbb。1～4個。空配列は表示中のスタック。"},
    hand
  }),
  tool("flops", "収録13フロップの一覧と通常表の先打ち・CB・サイズ別CB・チェックレイズ頻度を比較。", {}),
  tool("board", "100bb BTN対BBの通常表。フロップからの手順で1局面の頻度・EVを検索。ターン・リバーはフロップごとの固定カードのみ。先読み比較表は対象外。", {flop,line,hand}),
  tool("runout", "100bb BTN対BB。各フロップの代表CBがコールされた後のターン全49枚の加重平均と指定カードの頻度・EV。リバーはターン2経路のレンジ集計のみ。", {
    flop, turn:string("ターンの1枚（例 As）またはcurrent。"),
    river:{type:["string","null"],description:"リバーの1枚（例 2c）またはcurrent。ターンのみならnull。"},
    line:{...line,description:line.description+" ターン開始から指定。リバー集計なら空文字。"},
    hand
  })
];

// Reject out-of-scope requests without silently substituting another table.
class Unavailable extends Error {}
function requireData(ok, message) {
  if (!ok) throw new Unavailable(message);
}
const round = n => +n.toFixed(5);
const percent = n => round(100*n);
const compact = s => normalizeCards(s).replace(/[\s,、]/gu,"");
function pickHand(input, current) {
  if (input===null) return null;
  const text=input==="current"?current:input;
  requireData(typeof text==="string" && text.length<=16,"ハンドを指定してください。");
  const name=compact(text);
  const group=classes.find(c=>c.toLowerCase()===name.toLowerCase());
  if (group) return {hand:group,name:group};
  const combo=combos.find(c=>c.name===name || cards[c.b]+cards[c.a]===name);
  requireData(combo,"ハンドはAA、A7o、JTs、Js8dなどで指定してください。");
  return combo;
}

async function preflop(args, read, current) {
  const [depth,selected,shown,,tab]=current;
  const {table}=args;
  const decision=decisionKey(args.decision);
  const pick=pickHand(args.hand,shown);
  const stacks=args.stacks.length?[...new Set(args.stacks)]:[Number(depth)];
  requireData(stacks.length<=4 && stacks.every(Number.isInteger),"1〜4個のスタックをbbで指定してください。");
  const index=await read("index.json");
  const lib=new Library(index);
  let id=decision;
  if (table==="current") {
    requireData(selected && decision==="current","表示中のプリフロップ局面を確認できません。");
    id=selected;
  } else if (table==="detail") {
    const [opener,actor,extra]=decision.split("-");
    requireData(extra===undefined && actor!=="" && stacks.length===1 && stacks[0]===index.threeWay?.field?.stack,
      "詳細表は100bbの初手とオープンへの直接の応答を指定してください。");
    id=directId(lib,opener,actor,stacks[0]);
  } else {
    requireData(table==="basic" && !id.includes("."),"基本表の局面を指定してください。");
  }
  const key=id?.split("-")[0];
  requireData(key && stacks.every(stack=>lib.has(stack,key)),
    "指定の表またはスタックは未収録です。基本表のスタック（bb） "+lib.depths.join(", "));
  // Only the catalogue and verified summary IDs may resolve to asset paths.
  const summary=await read(key+"-summary.bin");
  const trees=stacks.map(stack=>summary.find(t=>t.stack===stack));
  requireData(trees.every(t=>t?.nodes.some(n=>n.id===id)),"指定したスタックの表にこの判断はありません。");
  const details=pick && await read(id+"-hands.bin");
  const h=pick && index.hands.indexOf(pick.hand);
  const sources=[];
  const results=trees.map(tree=>{
    const {stack}=tree, node=tree.nodes.find(n=>n.id===id);
    const entry=lib.entries.get(stack+"/"+key);
    const shared=key==="SB" && (table==="detail" || table==="current" && tab==="study") && stack===index.threeWay?.field?.stack;
    const kind=shared || entry.field || entry.solveOpen?"詳細":entry.caller?"オープン固定":"基本";
    const spot=describe({...tree,...entry},node);
    const detail=details && details.find(d=>d.stack===stack);
    if (pick && (!detail || h<0 || node.actions.some((a,i)=>detail.actions[i]?.move!==a.move)))
      throw Error("プリフロップ表のデータが一致しません。");
    const chosen=detail && active(detail,h);
    const title=stack+"bb "+kind+" "+spot+(pick?" "+pick.hand:"");
    const suffix=pick?"/"+pick.hand:shared?"/":"";
    sources.push({title,url:"/#"+stack+"/"+id+suffix+(shared?"//study":"")});
    return {stackBB:stack,table:kind,spot,actor:seatText(node.actor),rare:rare(node),
      hand:pick?.hand, inRange:pick?chosen:undefined, meanEvBB:chosen?round(expected(detail,h)):undefined,
      actions:node.actions.map((a,i)=>({action:label(a),rangePct:percent(a.frequency),
        handPct:chosen?percent(detail.actions[i].mix[h]):undefined,evBB:chosen?round(detail.actions[i].ev[h]):undefined}))};
  });
  return {decision:seatText(id),results,sources};
}

const conditions = book => ({stackBB:book.stack,preflop:"BTN "+book.open+"bb → SB フォールド → BB コール"});
function flops(book) {
  const rows=book.boards.map(({id,cards,flop})=>{
    const bet=actions=>percent(1-actions.find(a=>a.move==="Check").frequency);
    return {id,flop:cards.slice(0,3).join(""),fixedTurnRiver:cards.slice(3).join(""),
      bbLeadPct:bet(flop.lead),btnCbAfterCheckPct:bet(flop.ip),
      cbByPotSizePct:Object.fromEntries(flop.ip.filter(a=>a.move!=="Check").map(a=>[a.pct? a.pct+"%":"All-in",percent(a.frequency)])),
      bbRaiseInclJamVsCbPct:Object.fromEntries(flop.facingCbet.map(reply=>[reply.pct+"%",percent(reply.actions
        .filter(a=>a.move==="Raise"||a.move==="Jam").reduce((total,a)=>total+a.frequency,0))]))};
  });
  return {...conditions(book),rows,sources:[{title:"フロップ別の通常表",url:"/boards.html#"+rows[0].id+"/0"}]};
}

function decisionData(street,node,pick) {
  requireData(node?.reach>0,"この判断には到達しません。");
  let chosen;
  if (pick) {
    if (pick.name!==pick.hand) requireData(!street.board.includes(cards[pick.a]) && !street.board.includes(cards[pick.b]),
      "ハンドとボードのカードが重複しています。");
    const group=handRows(decodeRows(street,node)).get(pick.hand);
    chosen=pick.name===pick.hand?group:group?.mixes.find(r=>r.combo===pick);
  }
  const value=chosen && (chosen.value??chosen.mix.reduce((s,p,i)=>s+p*chosen.ev[i],0));
  return {actor:players[node.actor],hand:pick?.name,inRange:pick?!!chosen:undefined,
    meanEvBB:chosen?round(value):undefined,potBB:round(street.pot+node.paid+node.facing),rare:node.reach<rareReach,
    actions:node.actions.map((a,i)=>({action:boardLabel(a,node),rangePct:percent(a.frequency),
      handPct:chosen?percent(chosen.mix[i]):undefined,evBB:chosen?round(chosen.ev[i]):undefined}))};
}
const code = a => a.move==="Check"?"X":a.move==="Jam"?"J":a.move[0]+(a.pct??"");
function actionIndex(node,key) {
  const index=node.actions.findIndex(a=>code(a)===key);
  requireData(index>=0,"未収録の手順です。この判断の候補は "+node.actions.map(code).join(", "));
  return index;
}

async function board(book,example,args,load,current) {
  const [id,path,pickName]=current;
  const fromPage=args.line==="current";
  if (fromPage) requireData(id===example.id && /^[0-7]{0,15}$/.test(path),"表示中の通常表の手順を確認できません。");
  const pick=pickHand(args.hand,id===example.id?pickName:null);
  const steps=fromPage?[...path].map(Number):args.line?args.line.split("-"):[];
  requireData(steps.length<=15,"手順が長すぎます。");
  // Resolve symbolic moves against the actual street. Cache the at most three
  // decoded assets while following successive prefixes of the same URL.
  const cache=new Map();
  function read(file) {
    if (!cache.has(file)) cache.set(file,load(file));
    return cache.get(file);
  }
  const moves=[];
  let state=await follow(example,moves,read);
  for (const step of steps) {
    const i=fromPage?step:actionIndex(state.node,step);
    requireData(state.node.actions[i],"このアクションは未収録です。");
    moves.push(i);
    state=await follow(example,moves,read);
    requireData(!state.end,"この手順はすでに終了しています。");
  }
  const {street,node,trail}=state;
  const line=trail.map(t=>code(t.action)).join("-");
  const result=decisionData(street,node,pick);
  const title=street.board.join("")+" "+line+" "+result.actor;
  const url="/boards.html#"+example.id+"/"+moves.join("")+(result.inRange?"/"+pick.name:"");
  return {...conditions(book),table:"通常表",board:street.board,line,...result,rare:state.rare,sources:[{title,url}]};
}

const metrics = (eq,lead,bet) => ({btnEquityPct:percent(eq),bbLeadPct:percent(lead),btnBetAfterCheckPct:percent(bet)});
function riverSizes(line,point) {
  function response(seat,i) {
    const reply=point.replies[seat][i];
    if (!reply) return null;
    const [fold,call]=reply;
    return {foldPct:percent(fold),callPct:percent(call),
      raiseInclJamPct:line.sizes[i]==="All-in"?null:percent(Math.max(0,1-fold-call))};
  }
  return line.sizes.map((size,i)=>({size,bbLeadPct:percent(point.actions[0][i+1]),btnVsLead:response(0,i),
    btnBetAfterCheckPct:percent(point.actions[1][i+1]),bbVsBet:response(1,i)}));
}

async function runout(book,example,args,load,current,query,shown) {
  const [id,t,r]=current;
  const turn=args.turn==="current" && id===example.id?t:compact(args.turn);
  const river=args.river==="current" && id===example.id?r:args.river===null?null:compact(args.river);
  const index=await getStudy(example,load);
  const row=index.turns.find(x=>x.card===turn);
  requireData(row,"このフロップで有効なターンを指定してください。");
  const out={...conditions(book),flop:index.flop,flopLine:lineLabel({size:index.cb}),turn};
  const url="/runouts.html#"+example.id+"/"+turn;
  const title=index.flop.join("")+" "+turn;
  if (river!==null) {
    requireData(cards.includes(river) && river!==turn && !index.flop.includes(river),"このターンで有効なリバーを指定してください。");
    const turnData=await getTurn(index,turn,load);
    const lines=turnData.lines.map(line=>{
      const point=line.rivers.find(x=>x.card===river);
      return {turnLine:lineLabel(line),potBB:line.pot,...metrics(point.eq,point.lead,point.bet),sizes:riverSizes(line,point)};
    });
    return {...out,river,lines,scope:"両経路のレンジ集計のみ。リバーのハンド別頻度やEVは画面で再計算が必要です。",
      sources:lines.map((l,i)=>({title:title+" "+river+" "+l.turnLine,url:url+"/"+river+"/"+i}))};
  }
  let line=args.line;
  if (line==="current") {
    requireData(id===example.id && t===turn && !r,"表示中のターンの手順を確認できません。");
    line=new URLSearchParams(query).get("act")||"";
  }
  const pick=pickHand(args.hand,id===example.id && turn===t && !r?shown:null);
  const street=await load(example.turnFiles[turn]);
  if (street.source!==row.file || street.board.join("")!==index.flop.join("")+turn)
    throw Error("ターンの計算条件が一致しません。");
  let node=street.nodes[0];
  for (const key of line?line.split("-"):[]) {
    node=street.nodes[node.actions[actionIndex(node,key)].next];
    requireData(node,"この手順でターンの判断は終了しています。");
  }
  return {...out,line,...metrics(row.eq,row.lead,row.bet),weighted49:metrics(...averages(index.turns)),
    ...decisionData(street,node,pick),sources:[{title:title+" "+line,url:url+(line?"?act="+line:"")}]};
}

export async function lookup(name,args,read,context={}) {
  async function asset(file) {
    const res=await read("data/"+file);
    if (!res.ok) throw Error("公開データを読み込めませんでした。");
    return file.endsWith(".json")?res.json():unpackBoard(await unpackResponse(res));
  }
  function load(file) {
    if (!/^b-[0-9a-f]{24}\.bin$/.test(file)) throw Error("ボードのファイル名が不正です。");
    return asset(file);
  }
  try {
    const [route,query]=(context.hash||"").replace(/^#/,"").split("?");
    const current=route.split("/");
    const schema=tools.find(t=>t.name===name)?.parameters;
    requireData(schema,"この検索には対応していません。");
    requireData(args && schema.required.every(k=>{
      const v=args[k],type=schema.properties[k].type;
      if (type==="array") return Array.isArray(v) && v.length<=4;
      return v===null?Array.isArray(type)&&type.includes("null"):typeof v==="string"&&v.length<=100;
    }),"検索条件を確認してください。");
    if (name==="preflop") return await preflop(args,asset,context.page==="preflop"?current:[]);
    const book=await asset("boards.json");
    if (name==="flops") return flops(book);
    const visible=["boards","runouts"].includes(context.page);
    const key=args.flop==="current" && visible?current[0]:args.flop;
    const names=compact(key).match(/^([AKQJT2-9][shdc])([AKQJT2-9][shdc])([AKQJT2-9][shdc])$/);
    const example=book.boards.find(b=>b.id===key || names && b.cards.slice(0,3).every(c=>names.includes(c)));
    requireData(example,"該当フロップは未収録です。flopsで収録カードを確認してください。");
    if (name==="board") return await board(book,example,args,load,context.page==="boards"?current:[]);
    return await runout(book,example,args,load,context.page==="runouts"?current:[],query,context.combo||context.hand);
  } catch (error) {
    if (error instanceof Unavailable) return {error:error.message,sources:[]};
    throw error;
  }
}
