import { bb, ev, pct, readJson, responders, seats, seatText } from "./strategy.js";
import { openRaiseHands } from "./raise-hands.js";

const cache = new Map();
function signedDelta(n, aggregate = false) {
  if (n === 0) return "0.0000";
  const digits = aggregate && Math.abs(n) < .00005 ? 6 : 4;
  if (Math.abs(n) < .5 * 10 ** -digits)
    return (n < 0 ? ">−" : "<+") + (10 ** -digits).toFixed(digits);
  return (n < 0 ? "−" : "+") + Math.abs(n).toFixed(digits);
}

// Compare only replies to this exact 3-bet, using opener EV throughout.
// Never substitute the response to a nearby amount not in the grid.
export function fourBetAt(group, three, reference) {
  const best = g => g.picks.map(i => g.fixed[i]).find(p => p.three === three);
  const primary = best(group);
  if (!primary) return;
  const paired = group.ranked?.find(p => p.three === three);
  const four = paired?.four ?? primary.four;
  const samples = (paired ? [group,group.second] : [group]).map(g => {
    const top = best(g);
    const chosen = g.fixed.find(p => p.three === three && p.four === four);
    const base = reference ? g.fixed.find(p => p.three === reference[0] && p.four === reference[1])
      : g.fixed[g.baseline];
    if (!base) throw Error("Missing reference amount");
    return { best:top.four, loss:top.openerEv-chosen.openerEv,
      delta:base.three === three ? chosen.openerEv-base.openerEv : null };
  });
  return {three,four,samples,maxLoss:Math.max(...samples.map(s => s.loss))};
}

function load(opener) {
  if (!cache.has(opener))
    cache.set(opener, readJson("./data/" + opener + "-sizes.json").then(report => {
      if (report.opener !== opener || report.stack !== 100) throw Error("Mismatched opener");
      return report;
    }).catch(e => { cache.delete(opener); throw e; }));
  return cache.get(opener);
}

function tabGroup(box, { el, button, selected }) {
  return (title, rows, active, change) => {
    const group = el("div", "segments");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", title);
    for (const [id,label] of rows) group.append(selected(button(label, () => {
      if (id === active) return;
      change(id);
      box.querySelector('[aria-label="' + title + '"] [aria-pressed="true"]')?.focus({preventScroll:true});
    }), active === id));
    return group;
  };
}

function sizeTable(el,title,headings,rows) {
  const grid = el("table");
  grid.setAttribute("aria-label", seatText(title));
  const head = grid.createTHead().insertRow();
  for (const h of headings) head.append(el("th","",h));
  const body = grid.createTBody();
  for (const {values, base} of rows) {
    const tr = body.insertRow();
    if (base) tr.className = "standard";
    for (const value of values) {
      const cell = tr.insertCell();
      if (value != null) cell.append(seatText(value));
    }
  }
  return grid;
}

function commonAmounts({el,shared},select,seat,answering) {
  if (!shared) return;
  const options=kind=>shared[kind].filter(r=>r.seat===seat && (r.action!=="3bet")===answering);
  if (!options("field").length) return;
  const panel=el("details","seat-options");
  const title=seat+(answering?"の4ベットを統一する場合":"の3ベットを1額にする場合");
  const summary=el("summary","",title);
  const note=text=>el("p","secondary",text);
  const ruleName=r=>r.rule==="min"?"最低額":r.rule+"倍";
  function render(kind) {
    const controls=select("共通額の計算条件",[["field","他席あり"],["direct","2人のみ"]],kind,render);
    const optionsHere=options(kind);
    const rows=optionsHere.filter(r=>r.amounts);
    const content=[summary,controls,note("簡易計算・2標本。金額とEV差はbb。")];
    const rivalRange=r=>r.rivals[0]+"〜"+r.rivals.at(-1);
    if (rows.length) {
      content.push(sizeTable(el,title,answering?["4Bの基準","最大差","増加分"]:["相手","3B額","最大差","増加分"],
        rows.map(r=>({values:[...(answering?[r.action==="4bet"?bb(r.rule):ruleName(r)]:[rivalRange(r),r.rule]),
          r.worst.toFixed(4),r.extra.toFixed(4)]}))));
    }
    if (answering) {
      const relative=rows.find(r=>r.action==="4bet-rule");
      if (relative) {
        const amounts=el("div","seat-totals");
        amounts.append(el("strong","",ruleName(relative)+"で返す額"));
        relative.rivals.forEach((s,i)=>amounts.append(el("span","",s+"に"+bb(relative.amounts[i]))));
        content.push(amounts);
      }
      if (!rows.some(r=>r.action==="4bet")) content.push(note("全員の標準3ベットに共通する4ベット総額は測定していません。"));
    } else if (seat==="BB" && rows.length===2)
      content.push(note("下の行はSBに対してだけ別の額を使える場合です。"));
    if (rows.length) content.push(note("最大差は各条件の最高EVからの最大損失。増加分は、相手別に額を選ぶ場合に比べて損失が最も増えた相手での差です。"));
    panel.replaceChildren(...content);
  }
  render("field");
  return panel;
}

