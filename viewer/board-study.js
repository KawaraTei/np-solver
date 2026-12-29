import { cards, combos, clashes, strength } from "./river-cards.js";
import { decodeRows, opponentRange } from "./board-data.js";

const rank = c => 14 - (c >> 2);
const suit = c => c & 3;
const holdingRanks = c => [rank(c.a),rank(c.b)];
const rankName = r => "  23456789TJQKA"[r];
// Keep the category keys used by saved profiles and shared links intact.
export function groupLabel(axis,name) {
  if (axis!=="draw") return name;
  if (name==="両バックドア") return "ダブルバックドア";
  return name==="該当なし"?"ドローなし":name;
}

export const blockerThreshold=.01;
export const blockerBand=d=>d>=blockerThreshold?"more":d<=-blockerThreshold?"less":"neutral";
const bandPoints=blockerThreshold*100+"pt";
function blockerLabel(d) {
  if (d==null) return "不明";
  switch (blockerBand(d)) {
    case "more": return "+"+bandPoints+"以上";
    case "less": return "−"+bandPoints+"以下";
    default: return d>.00001?"0〜+"+bandPoints+"未満":d<-.00001?"−"+bandPoints+"未満":"ほぼ不変";
  }
}

function made(board, combo, score) {
  const cat=score>>20;
  if (board.length===5 && score===strength(board.slice(0,3),{a:board[3],b:board[4]})) return "ボードと同じ5枚";
  const [a,b]=holdingRanks(combo);
  const ranks=[...new Set(board.map(rank))].sort((a,b)=>b-a);
  if (cat===0) return a===14?"ノーペア・A持ち":a===13?"ノーペア・K持ち":"その他のノーペア";
  if (cat===1) {
    if (a===b) return a>ranks[0]?"オーバーペア":a<ranks.at(-1)?"アンダーペア":"中間のポケット";
    const p=(score>>12)&15;
    if (p!==a && p!==b) return "ボードのペアのみ";
    return p===ranks[0]?"トップペア":p===ranks[1]?"セカンドペア":"下位のペア";
  }
  if (cat===2) return ranks.length===board.length?"ツーペア":"ボードペア込みの2ペア";
  if (cat===3) {
    const trip=(score>>8)&15;
    if (a!==trip && b!==trip) return "ボードのスリーカード";
    return a===b?"セット":"トリップス";
  }
  return ["ストレート","フラッシュ","フルハウス","フォーカード","ストレートフラッシュ"][cat-4];
}

// A draw needs a hole card. Count ranks that complete the straight, not
// unconditionally winning outs. Backdoors need two more cards on the flop.
function draws(board,c,category) {
  if (board.length===5) return {draw:"リバー",tags:[]};
  const tags=[], all=[...board,c.a,c.b];
  let fd,backFlush=false;
  if (category<5) for (const s of new Set([suit(c.a),suit(c.b)])) {
    const count=all.filter(x=>suit(x)===s).length;
    if (count===4) {
      let highest=s;
      while (board.includes(highest)) highest+=4;
      fd=c.a===highest || c.b===highest?"ナッツFD":"FD";
    }
    if (count===3 && board.length===3) backFlush=true;
  }
  const ranks=new Set(all.map(rank)), publicRanks=new Set(board.map(rank));
  const completes=new Set();
  let open=false,backStraight=false;
  if (category<4) {
    for (let top=5;top<=14;top++) {
      const run=Array.from({length:5},(_,i)=>top-i===1?14:top-i);
      if (!run.some(r=>ranks.has(r) && !publicRanks.has(r))) continue;
      const absent=run.filter(r=>!ranks.has(r));
      if (absent.length===1) completes.add(absent[0]);
      if (absent.length===2 && board.length===3) backStraight=true;
    }
    for (let bottom=2;bottom<=10;bottom++) {
      if ([0,1,2,3].every(k=>ranks.has(bottom+k)) &&
          completes.has(bottom===2?14:bottom-1) && completes.has(bottom+4)) open=true;
    }
  }
  const straight=completes.size===0?null:completes.size===1?"ガットショット":open?"オープンエンド":"ダブルガット";
  if (fd) tags.push(fd);
  if (straight) tags.push(straight+"（"+[...completes].map(rankName).join("・")+"）");
  if (backFlush) tags.push("バックドアFD");
  if (backStraight && !straight) tags.push("バックドアSD");
  const draw=fd && straight?"コンボドロー":fd || straight ||
    (backFlush && backStraight?"両バックドア":backFlush?"バックドアFD":backStraight?"バックドアSD":"該当なし");
  return {draw,tags};
}

