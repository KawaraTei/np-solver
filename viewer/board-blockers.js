import { pct } from "./strategy.js";
import { rareReach } from "./board-data.js";
import { blockerThreshold } from "./board-study.js";

const percent=v=>v==null?"—":v>0 && v<.0001?"<0.01%":(v*100).toFixed(2)+"%";
const gap=v=>v==null?"—":(v>=.00005?"+":v<=-.00005?"−":"")+Math.abs(v*100).toFixed(2)+"pt";
const threshold=blockerThreshold*100+"pt";

// One entry per flop. Never pool responses to unequal CB sizes by adding
// their conditional frequencies or assume all flops are equally likely.
export function blockerTable(ui,profiles,raise,flop,openHand) {
  const {el,button,book,card}=ui;
  const note=text=>el("p","secondary",text);
  const box=el("section","hz-blockers");
  const table=el("div","hz-table hz-totals");
  const row=(title,cells,fn)=>{
    const r=fn?button("",fn,"hz-row"):el("div","hz-row");
    for (const c of [title,...cells]) r.append(typeof c==="string"?el("span","",c):c);
    return r;
  };
  const head=row("フロップ",["リバーなし","リバーあり"]);
  head.classList.add("analysis-head");
  table.append(head);
  const info=el("details");
  info.append(el("summary","","候補と少数の見方"),
    note("続行するBTNへの勝率が25%未満の手を低勝率とします。ブラフの意図は勝率だけでは分かりません。"),
    note("候補は低勝率の全ての手を、実際にレイズしたときと同じCB額の比率にそろえたものです。両者の差が1pt以上で前回からの変動の合計より大きい場合に色が付きます。"),
    note("低勝率でこの額までレイズする確率が、直近2回の測定のどちらかでフロップ全体の"+pct(rareReach)+"未満なら少数と表示します。"));
  box.append(el("strong","","低勝率でR"+raise+"%を選んだ手"),
    note("BBの2枚を除くとBTNのフォールド率が"+threshold+"以上上がる手の割合です。行を開くと内訳と手札が見られます。"),info,table);
  const cell=({current,status})=>{
    if (status==="small") return el("span","secondary","少数");
    const group=current.byBand.more;
    const x=el("span",status==="up"?"positive":status==="down"?"decrease":"",pct(group.share));
    x.append(el("small","","候補 "+pct(group.matched)));
    return x;
  };
  function detail(b,samples) {
    const part=el("div","hz-breakdown");
    const line=(label,fn,format=percent)=>row(label,samples.map(s=>format(fn(s.current))));
    part.append(el("strong","","低勝率でR"+raise+"%に進む割合"),
      line("フロップ全体",c=>c.lowRaised),
      line("CBを受けた後",c=>c.perCb),
      line("R"+raise+"%のうち",c=>c.amongRaises),
      el("strong","","フォールド率が"+threshold+"以上上がる手"),
      line("候補全体",c=>c.byBand.more.available),
      line("額をそろえた候補",c=>c.byBand.more.matched),
      line("実際のレイズ",c=>c.byBand.more.share),
      line("候補との差",c=>c.byBand.more.share==null?null:c.byBand.more.share-c.byBand.more.matched,gap),
      el("strong","","フォールド率の変化別に手札を見る"),
      note("各分類で最も多くレイズに使った組です。%は受けたCB額です。"));
    for (const [key,label] of [["more","+"+threshold+"以上"],["neutral","±"+threshold+"未満"],["less","−"+threshold+"以下"]]) {
      part.append(row(label,samples.map(s=>{
        const e=s.current.best[key];
        if (!e || s.status==="small") return "—";
        const link=button("",()=>openHand(b,e),"text-button");
        link.append(card(e.hand.slice(0,2),true),card(e.hand.slice(2),true),el("small","","対"+e.cb+"%"));
        return link;
      })));
    }
    return part;
  }
  for (const p of profiles) {
    const b=book.boards.find(x=>x.id===p.id);
    const r=p.blockers?.reports.find(x=>x.raise===raise);
    if (!r || r.source!==b.cbFile || r.steps[1]!==p.steps || p.blockers.blockerThreshold!==blockerThreshold ||
        p.blockers.rareReach!==rareReach) throw Error("ブロッカーの集計とボードを確認してください。");
    const samples=[r.turn,r.river];
    const item=row(flop(b),samples.map(cell),()=>{
      const expanded=item.getAttribute("aria-expanded")==="true";
      table.querySelector(".hz-breakdown")?.remove();
      table.querySelector('[aria-expanded="true"]')?.setAttribute("aria-expanded","false");
      if (expanded) return;
      item.setAttribute("aria-expanded","true");
      item.after(detail(b,samples));
      item.scrollIntoView({block:"start"});
    });
    item.dataset.board=b.id;
    item.setAttribute("aria-expanded","false");
    table.append(item);
  }
  return box;
}