export function guidePanel(rows, opener, actor, controls, inspect) {
  const { el, button } = controls;
  const box = el("div","size-panel size-guide");
  const select = tabGroup(box,controls);
  const choices = key => seats.filter(s => rows.some(r => r[key] === s));
  const current = {
    opener:choices("opener").includes(opener) ? opener : choices("opener")[0],
    defender:seats.indexOf(actor) > seats.indexOf(opener) && choices("defender").includes(actor)
      ? actor : "BB"
  };
  let mode = actor === opener && current.opener === opener ? "opener" : "defender";
  let standardThree = true;
  function draw() {
    const answering = mode === "opener" && standardThree;
    const visible = rows.filter(r => mode === "all" || r[mode] === current[mode]);
    const filter = select("サイズ表の表示",[["defender","3ベット側"],["opener","オープン側"],["all","全局面"]],
      mode, key => { mode = key; draw(); });
    const tabs = mode === "all" ? [] : [select("自分の席",choices(mode).map(s => [s,s]),
      current[mode],s => { current[mode] = s; draw(); })];
    if (mode === "opener") tabs.push(select("相手の3ベット額",[[true,"標準3Bへの4B"],[false,"両方の額を選ぶ"]],
      standardThree,v => { standardThree = v; draw(); }));
    const table = el("div","guide-list");
    const head = el("div","guide-row guide-head");
    const stack = (top,lower) => {
      const cell = el("span","",top);
      cell.append(el("small","",lower));
      return cell;
    };
    if (answering) head.append(stack("相手の3B","席と標準額"),stack("4B候補",current.opener),stack("4B標準","レンジ表"));
    else head.append(stack("オープン → 3B","席と初手額"),stack("計算候補","3B → 4B"),stack("レンジ表","3B → 4B"));
    table.append(head);
    for (const row of visible) {
      const {opener,defender,open,kind,samples,standard,reply} = row;
      const pick = answering ? [standard[0],reply] : row.pick;
      const b = button(null,() => inspect(row,b,answering ? pick[0] : null),"guide-row");
      const label = kind === "field-fine" ? "他席+精細" : kind === "field" ? "他席あり" :
        kind === "fine" ? "2人精細" : "2人のみ";
      b.append(stack(answering ? defender+" "+bb(pick[0]) : opener+" "+open+" → "+defender,label+" · "+samples+"標本"),
        el("strong","",answering ? bb(reply) : pick.join(" → ")),
        el("span","",answering ? bb(standard[1]) : standard.join(" → ")));
      b.setAttribute("aria-label",seatText(opener)+" "+bb(open)+"に対する"+defender+"の3ベット "+bb(pick[0])+
        "、"+seatText(opener)+"の4ベット "+bb(pick[1])+"。"+label+"・"+samples+"標本。レンジ表 "+standard.join("、")+"bb。EVを比較");
      table.append(b);
    }
    const common=(mode==="defender" || answering) && commonAmounts(controls,select,current[mode],answering);
    const separate=el("h3","separate-sizes","相手別の候補");
    separate.append(el("span","","各行の条件で計算"));
    box.replaceChildren(filter,...tabs,...(common?[common,separate]:[]),el("p","secondary",answering ?
        current.opener+" "+bb(visible[0].open)+"オープン。相手の標準3ベットに返す4ベットです。行を押すと3ベット額を変更できます。" :
        "間の席はフォールド。3ベット → オープンした席の4ベット。投入済みを含む合計額（bb）です。"),
      table,el("p","secondary","レンジ表は標準額で計算しています。候補は比較した額と計算条件によって変わります。行を押すとEVを比較できます。"));
  }
  draw();
  return box;
}