export function features(board,combo) {
  const score=strength(board,combo);
  return {made:made(board,combo,score),...draws(board,combo,score>>20)};
}

// The signed matrix uses BB as rows, BTN as columns. A known river needs
// just one rank per holding. All comparisons already exclude card overlap.
export function matchup(board,counts,seat) {
  if (board.length===5) {
    const scores=combos.map(c=>strength(board,c));
    return (h,v)=>Math.sign(scores[h.id]-scores[v.id]);
  }
  const flop=board.length===3;
  const source=atob(flop?counts.flop:counts.turn);
  const bytes=Uint8Array.from(source,c=>c.charCodeAt(0));
  const view=new DataView(bytes.buffer);
  const width=counts.combos[1].length;
  const index=counts.combos.map(ids=>{
    const positions=new Int16Array(combos.length).fill(-1);
    ids.forEach((id,i)=>{positions[id]=i;});
    return positions;
  });
  const sign=seat===0?1:-1;
  const deals=flop?counts.flopDeals:counts.turnDeals;
  return (h,v)=>{
    const x=index[0][seat===0?h.id:v.id], y=index[1][seat===0?v.id:h.id];
    if (x<0 || y<0) throw Error("勝率表の手札が一致しません。");
    const i=x*width+y;
    return sign*(flop?view.getInt16(i*2,true):view.getInt8(i))/deals;
  };
}

// Counterfactual baseline: hold the opponent's reach and conditional
// response strategy fixed, then remove just the two cards of one hand.
export function reactions(rivals, difference) {
  let total=0,fold=0;
  for (const v of rivals) {
    total+=v.weight;
    fold+=v.weight*v.fold;
  }
  const keep=total-fold;
  const baseline=fold/total;
  return hero=>{
    let drop=0,dropFold=0,signed=0;
    for (const v of rivals) {
      if (clashes(hero,v.combo)) {
        drop+=v.weight;
        dropFold+=v.weight*v.fold;
      } else signed+=v.weight*(1-v.fold)*difference(hero,v.combo);
    }
    const remains=total-drop, faced=keep-(drop-dropFold);
    const prob=remains>1e-11*total?Math.max(0,Math.min(1,(fold-dropFold)/remains)):null;
    const equity=faced>1e-11*total?Math.max(0,Math.min(1,.5*(1+signed/faced))):null;
    return {equity,baseline,fold:prob,delta:prob==null?null:prob-baseline,
      foldRemoved:fold>1e-11*total?dropFold/fold:null,
      keptRemoved:keep>1e-11*total?(drop-dropFold)/keep:null};
  };
}

export function blockedHands(rivals,hero,folding=false) {
  const distribution=new Map();
  let total=0;
  for (const v of rivals) {
    const weight=v.weight*(folding?v.fold:1-v.fold);
    total+=weight;
    if (!clashes(hero,v.combo) || !weight) continue;
    const name=v.combo.hand;
    distribution.set(name,(distribution.get(name)??0)+weight);
  }
  return [...distribution].sort((a,b)=>b[1]-a[1]).map(([name,w])=>({name,weight:w/total}));
}

// Hold the bettor's exact combo fixed. The BB response node's marginal
// hand weights are already conditioned on the entire BTN betting range.
// Use only its conditional ACTIONS, together with BB's prior reach.
export function showdownByReply(street,node,bet,counts) {
  const response=street.nodes[bet.next];
  const call=response?.actions.findIndex(a=>a.move==="Call");
  if (bet.move!=="Bet" || node.actor!==1 || response?.actor!==0 || call<0)
    throw Error("BTNのベットとBBの応答を確認してください。");
  const difference=matchup(street.board.map(c=>cards.indexOf(c)),counts,node.actor);
  const calls=new Map(decodeRows(street,response).map(r=>[r.combo.id,r.mix[call]]));
  const rivals=opponentRange(street,node,bet);
  return hero=>{
    let total=0, won=0, folded=0, called=0, winFold=0, winCall=0, unknown=0;
    for (const {combo,weight,fold} of rivals) {
      if (!weight || clashes(hero,combo)) continue;
      const share=(1+difference(hero,combo))/2;
      total+=weight;
      won+=weight*share;
      folded+=weight*fold;
      winFold+=weight*fold*share;
      const p=calls.get(combo.id);
      if (p==null) {
        // Near-zero rows only keep the fold probability in the packed
        // tree. Do not assign the balance to a call or a raise.
        unknown+=weight*(1-fold);
        continue;
      }
      called+=weight*p;
      winCall+=weight*p*share;
    }
    if (total<=0) throw Error("有効なBBの手札がありません。");
    const split=unknown<=1e-11*total;
    const group=(w,v)=>({rate:w/total,equity:w>1e-11*total?Math.max(0,Math.min(1,v/w)):null});
    return {check:won/total,fold:group(folded,winFold),continue:group(total-folded,won-winFold),
      call:split?group(called,winCall):null,
      raise:split?group(Math.max(0,total-folded-called),won-winFold-winCall):null};
  };
}

