import { bb, pct } from "./strategy.js";
import { rareReach } from "./board-data.js";
import { costHands, costGroups } from "./board-cost-hands.js";
import { groupLabel } from "./board-study.js";

export const costTitle="CBを1サイズに絞るEV損失";
export const costTitleShort="CB固定のEV損失";
const num=(v,places=4)=>{
  const digits=Math.abs(v).toFixed(places);
  return (+digits && v<0?"−":"")+digits;
};
const sum=a=>a.reduce((s,v)=>s+v,0);
const rate=v=>v>0 && v<rareReach?"<"+pct(rareReach):pct(v);

export async function costPanel(ui,arm,all,path=[]) {
  const {book,example,dialog,modal,read,el,button,press,card,pair,share}=ui;
  if (!book.costFile) throw Error("この計算では1サイズの比較を収録していません。");
  const panel=el("div","analysis horizon cost");
  const note=t=>el("p","secondary",t);
  panel.append(note("EVを読み込んでいます…"));
  modal(costTitle,panel);
  let data;
  try { data=await read(book.costFile); }
  catch (e) {
    if (panel.isConnected && dialog.open)
      panel.replaceChildren(note(e.message),button("再読み込み",()=>costPanel(ui,arm,all,path),"text-button"));
    return;
  }
  if (!panel.isConnected || !dialog.open) return;
  if (data.config!==book.config || data.source!==book.source)
    throw Error("計算条件かプリフロップのレンジが一致しません。");

  const {bets,boards,summary,steps,replies}=data;
  const later=data.later.bets[0];
  let target=boards.find(b=>b.id===example.id);
  if (!target) { all=true; target=boards[0]; }
  if (!arm) arm=target.river?"river":"turn";
  if (!summary[arm] || !["turn","river"].includes(arm) || (!all && !target[arm]))
    throw Error("指定のリバー条件の比較表がありません。");
  let focus, hand;
  let category="made", selected=0, bucket="", query="";
  if (!all && path.length) {
    const [size,key,item=""]=path;
    if (!bets.includes(+size) || !["made","draw","hands"].includes(key)) throw Error("CB額と分類を確認してください。");
    selected=bets.indexOf(+size);
    category=key;
    if (item.startsWith("g-")) bucket=decodeURIComponent(item.slice(2));
    else hand=item;
    focus=true;
  }
  const label=key=>key==="turn"?"なし":later+"%あり";
  function flop(b) {
    const line=el("span","candidate-hand");
    line.append(...b.board.map(c=>card(c,true)));
    return line;
  }
  function row(name,items,cls="",best,fn) {
    const r=fn?button("",fn,"hz-row") : el("div","hz-row");
    if (cls) r.classList.add(cls);
    r.append(typeof name==="string"?el("span","",name):name);
    for (const [i,value] of items.entries()) {
      const cell=el("span",bets[i]===best?"least":"",value);
      if (bets[i]===best) cell.setAttribute("aria-label",bets[i]+"%固定で損失最小 "+value);
      r.append(cell);
    }
    return r;
  }
  function table(name) {
    const box=el("div","hz-table");
    box.append(row(name,bets.map(b=>b+"%固定"),"analysis-head"));
    return box;
  }
  function definitions() {
    const info=el("details");
    info.append(el("summary","","EV損失の計算条件"),
      note("BTN対BBのSRP。BBチェック固定で、BTNはチェックと指定のCBを選べます。ベットにはフォールド、コール、コール後のポットの"+data.raisePot.join("%・")+"%レイズ。レイズにはフォールドかコールです。"),
      note("ターンはチェックか"+later+"%ベット。リバーのベットは「"+label(arm)+"」です。NL50・開始ポット"+bb(data.pot)+"・残り"+bb(data.stack)+"。レーキ"+pct(data.rake)+"、上限"+bb(data.cap)+"。"),
      note("各条件で両者の戦略を"+steps.at(-1)+"回ずつ計算しました。損失は3サイズ時のBTNのEVから固定時を引いた値です。チェックする手も含め、このフロップでの判断1回あたりで示します。"),
      note("マイナスは固定時のEVが高かった場合です。相手の戦略と支払うレーキも変わるため、僅差で優劣は決められません。通常のボード別戦略とは選択肢が異なります。"));
    return info;
  }
  function overview() {
    const s=summary[arm];
    const box=table("損失 bb");
    box.append(row("平均",s.loss.map(x=>num(x)),"cost-mean",s.best));
    for (const b of boards) {
      const game=b[arm];
      if (!game) continue;
      const losses=game.history.at(-1).fixed.map(v=>num(v.loss));
      const line=row(flop(b),losses,"",game.best,()=>{target=b;all=false;render();});
      if (b.id===target.id) line.setAttribute("aria-current","true");
      box.append(line);
    }
    panel.append(note(s.count+"例を等しく重み付けした平均です。色付きは各行の最小値です。ボードを押すとCB率とBBの応答を確認できます。"),box);
    if (s.count>1) panel.append(note("全例で"+s.best+"%固定なら平均損失は"+num(Math.min(...s.loss))+"bb。ボードごとに選び直すと"+num(s.byBoard)+"bbです。"),
      note("3サイズで最も多く打った額に固定すると平均損失は"+num(s.mostUsed)+"bb。損失が最も小さい額と一致したのは"+s.matches+"／"+s.count+"例です。"));
  }
  function detail() {
    const game=target[arm], last=game.history.at(-1), {fixed,multi}=last;
    const title=el("div","analysis-rate");
    title.append(el("strong","","3サイズのBTN EV　"+num(multi.ev[1])+"bb"),el("span","","CB計 "+pct(sum(multi.cb))));
    const box=table("BTN");
    const numbers=(name,fn,cls)=>box.append(row(name,fixed.map(fn),cls));
    box.append(row("損失 bb",fixed.map(v=>num(v.loss)),"emphasis",game.best));
    numbers("ポット比",v=>num(100*v.loss/data.pot,2)+"%");
    numbers("EV bb",v=>num(v.ev[1]));
    numbers("CB率",v=>rate(v.cb[0]));
    const popular=bets.indexOf(game.most);
    panel.append(title,box,button("役・ドロー・手札別のEV差 ›",()=>{
      selected=bets.indexOf(game.best);
      focus=true;
      render();
    },"text-button"),note("3サイズで最多のCBは"+game.most+"%（全体の"+rate(multi.cb[popular])+"）。固定時に計算上の損失が最も小さいのは"+game.best+"%です。"));
    const close=fixed.filter(v=>v.close);
    if (close.length) panel.append(el("p","caution",close.map(v=>v.pct+"%").join("・")+"固定と3サイズとの差は反復変動または改善幅の範囲内です。"));
    const response=table("BBの応答");
    for (const [i,name] of replies.entries()) response.append(row(name.startsWith("R")?name+"%":name,fixed.map(v=>rate(v.bb[0][i]))));
    panel.append(response,note("各サイズのCBを受けたときの割合です。Rはコール後のポットに対するレイズ幅です。"));
    if (fixed.some(v=>v.cb[0]<rareReach)) panel.append(el("p","caution","CB率が0.1%未満の列ではBBの応答は参考値です。"));
    const history=el("details"), past=table("損失 bb");
    for (const stage of game.history) past.append(row(stage.n+"回",stage.fixed.map(v=>num(v.loss))));
    past.append(row("変動",fixed.map(v=>num(v.drift))),row("改善幅",fixed.map(v=>num(v.gainSum))));
    const split=table("変化 bb");
    split.append(row("BBのEV",fixed.map(v=>num(v.bbChange))),row("レーキ",fixed.map(v=>num(v.rakeChange))));
    history.append(el("summary","","反復ごとの損失とレーキの変化"),past,
      note("変動は最後の2測定の差の絶対値です。改善幅は各条件で最適応答により増やせるEVを両席・両条件で足した参考値です。誤差の上限ではありません。"),
      split,note("固定時から3サイズ時を引いた変化です。BBのEVの増分とレーキの増分を足すとBTNの損失になります。"));
    panel.append(history);
  }
  function order(a,b) { return b.part-a.part; }
  function groupLink() {
    return [bets[selected],category,hand || (bucket?"g-"+encodeURIComponent(bucket):"")].filter(Boolean).join("/");
  }
  function comboName(combo) {
    const name=el("span","candidate-hand");
    name.append(...pair(combo));
    return name;
  }
  function costBreakdown(rows) {
    const label=category==="made"?"役":"ドロー";
    const list=costHands(target.board,rows,selected);
    const direct=category==="hands";
    const groups=direct?[]:costGroups(list,category);
    const chosen=hand && list.find(h=>h.combo.name===hand);
    if (hand && !chosen) throw Error("その手札はこのボードのBTNのレンジにありません。");
    if (chosen && !direct) bucket=chosen[category];
    const group=bucket && groups.find(g=>g.name===bucket);
    if (bucket && !group) throw Error("選んだ分類はこのボードにありません。");
    if (chosen) {
      const title=el("div","analysis-context");
      title.append(comboName(chosen.combo),el("span","",chosen.made+"・"+groupLabel("draw",chosen.draw)));
      const box=table("BTN");
      const cols=fn=>bets.map((_,i)=>fn(i+1));
      box.append(row("EV差 bb",cols(i=>num(chosen.ev[0]-chosen.ev[i])),"emphasis"),
        row("EV bb",cols(i=>num(chosen.ev[i]))),row("CB率",cols(i=>rate(chosen.cb[i]))),
        row(steps.at(-2)+"回の差",cols(i=>num(chosen.prior[0]-chosen.prior[i]))));
      const rates=el("div","hz-table");
      rates.append(row("3サイズ",bets.map(p=>p+"%"),"analysis-head"),row("CB率",chosen.split.map(rate)));
      panel.append(title,note("3サイズのEV "+num(chosen.ev[0])+"bb、CB計 "+rate(chosen.cb[0])+"。"),
        box,rates,note("EV差は3サイズ時のこの手のEVから固定時を引いた値です。BBの応答や後の戦略も変わるため、この手だけ打つ額を変えたときの損失とは異なります。"));
      return;
    }
    const sizes=el("div","segments small");
    bets.forEach((pct,i)=>sizes.append(press(button(pct+"%固定",()=>{selected=i;render();}),i===selected)));
    panel.append(sizes);
    if (!group) {
      const tabs=el("div","segments small");
      for (const [key,name] of [["made","役"],["draw","ドロー"],["hands","手札"]])
        tabs.append(press(button(name,()=>{category=key;query="";render();}),category===key));
      panel.append(tabs);
    } else {
      const total=el("div","analysis-rate");
      total.append(el("strong","",groupLabel(category,group.name)),el("span","","レンジの"+rate(group.weight)));
      panel.append(total,note("この分類のCB率は3サイズで"+rate(group.cb[0])+"、固定で"+rate(group.cb[selected+1])+"。平均EV差は"+num(group.loss)+"bbです。"));
    }
    const box=el("div","hz-table cost-groups");
    const byHand=direct || !!group;
    box.append(row(byHand?"手札":label,["割合","EV差 bb","寄与 bb"],"analysis-head"));
    const items=direct?list.sort(order):group?group.items.sort(order):groups;
    let limit=32;
    function fill() {
      box.replaceChildren(box.firstChild);
      const found=byHand && query ? items.filter(h=>[h.combo.hand,h.combo.name].some(s=>s.toLowerCase().includes(query))) : items;
      for (const h of found.slice(0,limit)) {
        const name=byHand?comboName(h.combo):groupLabel(category,h.name);
        const line=row(name,[rate(h.weight),num(h.loss),num(h.part,5)],"",undefined,()=>{
          if (byHand) hand=h.combo.name;
          else bucket=h.name;
          render();
        });
        if (h.part<0) line.lastChild.classList.add("least");
        box.append(line);
      }
      if (!found.length) box.append(note("該当する手札はありません。"));
      if (found.length>limit) box.append(button("さらに表示（"+limit+" / "+found.length+"）",()=>{
        limit+=48;
        fill();
      },"text-button"));
    }
    if (byHand && (direct || items.length>32)) {
      const search=el("input");
      search.type="search";
      search.placeholder="手札を検索　例　AJs、AhJh";
      search.setAttribute("aria-label","手札を検索");
      search.value=query;
      search.oninput=()=>{query=search.value.trim().toLowerCase();limit=32;fill();};
      panel.append(search);
    }
    fill();
    const diff=target[arm].history.at(-1).fixed[selected].loss;
    panel.append(note("全体の損失 "+num(diff)+"bb。EV差は3サイズから固定時を引いた値です。BTNレンジに占める割合を掛けると全体への寄与になります。"),box,
      note("負の値は固定時にEVが上がった手です。役とドローは同じレンジの別集計です。"));
  }
  function drawHands() {
    const wait=note("手札を読み込んでいます…");
    panel.append(wait);
    read(book.costHands[target.id]).then(data=>{
      if (!wait.isConnected || !dialog.open) return;
      if (data.source!==book.source || data.id!==target.id || !data[arm] ||
          data.steps.join()!==steps.join()) throw Error("手札の計算条件が一致しません。");
      costBreakdown(data[arm]);
      wait.remove();
      panel.append(definitions());
    }).catch(e=>{
      if (wait.isConnected && dialog.open) {
        wait.remove();
        panel.append(el("p","caution",e.message),button("再読み込み",()=>render(),"text-button"));
      }
    });
  }
  function render() {
    panel.replaceChildren();
    if (!all) {
      const heading=el("div","hz-boards");
      const back=hand?"手札一覧":bucket?"分類一覧":focus?"EV損失":"ボード別";
      heading.append(button("‹ "+back,()=>{
        if (hand) hand="";
        else if (bucket) {bucket="";query="";}
        else if (focus) {focus=false;query="";}
        else all=true;
        render();
      },"text-button"),flop(target));
      panel.append(heading);
    }
    const switcher=el("div","hz-picker"), sizes=el("div","segments small");
    switcher.append(el("span","secondary","リバーのベット"),sizes);
    for (const key of ["turn","river"]) {
      const available=all?summary[key]:target[key];
      const choice=press(button(label(key),()=>{arm=key;render();}),arm===key);
      choice.disabled=!available;
      sizes.append(choice);
    }
    if (summary.river) panel.append(switcher);
    else panel.append(note("リバーでのベットなし"+(all?"　"+boards.length+"／"+book.boards.length+"例を収録":"")));
    if (focus) drawHands();
    else {
      if (all) overview(); else detail();
      panel.append(definitions());
    }
    share(target.id,arm,all?"all":focus?groupLink():"","cost");
    dialog.scrollTop=0;
  }
  render();
}
