import {combos} from "./river-cards.js";
import {handRows} from "./board-data.js";

// Each decision stores two strategies plus ONE common set of action
// values. We change only this player's first decision in the deeper game.
export function feedbackRows(board,index) {
  const node=board.decisions[index], ids=board.combos[node.actor];
  const n=ids.length;
  const data=Uint8Array.from(atob(node.table),c=>c.charCodeAt(0));
  if (node.actions.length!==4 || data.length!==32*n) throw Error("アクション表の長さが一致しません。");
  const view=new DataView(new ArrayBuffer(4));
  const word=(i,k)=>data[i*n+k] | (data[(i+1)*n+k]<<8);
  function value(i,k) {
    for(let j=0;j<4;j++) view.setUint8(j,data[(16+i*4+j)*n+k]);
    return view.getFloat32(0,true);
  }
  const rows=[[],[]],sum=[0,0];
  for (const [k,id] of ids.entries()) {
    const ev=node.actions.map((_,i)=>value(i,k));
    for (let arm=0;arm<2;arm++) {
      const start=arm*8;
      const weight=word(start,k)**2;
      const p=[2,4,6].map(offset=>word(start+offset,k));
      p.push(65535-p[0]-p[1]-p[2]);
      if(!combos[id] || p[3]<0 || !ev.every(Number.isFinite)) throw Error("ハンドを読み込めません。");
      rows[arm].push({combo:combos[id],weight,ev,mix:p.map(x=>x/65535)});
      sum[arm]+=weight;
    }
  }
  for (const [arm,list] of rows.entries()) {
    if (!sum[arm]) throw Error("このアクションに到達するハンドがありません。");
    for (const row of list) row.weight/=sum[arm];
  }
  // The opposing player's choice may also change. Use the same reach
  // for BOTH policies when comparing EV within a hand class.
  const strategies=rows.map(list=>handRows(list.filter(r=>r.weight>0)));
  const common=[handRows(rows[0].map((r,k)=>({...r,weight:rows[1][k].weight})).filter(r=>r.weight>0)),strategies[1]];
  return {node,rows,strategies,common};
}