export function analyze(street,node,i,counts) {
  const action=node.actions[i];
  const board=street.board.map(c=>cards.indexOf(c));
  const rivals=opponentRange(street,node,action);
  const measure=reactions(rivals,matchup(board,counts,node.actor));
  const rows=decodeRows(street,node).map(r=>{
    const info=measure(r.combo);
    const {equity:e,delta:d}=info;
    return {...r,...info,...features(board,r.combo),frequency:r.mix[i],chosen:r.weight*r.mix[i],
      equityGroup:e==null?"続行なし":e<.1?"10%未満":e<.25?"10〜25%未満":e<.5?"25〜50%未満":e<.75?"50〜75%未満":"75%以上",
      blocker:blockerLabel(d),
      low:e!=null && e<.25};
  }).sort((a,b)=>b.chosen-a.chosen || b.weight-a.weight);
  const total=rows.reduce((s,r)=>s+r.chosen,0);
  return {action,rows,rivals,total,lowShare:total?rows.reduce((s,r)=>s+(r.low?r.chosen:0),0)/total:0};
}

export function groups(study,key,lowOnly=false) {
  const bins=new Map();
  for (const r of study.rows) {
    if (lowOnly && !r.low) continue;
    const name=r[key];
    if (!bins.has(name)) bins.set(name,{name,weight:0,chosen:0,items:[]});
    const g=bins.get(name);
    g.weight+=r.weight;
    g.chosen+=r.chosen;
    g.items.push(r);
  }
  return [...bins.values()].map(g=>({...g,rate:g.chosen/g.weight,
    share:study.total?g.chosen/study.total:0})).sort((a,b)=>b.share-a.share || b.weight-a.weight);
}

// Hand strength and draw type stay fixed across sizes. Equity and removal
// depend on the opponent's response, so only compare those per combo.
export function compareRaises(views,axis) {
  if (views.length!==2 || !["made","draw"].includes(axis)) throw Error("比較する額と分類を確認してください。");
  const [left,right]=views;
  const other=new Map(right.rows.map(r=>[r.combo.id,r]));
  return groups(left,axis).map(g=>{
    const pairs=g.items.map(a=>{
      const b=other.get(a.combo.id);
      if (!b || a.weight!==b.weight) throw Error("異なる判断のレンジは比較できません。");
      return {combo:a.combo,rows:[a,b],weight:a.weight,chosen:a.chosen+b.chosen};
    }).sort((a,b)=>b.chosen-a.chosen || b.weight-a.weight);
    const weights=[g.chosen,pairs.reduce((sum,p)=>sum+p.rows[1].chosen,0)];
    return {name:g.name,pairs,weight:g.weight,chosen:weights[0]+weights[1],rate:weights.map(w=>w/g.weight),
      share:weights.map((w,i)=>views[i].total?w/views[i].total:null)};
  }).sort((a,b)=>b.chosen-a.chosen || b.weight-a.weight);
}

// Intersection of two normalized distributions over the actual two-card
// combinations. This describes composition, independently of action volume.
export function overlap(a,b,lowOnly=false) {
  const distribution=v=>{
    const rows=v.rows.filter(r=>!lowOnly || r.low);
    const total=rows.reduce((s,r)=>s+r.chosen,0);
    if (!total) return null;
    return new Map(rows.map(r=>[r.combo.id,r.chosen/total]));
  };
  const x=distribution(a), y=distribution(b);
  if (!x || !y) return null;
  return [...x].reduce((s,[id,value])=>s+Math.min(value,y.get(id)??0),0);
}