export function sizePanel(opener, actor, name, hand, controls, startThree = null) {
  const { el, button, selected } = controls;
  const box = el("div", "size-panel");
  const tabs = tabGroup(box,controls);
  let defender = actor === opener ? "BB" : actor;
  let individual = false;
  let comparingDeals = false;
  let anchorsOnly = false;
  let model = 0, sample = 0, amount = startThree;
  const answering = startThree != null;
  const note = text => el("p", "secondary", text);
  const table = (title,headings,rows)=>sizeTable(el,title,headings,rows);
  function switcher(data, active) {
    return data.opens && data.raises ? [tabs("比較する額", [["opens","オープン"], ["raises","3ベット・4ベット"]],
      active, id => id === "opens" ? showOpens(data) : showRaises(data))] : [];
  }
  function showOpens(data) {
    const anchors = data.opens.filter(r=>r.anchor);
    const expanded = anchors.length < data.opens.length;
    const opens = anchorsOnly ? anchors : data.opens;
    const positions = responders(opener);
    const standard = opens.find(r => r.baseline);
    const hasLimp = opener === "SB";
    const redraw = () => showOpens(data);
    const pick = seat => ({details}) => {
      const r = details[seat];
      return { call: individual ? r.call[hand] : r.shares[1],
        raise: individual ? r.raise[hand] : r.shares[2],
        value: individual ? r.handEv[hand] : r.ev, to:r.to, four:r.four };
    };
    const first = pick(opener);
    const reply = pick(defender);
    const start = row => bb(row.amount) + (row.baseline ? " *" : "");
    const head = el("div","size-title");
    head.append(el("h3","",opener + "の初手"), tabs("頻度とEVの対象", [[false,"到達時"], [true,name]],
      individual, id => { individual = id; redraw(); }));
    const amounts = expanded ? [tabs("表示するオープン額",
      [[false,"全"+data.opens.length+"額"],[true,"5席の標準"+anchors.length+"額"]],
      anchorsOnly,id=>{ anchorsOnly = id; redraw(); })] : [];
    const open = table(opener + "の初手", ["額","オープン",...(hasLimp ? ["リンプ"] : []),"EV (bb)","EV差"],
      opens.map(row => {
        const { raise, call, value } = first(row);
        return { base:row.baseline, values:[start(row),pct(raise),...(hasLimp ? [pct(call)] : []),
          ev(value),row.baseline ? "—" : signedDelta(value - first(standard).value,!individual)] };
      }));
    const paired = [];
    if (standard.second) {
      const detail = el("details","opening-check");
      detail.open = comparingDeals;
      detail.ontoggle = () => { if (detail.isConnected) comparingDeals = detail.open; };
      const second = r => individual ? r.second.handEv[hand] : r.second.ev;
      const title = opener + (individual ? "の" + name : "の初手") + " · 標準との差（bb）";
      const tested = opens.filter(r=>r.second);
      detail.append(el("summary","","配札を替えたときのEV差"+(individual?"":"と頻度")),el("h3","",title),
        table(title, ["額","標本1","標本2"],tested.map(r=>({
          values:[start(r),signedDelta(first(r).value - first(standard).value,!individual),
            signedDelta(second(r) - second(standard),!individual)]
        }))),
        note("上の表が標本1です。"+(expanded
          ? "全額と5席の標準額でそれぞれ初手の平均EV上位2額と、この席の標準額を解き直しました。"
          : "初手の平均EV上位2額と標準額を解き直しました。")+
          "各列でその標本の標準額を0とします。"));
      if (!individual) {
        const label = opener+"のオープンとBBの応答";
        detail.append(el("h3","",label),
          table(label, ["額","標本","オープン","BBコール","BB 3B"],tested.flatMap(r=>
            [[r.details[opener].shares,r.details.BB.shares],[r.second.shares,r.secondBB]].map(([op,bb],i)=>({
              base:r.baseline,values:[start(r),String(i+1),pct(op[2]),pct(bb[1]),pct(bb[2])]
            })))),
          note("BBは通常のオープンに直接応答したときの頻度です。3Bにはオールインを含みます。"));
      }
      paired.push(detail);
    }
    const action = el("div","size-title");
    action.append(el("h3","",defender + "の応答" + (individual ? " · " + name : "")));
    const select = positions.length > 1 ? tabs("応答する席",positions.map(s => [s,s]),defender,
      seat => { defender = seat; redraw(); }) : null;
    const response = table(defender + "の応答", ["初手","3B / 4B","コール","3B率","EV (bb)"],
      opens.map(row => {
        const { to, four, call, raise, value } = reply(row);
        return { base:row.baseline, values:[start(row), to + " / " + four,
          defender === "BB" ? pct(call) : "—",pct(raise),ev(value)] };
      }));
    const rule = defender === "BB" ? (hasLimp ? "SBのオープンに対するBBの判断です。" :
      "間の席は全員フォールド。コールできるのはBBのみ。") :
      "基本表で" + defender + "はコールを選べません。3ベットすると後ろの席の参加は終了します。";
    const info = el("details");
    info.append(el("summary","","計算条件とEVの基準"), note(
      "オープンに合わせて3ベット額、次に4ベット額を同じ倍率で動かし、各段階で0.1bbに丸めます。"
      + (hasLimp ? "リンプ後のアイソレイズは固定です。" : "")
      + "各額で基本表を初手から別々に解きました。"),
      note("各席でフォールドを0bbとします。到達時は、その局面に来たハンドで重み付けします。"),
      note("EV差は丸める前の値から計算します。小さな差は配札や反復数によって逆転することがあります。"));
    box.replaceChildren(...switcher(data,"opens"), head, ...amounts, open, note("両表のEVは行動前の期待値です。フォールドを含む全行動を集計し、EV差は標準額（*）と比較します。"),
      note("基本表で3ベット・4ベットの倍率を維持。"),...paired,
      action, ...(select ? [select] : []), response, note("3B / 4B は合計額（bb）。3B率はオールインを含みます。"),
      note(rule), ...(individual ? [note(name + "を持つ場合を各席で別々に集計しています。")] : []), info);
  }
  function showRaises(data) {
    const { open, models } = data.raises;
    const { kind, groups, chance, accuracy } = models[model];
    const field = kind.startsWith("field"), fine = kind.endsWith("fine");
    const hasFine = models.some(m => m.kind === "fine");
    const full = models.some(m => m.kind === "field-fine");
    const label = k => k === "field-fine" ? "他席あり・精細" :
      k === "field" ? (full ? "他席あり・簡易" : hasFine ? "他席あり" : "他の席を含む") :
      k === "fine" ? "2人・精細" : hasFine ? "2人・簡易" : "2人のみ";
    const group = groups[defender], paired = group.ranked?.[0];
    const { fixed, selected:top, picks, robust, baseline } = sample && paired ? group.second : group;
    const best = fixed[top], base = fixed[baseline];
    const lines = picks.map(i => fixed[i]);
    const requested = amount ?? (answering ? base.three : paired?.three ?? best.three);
    const active = lines.find(p => p.three === requested);
    const pair = p => defender + " " + bb(p.three) + " → " + seatText(opener) + " " + bb(p.four);
    const diff = (a,b) => a === b ? "—" : signedDelta(a-b);
    const reset = () => { amount = null; showRaises(data); };
    const seats = responders(opener);
    const controls = switcher(data,"raises");
    if (seats.length > 1) controls.push(tabs("3ベットする席",seats.map(s => [s,s]),defender,
      s => { defender = s; reset(); }));
    if (models.length > 1) {
      const conditions = tabs("参加する席と計算条件",models.map((m,i) => [i,label(m.kind)]),
        model,i => { model = i; showRaises(data); });
      if (full) conditions.classList.add("all-models");
      controls.push(conditions);
    }
    if (answering || !active) {
      const amounts = tabs("相手の3ベット額",lines.map(p => [p.three,String(p.three)]),requested,
        t => { amount = t; showRaises(data); });
      amounts.classList.add("four-amounts");
      controls.push(el("p","sample-best",defender+"の3ベット額（bb）"),amounts);
    }
    if (!active) {
      box.replaceChildren(...controls,note(label(kind)+"では"+defender+"の"+bb(requested)+
        "は未計算です。別の額を選ぶか、計算条件を戻してください。"));
      return;
    }
    const choice = fourBetAt(group,active.three);
    const fours = fixed.filter(p => p.three === active.three);
    function rangeButton(title,p,stage,cls) {
      const b = button(title,()=>openRaiseHands(box,b,{el,button,selected,tabs},{
        group,opener,defender,open,kind,model:label(kind),hand,name,stage,
        three:p.three,four:p.four,sample:paired ? sample : 0
      }),cls);
      b.setAttribute("aria-label",pair(p)+"のレンジを見る");
      return b;
    }
    const headline = el("div","raise-choice");
    headline.append(el("p","",opener + " " + bb(open) + (paired ? " · 2標本での候補" : " に対する候補") +
        " · " + label(kind)),el("strong","",pair(paired ?? best)));
    const individualResults = [];
    const pickedThree = (paired ?? best).three;
    if (pickedThree === lines.at(-1).three)
      individualResults.push(note(bb(pickedThree)+"は比較した3ベットの上限です。さらに大きい額との優劣は未確認です。"));
    else if (pickedThree === lines[0].three && pickedThree > 2*open-1)
      individualResults.push(note(bb(pickedThree)+"は比較した3ベットの下限です。さらに小さい額との優劣は未確認です。"));
    if (paired) {
      const method = el("details");
      method.className = "size-method";
      method.open = !!box.querySelector(".size-method[open]");
      method.append(el("summary","","ほかの金額と選び方"),
        table("2標本での最大差", ["3B","4B",defender+"の差",opener+"の差"],
          [...group.ranked].sort((a,b) => a.three-b.three).map(p => ({base:p === paired,
            values:[p.three,p.four,p.defenderLoss.toFixed(4),p.openerLoss.toFixed(4)]}))),
        note("首位からの最大差と合計額をbbで表示。オープンレンジを固定し、配札の標本を替えて2回計算しました。"),
        note("3ベットは、"+opener+"が自身のEVを最大にする4ベットを返す場合と、"+defender+
          "のEVを最小にする額を返す場合を比較。2標本の計4条件で、各首位からの最大のEV差が最小の額を選びました。"),
        note("4ベットはその3ベットに対し、2標本で"+opener+"の首位からの最大のEV差が最小の額です。"));
      const bySample = el("div","size-title");
      bySample.append(el("h3","","標本別の結果"),tabs("配札の標本",[[0,"標本1"],[1,"標本2"]],sample,
        s => { sample = s; showRaises(data); }));
      individualResults.push(note("首位からの最大差（bb）　3B "+paired.defenderLoss.toFixed(4)+
        " / 4B "+paired.openerLoss.toFixed(4)),method,bySample,
        el("p","sample-best","この標本の首位　"+pair(best)));
      if (group.agreement) {
        const ref=data.raises.reference, study=el("details","size-agreement");
        study.open=!!box.querySelector(".size-agreement[open]");
        const link=el("a","",ref.name);
        link.href=ref.url;
        link.target="_blank";
        link.rel="noopener noreferrer";
        const source=note(ref.estimated?"公開図の色幅から推定。出典　":"出典　");
        source.append(link);
        const rows=group.agreement[sample], labels=["標準","4Bのみ","両方"];
        const fmt=v=>v==null?"—":pct(v);
        const title=el("summary","",opener+"オープン → "+defender+" · 公開図との差");
        title.append(el("span",""," · 標本"+(sample+1)));
        study.append(title,
          note("「4Bのみ」は4B額だけ、「両方」は3Bと4Bの額をEVで選び直した場合です。額が変わっても同じ公開図と比べます。"),
          el("h3","","ハンドの一致度"),
          table("公開図との一致度",["条件","3B / 4B","コール","レイズ"],
            rows.map(({three,four,scores},i)=>({values:[labels[i],three+" / "+four,fmt(scores[2]),fmt(scores[3])]}))),
          note("金額は合計bb。各行動で重なるコンボ数を、計算と公開図の平均コンボ数で割った値です。レイズはオールインを含みます。"),
          el("h3","","公開図との差（コンボ）"),
          table("公開図より多いフォールド・コールと足りないレイズ",["条件","降り過ぎ","コール過多","レイズ不足"],
            rows.map(({gaps:g},i)=>({values:[labels[i],...[g.extraFold,g.extraCall,g.missingRaise].map(v=>v.toFixed(1))]}))),
          note("1,326コンボで手ごとに数え、別の手で生じた逆方向の差は引きません。"),source);
        individualResults.push(study);
      }
    }
    function compare(list, pick, key, spread) {
      const runner = list.filter(p => p !== pick).sort((a,b) => b[key]-a[key])[0];
      const gap = pick[key] - runner[key];
      const widths = [pick[spread],runner[spread]];
      if (widths.includes(null)) return "次点との差 " + gap.toFixed(4) + "bb";
      const width = Math.max(...widths);
      return (gap <= width ? "僅差 · " : "") + "次点との差 " + gap.toFixed(4) + "bb / 直近の変動 " + width.toFixed(4) + "bb";
    }
    function choose(line) {
      const b = selected(button(String(line.three), () => {
        amount = line.three;
        showRaises(data);
        box.querySelector(".pick-three[aria-pressed=true]")?.focus({preventScroll:true});
        box.querySelector(".four-replies")?.scrollIntoView({block:"nearest"});
      }, "pick-three"), line === active);
      b.setAttribute("aria-label",bb(line.three)+"への4ベットを比較");
      return b;
    }
    const grid = table(defender+"の3ベット額",["3B","4B","3B率",defender+" EV","EV差"],
      lines.map(p => ({base:p === best,values:[choose(p),p.four,pct(p.initial[2]),
        ev(p.defenderEv),diff(p.defenderEv,best.defenderEv)]})));
    grid.className = "three-options";
    const detail = el("section","four-replies");
    detail.append(el("p","secondary",label(kind)+(paired ? " · 標本"+(sample+1) : "")),
      el("h3","",defender+" "+bb(active.three)+"への"+opener+"の応答"));
    if (paired && !answering) detail.append(note("2標本での4ベット候補 "+bb(choice.four)+"。表の強調行はこの標本の首位です。"));
    detail.append(
      table(opener+"の4ベット額",["4B","Fold","Call","4B率","All-in","EV差"],
        fours.map(p => ({base:p === active,values:[group.rangeFile ? rangeButton(p.four,p,1,"pick-four") : p.four,
          pct(p.reply[0]),pct(p.reply[1]),
          pct(p.reply[2]),pct(p.reply[3]),diff(p.openerEv,active.openerEv)]}))),
      note(compare(fours,active,"openerEv","openerSpread")),
      note("EV差は"+opener+"のオープン直後の最高EVが基準です。応答率は3ベットが"+opener+"に戻ったときの値です。"));
    if (group.rangeFile) {
      detail.classList.add("with-ranges");
      detail.querySelector("table").before(note("4B額を押すと、その組のレンジが開きます。"));
    }
    if (paired) {
      const cell = detail.querySelector("tbody").rows[fours.findIndex(p => p.four === choice.four)].cells[0];
      cell.classList.add("four-pick");
      cell.setAttribute("aria-label",bb(choice.four)+"、2標本での候補");
    }
    const info = el("details");
    info.className = "size-help";
    info.open = !!box.querySelector(".size-help[open]");
    info.append(el("summary","","計算条件と差の読み方"),
      note(opener+"のオープンレンジは固定。3ベットごとに"+opener+"のEVが最大になる4ベットを選び、次に"+defender+"のEVで比べます。各額は別々に計算しました。"),
      note(field ? "他の席も順番に応答し、コール、スクイーズ、コールド4ベットが可能です。オープナーを含め3人参加すると新規参加を締め切ります。"
        : opener+"と"+defender+"の2人に限定。他の席のフォールドから得られる情報は使いません。"),
      note("直近の変動は上位2額のうち最後の3回でEVの最大値と最小値の差が大きい方。次点との差がその範囲内なら僅差と表示します。誤差の上限ではありません。"),
      note("4ベットごとの"+defender+"の最低EVを比べると、3ベットは"+bb(fixed[robust].three)+"が最高です。"),
      note("フロップの手札"+chance.flops+"群・公開ボード"+(chance.publicFlops ?? 1)+"群・ターン各"+chance.turns+"群。2人ポット"+(accuracy.headsUp ?? accuracy.postflop)
        +"反復、コール後のEVの更新"+accuracy.rounds+"回。候補外のサイズや分類の違いで順位は変わります。"));
    if (answering) {
      const current = choice.samples[paired ? sample : 0];
      headline.replaceChildren(el("p","",opener+" "+bb(open)+" → "+defender+" "+bb(active.three)+
        (active.three === base.three ? "（標準）" : "")),
        el("strong","",opener+"の4ベット候補　"+bb(choice.four)));
      const how = paired ? [note("2標本の首位は"+choice.samples.map(s => bb(s.best)).join(" / ")+
          "。首位からの最大EV差が最小の額を選びました。最大差 "+choice.maxLoss.toFixed(4)+"bb。"),
        tabs("配札の標本",[[0,"標本1"],[1,"標本2"]],sample,s => { sample = s; showRaises(data); })] : [];
      const delta = current.delta == null ? [] : [note("EV差（候補 − 標準"+bb(base.four)+"） "+
        signedDelta(current.delta)+"bb")];
      detail.querySelector("h3").after(note("この標本の首位 "+bb(current.best)),...delta);
      if (group.rangeFile) headline.append(rangeButton("この候補のレンジ",choice,1,"range-link"));
      box.replaceChildren(...controls,headline,...how,detail,
        note("各額で戦略を解き直した比較です。表示のない3ベット額は未計算です。"),info);
      return;
    }
    if (group.rangeFile) headline.append(rangeButton("この候補のレンジ",paired ?? best,0,"range-link"));
    box.replaceChildren(...controls,headline,...individualResults,note(compare(lines,best,"defenderEv","defenderSpread")),
      ...(fine ? [note("フロップを細かく分類し、反復を増やしました。"+
        (full ? "簡易と同じ額を比較しています。" : ""))] : []),
      note("金額の組ごとに別々に計算。各3Bに対して"+opener+"のEVが最高の4Bを選び、"+defender+"の行動前EVを比べます。単位はbbです。"),
      grid,note("EV差は表内の最高値が基準です。3B額を押すと4Bの比較に移ります。3B・4B率はオールインを除きます。"),
      note("参考 · 両者を標準額（"+pair(base)+"）に固定した場合の"+defender+" EVは "+ev(base.defenderEv)+"bbです。"
        + (lines.includes(base) ? "" : "4Bの条件が表と異なります。")),
      detail,info);
  }
  function fetchData() {
    box.replaceChildren(note("比較を読み込んでいます…"));
    load(opener).then(data => {
      if (data.raises && (actor !== opener || !data.opens)) showRaises(data);
      else showOpens(data);
    }).catch(() => {
      box.replaceChildren(note("サイズ比較を読み込めませんでした。"), button("再試行", fetchData, "text-button"));
    });
  }
  fetchData();
  return box;
}
