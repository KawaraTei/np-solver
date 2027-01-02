import { bb, color, gradient, pct, readJson, sortActions, seatText } from "./strategy.js";

const cache = new Map();
function load(file) {
  if (!cache.has(file)) cache.set(file,readJson("./data/"+file).catch(e=>{
    cache.delete(file);
    throw e;
  }));
  return cache.get(file);
}

export function probabilities(cell) {
  if (cell === -1) return null;
  if (Number.isInteger(cell)) return [0,1,2,3].map(i=>+(i===cell));
  return cell.map(n=>n/100000);
}

// Preserve the exact comparison, including the selected amount, scroll
// position and keyboard focus. The range never replaces the main tree.
export function openRaiseHands(box,trigger,ui,spot) {
  const {el,button,selected,tabs} = ui;
  const {opener,defender,open,three,four,kind,model,group} = spot;
  const dialog = box.closest("dialog"), offset = dialog.scrollTop;
  const prior = [...box.childNodes];
  let {hand,stage,sample} = spot;
  const root = el("div","raise-range");
  const back = button("‹ 金額比較",()=>{
    box.replaceChildren(...prior);
    dialog.scrollTop = offset;
    trigger.focus({preventScroll:true});
  },"text-button");
  const header = el("div","size-title");
  header.append(back);
  const body = el("div");
  root.append(header,body);
  box.replaceChildren(root);
  dialog.scrollTop = 0;
  back.focus({preventScroll:true});

  function draw({hands,rows}) {
    const samples = rows[sample];
    const index = samples.findIndex(p=>p.three===three && p.four===four);
    const record = (sample ? group.second : group).fixed[index];
    if (!record || record.three!==three || record.four!==four) throw Error("Unmatched raise amounts");
    const cells = samples[index].stages[stage];
    const over = [record.initial,record.reply,record.afterFour][stage];
    const moves = ["Fold","Call",stage ? "FourBet" : "ThreeBet","Jam"];
    const names = ["Fold","Call",stage ? "4B" : "3B","All-in"];
    const actions = sortActions({actions:moves.map((move,i)=>({move,i})).filter(a=>stage!==2 || a.i!==2)});
    const rate = cells.map(probabilities);
    const pair = opener+" "+bb(open)+" / "+defender+" "+bb(three)+" / "+opener+" "+bb(four);
    const stageNames = [defender+" 対Open",seatText(opener)+" 対3B",defender+" 対4B"];
    const target = el("div","raise-matrix");
    target.setAttribute("role","group");
    target.setAttribute("aria-label",stageNames[stage]+"のハンド別戦略");
    const detail = el("div","range-detail");
    detail.style.setProperty("--actions",actions.length);
    detail.setAttribute("aria-live","polite");
    function select(i,focus) {
      selected(target.children[hand],false).tabIndex = -1;
      selected(target.children[i],true).tabIndex = 0;
      if (focus) target.children[i].focus({preventScroll:true});
      hand = i;
      const head = el("div");
      head.append(el("strong","",hands[i]),el("span","","到達時"));
      detail.replaceChildren(head);
      for (const a of actions) {
        const unit = el("div");
        unit.style.setProperty("--choice",color(a));
        unit.append(el("span","",names[a.i]),el("strong","",rate[i] ? pct(rate[i][a.i]) : "—"),
          el("span","",pct(over[a.i])));
        detail.append(unit);
      }
      if (!rate[i]) detail.append(el("p","",hands[i]+"はレンジ外（前の行動が0.5%未満）"));
    }
    for (const [i,name] of hands.entries()) {
      const b = button(name,()=>select(i),"cell");
      b.tabIndex = -1;
      b.classList.toggle("absent",!rate[i]);
      b.style.background = rate[i] ? gradient(actions,a=>rate[i][a.i]) : "var(--empty)";
      const desc = rate[i] ? actions.map(a=>names[a.i]+" "+pct(rate[i][a.i])).join("、") : "レンジ外";
      b.setAttribute("aria-label",name+" "+desc);
      target.append(b);
    }
    target.onkeydown = e=>{
      const step = {ArrowUp:-13,ArrowDown:13,ArrowLeft:-1,ArrowRight:1}[e.key];
      if (!step) return;
      e.preventDefault();
      if (hand+step>=0 && hand+step<hands.length) select(hand+step,true);
    };
    select(hand,false);
    if (group.second) header.replaceChildren(back,tabs("レンジの標本",[[0,"標本1"],[1,"標本2"]],sample,
      id=>{sample=id;draw({hands,rows});}));
    const path = el("p","range-path",pair);
    const base=group.fixed[group.baseline];
    const standard=base.three===three && base.four===four;
    path.prepend(el("span","",standard?"標準額":"設定額"));
    body.replaceChildren(path,
      tabs("レンジの判断",stageNames.map((title,i)=>[i,title]),stage,id=>{stage=id;draw({hands,rows});}),
      target,detail,
      el("p","secondary",model+"・オープンレンジ固定。"+(kind.startsWith("field")?"途中の他席は全員フォールド。":"")+
        "到達時はこの判断まで進んだ全ハンドの平均です。"));
  }
  async function fetchData() {
    body.replaceChildren(el("p","secondary","レンジを読み込んでいます…"));
    try {
      const data = await load(group.rangeFile);
      if (data.opener!==opener || data.defender!==defender || data.kind!==kind || data.hands[hand]!==spot.name)
        throw Error("Mismatched range");
      draw(data);
    } catch {
      cache.delete(group.rangeFile);
      body.replaceChildren(el("p","secondary","この金額のレンジを読み込めませんでした。"),
        button("再試行",fetchData,"text-button"));
    }
  }
  fetchData();
}
