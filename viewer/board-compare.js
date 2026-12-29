import { pct, bb } from "./strategy.js";
import { label, rareReach } from "./board-data.js";
import { blocks, cards } from "./river-cards.js";
import { features, showdownByReply } from "./board-study.js";
import { blockerTable } from "./board-blockers.js";
import { reading } from "./board-notes.js";
import { guideMetrics, guidePath, readGuidePath, renderGuide } from "./board-guide.js";
import { actions, rates, selection, split, advantage, improvement, across, experiments, cbChange, cbProfile, cbConditions, replyProfile, handReplies, trend, firstAction } from "./board-horizon.js";

function signed(n,digits=1) {
  if (n==null) return "—";
  const v=Math.abs(n).toFixed(digits);
  return (+v===0?"":n>0?"+":"−")+v;
}
const points=n=>n==null?"—":signed(n*100);
const ev=n=>n.toFixed(3);
const heads={made:"役",draw:"ドロー",combo:"手札"};
const groupLabel=(axis,name)=>axis==="draw" && name==="該当なし"?"ドローなし":name;
const frequency=n=>n>0 && n<rareReach?"<"+pct(rareReach):pct(n);

export async function horizonPanel(ui,index,hand,experiment) {
  const {book,example,dialog,modal,read,card,pair,el,button,press}=ui;
  const share=(id,move,combo)=>ui.share(id,move,combo,experiment.route);
  let subjects=book.boards.filter(b=>b[experiment.file]);
  const panel=el("div","analysis horizon");
  const note=t=>el("p","secondary",t);
  const title="リバーの先読み比較";
  let target, data, counts, stage, previous, options, decision, report, changes;
  let axis="made", group, pick, limit=18, position=0, listPosition=0, query="";
  let profiles, holdings, mode=0, lastSize=0;
  let blockerOrigin;
  let fromGuide=false, showActionEV=false;
  const guideState={key:"cb",sorted:false,listTop:null,detailTop:0};
  const response=()=>index!==decision.slot;
  const facing=()=>options[decision.slot];
  const rare=()=>Math.min(...report.rate,...rates(stage,facing()))<rareReach;
  const slots=()=>options.filter((o,i)=>o.slot===i);
  const sizes=()=>data.menu.flop.cbet;
  const subjectName=()=>response()?facing().name+"に対するBBの応答":"BBチェック後のBTN";
  const cache=new Map();
  const holder=c=>{const span=el("span","candidate-hand");span.append(...pair(c));return span;};
  const bar=p=>{
    const n=el("span","portion",frequency(p));
    n.style.setProperty("--share",100*p+"%");
    return n;
  };
  function row(cls,columns,fn) {
    const r=fn?button("",fn,cls):el("div",cls);
    for (const c of columns) r.append(typeof c==="string"?el("span","",c):c);
    return r;
  }
  function table(name,extra="") {
    const box=el("div","hz-table "+extra);
    const last=data.later.bets[0]+"%あり";
    box.append(row("hz-row analysis-head",[name,"なし",last,"差 pt"]));
    return box;
  }
  function values(name,p,fn) {
    const delta=p.includes(null)?null:p[1]-p[0];
    const cls=delta>.0005?"positive":delta<-.0005?"decrease":"";
    return row("hz-row",[name,...p.map(v=>v==null?"—":bar(v)),el("span",cls,delta==null?"—":points(delta))],fn);
  }
  function subjectsBar() {
    const controls=el("div","hz-boards");
    controls.append(flop(target));
    if (changes && reading(target)) controls.append(button("解説 ›",()=>guide(),"text-button"));
    if (subjects.length>1) controls.append(button("ボード別の差（"+subjects.length+"）›",()=>compare(),"text-button"));
    return controls;
  }
  function experimentBar(detail="",filter="") {
    const available=experiments.filter(e=>target[e.file]);
    const controls=el("div","segments small hz-experiments");
    if (available.length===1) {
      controls.className="secondary";
      controls.textContent="CB "+sizes().join("%・")+"%"+(sizes().length===1?"固定":"");
      return controls;
    }
    for (const e of available) {
      const fixed=e===experiments[0];
      const name=fixed?"CB "+book.menu.bets[0]+"%固定":"CB "+book.menu.bets.length+"サイズ";
      controls.append(press(button(name,()=>{
        if (e===experiment) return;
        blockerOrigin=null;
        fromGuide=false;
        if (fixed) {
          lastSize=decision.slot;
          if (mode>=2) mode=0;
        }
        // Keep the same response or bet, at the remembered size when
        // returning to the wider tree. Recompute both conditional ranges.
        index=index-decision.slot+(fixed?0:lastSize);
        profiles=holdings=null;
        experiment=e;
        subjects=book.boards.filter(b=>b[e.file]);
        load(target,detail,filter).catch(err=>panel.replaceChildren(note(err.message)));
      }),e===experiment));
    }
    return controls;
  }
  function flop(b) {
    const f=el("span","candidate-hand");
    f.append(...b.cards.slice(0,3).map(c=>card(c,true)));
    f.setAttribute("aria-label",b.type+" "+b.cards.slice(0,3).join(" "));
    return f;
  }
  async function load(b,combo="",filter="") {
    if (!b) throw Error("比較できるボードがありません。");
    fromGuide=false;
    guideState.trends=false;
    target=b;
    panel.replaceChildren(note("比較表を読み込んでいます…"));
    modal(title,panel);
    let files;
    try { files=await Promise.all([read(b[experiment.file]),read(b.equityFile)]); }
    catch (err) {
      if (panel.isConnected && dialog.open && target===b)
        panel.replaceChildren(note(err.message),button("再読み込み",()=>load(b,combo,filter),"text-button"));
      return;
    }
    if (!panel.isConnected || !dialog.open || target!==b) return;
    [data,counts]=files;
    if (data.source!==book.source || data.version!==1 || data.board.join("")!==b.cards.slice(0,3).join(""))
      throw Error("先読み比較のフロップかレンジが一致しません。");
    stage=data.stages.at(-1);
    previous=data.stages.at(-2);
    options=actions(stage.turn);
    changes=sizes().length>1?cbChange(stage.turn,stage.river):null;
    cache.clear();
    const [view,key,display,groupView]=combo.split("/");
    if (view==="guide" && changes && subjects.some(reading)) {
      const list=key==="list";
      readGuidePath(guideState,combo.split("/").slice(list?2:1));
      await guide(list || !reading(b));
    } else if (view==="guide") {
      panel.replaceChildren(note("この計算条件の解説はありません。"),button("比較表を開く",()=>choose(0),"text-button"));
    } else if (view==="example") {
      fromGuide=!!changes && !!reading(b);
      readGuidePath(guideState,combo.split("/").slice(2));
      choose(index,key);
    } else if (view==="boards") {
      setAction(index);
      mode=display==="replies" && changes?3:display==="sizes" && changes?2:display==="hands"?1:0;
      await compare(decodeURIComponent(key??""),true,groupView);
    } else if (view==="group") {
      const category=decodeURIComponent(key??"");
      if (!/^(made|draw):.+$/.test(category)) throw Error("比較する分類を確認してください。");
      choose(index,"",category);
    } else if (view==="hand") {
      setAction(index);
      pick=report.pairs.find(p=>p.combo.name===key);
      if (!pick) throw Error("この判断に含まれない手札です。");
      await compareHand(pick.combo,display==="prior");
    } else choose(index,combo,filter);
  }
  function setAction(i) {
    index=i;
    decision=options[i];
    if (!decision) throw Error("比較するアクションを確認してください。");
    if (!cache.has(i)) cache.set(i,selection(stage,decision,counts,previous));
    report=cache.get(i);
  }
  function choose(i,combo="",filter="") {
    guideState.trends=false;
    setAction(i);
    if (!combo) {blockerOrigin=null;fromGuide=false;}
    group=null;
    limit=18;
    query="";
    position=listPosition=0;
    pick=combo?report.pairs.find(p=>p.combo.name===combo):null;
    if (combo && !pick) throw Error("この判断に含まれない手札です。");
    if (filter) {
      const [kind,name]=filter.split(":");
      axis=kind;
      group=split(report.pairs,axis).find(g=>g.name===name);
      if (!group) throw Error("このボードには指定した分類の手札がありません。");
    }
    render();
  }
  async function guide(list=false,restore=false) {
    const current=target;
    if (!await summaries(()=>guide(list,restore)) || target!==current) return;
    fromGuide=false;
    guideState.trends=false;
    blockerOrigin=null;
    panel.replaceChildren();
    modal("先読み解説",panel);
    const open=b=>load(b,"guide"+guidePath(guideState)).catch(err=>panel.replaceChildren(note(err.message)));
    const hand=(i,combo)=>{
      guideState.detailTop=dialog.scrollTop;
      guideState.lastHand=Array.from(panel.querySelectorAll(".guide-hands button")).indexOf(document.activeElement);
      fromGuide=true;
      modal(title,panel);
      choose(i,combo);
    };
    const trends=({column,reply})=>{
      guideState.trends=true;
      mode=reply==null?2:3;
      setAction(reply??(column?slots()[column-1].slot:0));
      modal(title,panel);
      compare("",false,column??0);
    };
    renderGuide({panel,el,button,press,dialog,flop,holder,note,table,values,points,profiles,subjects,target,stage,options,
      metrics:guideMetrics(sizes(),data.menu.raisePot),later:data.later.bets[0],stack:book.stack,
      open,detail:guide,hand,trends,ordinaryLink:ui.ordinaryLink,
      overview:()=>{modal(title,panel);choose(cbProfile(profiles.find(p=>p.id===target.id)).largest);},
      share:part=>share(target.id,0,part)},guideState,list,restore);
  }
  async function summaries(retry) {
    if (!profiles) {
      panel.replaceChildren(note("一覧を読み込んでいます…"));
      try { profiles=await read(book[experiment.profiles]); }
      catch (err) {
        panel.replaceChildren(note(err.message),button("再読み込み",retry,"text-button"));
        return false;
      }
    }
    return panel.isConnected && dialog.open;
  }
  async function compareHand(combo,prior=false) {
    const again=()=>compareHand(combo,prior);
    if (!await summaries(again)) return;
    if (!holdings) {
      panel.replaceChildren(note("手札を読み込んでいます…"));
      try { holdings=await read(book[experiment.hands]); }
      catch (err) {
        panel.replaceChildren(note(err.message),button("再読み込み",again,"text-button"));
        return;
      }
      if (!panel.isConnected || !dialog.open) return;
    }
    const line=el("div","hz-boards");
    const back=button("‹ ",()=>render(),"text-button");
    back.append(flop(target));
    line.append(back);
    if (profiles.some(p=>p.previous)) {
      const toggles=el("div","segments small");
      for (const [i,t] of ["最終","前回"].entries())
        toggles.append(press(button(t,()=>compareHand(combo,!!i)),!!i===prior));
      line.append(toggles);
    }
    const box=table("フロップ","hz-overview hz-single");
    const steps=[...new Set(profiles.map(p=>prior?p.previous:p.steps).filter(Boolean))];
    let rare=false;
    for (const p of profiles) {
      const b=subjects.find(x=>x.id===p.id), board=b.cards.slice(0,3).map(c=>cards.indexOf(c));
      const first=el("span","hz-example");
      first.append(flop(b));
      const rates=holdings[b.id][index][combo.name];
      const missing=blocks(combo,board)?"カード重複":!rates?"レンジ外":prior&&!p.previous?"前回なし":"";
      if (missing) {
        first.append(el("small","",missing));
        box.append(row("hz-row",[first,"—","—","—"]));
        continue;
      }
      const key=prior?"before":"rate";
      const thin=Math.min(...p.moves[index].all[key],...p.moves[decision.slot].all[key])<rareReach;
      rare ||= thin;
      const {made,draw}=features(board,combo);
      first.append(el("small","",made+(thin?" ※":"")));
      if (draw!=="該当なし") first.append(el("small","",draw));
      if (steps.length>1) first.append(el("small","",(prior?p.previous:p.steps)+"回"));
      const i=prior?2:0;
      const r=values(first,rates.slice(i,i+2).map(x=>x/65535),()=>load(b,combo.name));
      box.append(press(r,b===target));
    }
    const detail="hand/"+combo.name+(prior?"/prior":"");
    panel.replaceChildren(line,experimentBar(detail),row("analysis-context",[holder(combo),el("strong","",decision.name),el("span","",steps.length===1?steps[0]+"回":"")]),
      note(subjectName()+"。リバーでのベットの有無で、同じ2枚の使用率を比べます。"));
    if (rare) panel.append(note("※ アクション全体の頻度か到達率が0.1%未満です。"));
    panel.append(box);
    share(target.id,index,detail);
    dialog.scrollTop=0;
  }
  const replyName=()=>response()?decision.title:"レイズ計";
  function replyBreakdown(b,mix,filter) {
    const section=el("div","hz-breakdown");
    const {rate,joint,contribution:{mix:stakes,reach,play}}=mix.all;
    const both=values=>values.map(x=>x>0 && x<.0001?"<0.01%":(100*x).toFixed(2)+"%").join(" → ");
    const line=(name,amount)=>row("hz-explain",[name,el("strong","",signed(amount*100,2)+" pt")]);
    section.append(el("strong","","BB "+replyName()+(filter?"・"+groupLabel(...filter.split(":")):"")),
      row("hz-explain",["CBを受けたとき",el("strong","",both(rate))]),
      row("hz-explain",["フロップ全体のうち",el("strong","",both(joint))]),
      note("CBを受けたときの差の内訳"),
      line("受けたCB額の構成",stakes),line("同じ額を受ける手の構成",reach),line("同じ額・同じ手での選択",play));
    for (const [j,p] of mix.parts.entries()) {
      const label=sizes()[j]+"%";
      const info=row("hz-explain",[label+"の割合",both(p.share)]);
      const actions=el("div","hz-response-links");
      for (const i of p.replies) {
        const jump=()=>{index=i; load(b,"",filter);};
        actions.append(button(label+" → "+options[i].title+" ›",jump,"text-button"));
      }
      section.append(info,actions);
    }
    return section;
  }
  function totals(filter,replies,focus=false) {
    const [axis,name]=filter.split(":");
    const section=el("section","");
    const table=el("div","hz-table hz-totals");
    const header=row("hz-row analysis-head",[replies?replyName():"フロップ",replies?"全CB":"CB計",...sizes().map(p=>p+"%")]);
    table.append(header);
    if (focus) header.children[slots().indexOf(decision)+2].classList.add("positive");
    let small=false;
    const cell=c=>{
      const box=el("span","",frequency(c.rate[1]));
      const rare=replies && c.status==="small";
      box.append(el("small",c.status==="up"?"positive":c.status==="down"?"decrease":"",rare?"少数":points(c.delta)));
      return box;
    };
    for (const p of profiles) {
      const b=subjects.find(x=>x.id===p.id);
      const first=el("span","hz-example");
      first.append(flop(b));
      const mix=replies?replyProfile(p,index-decision.slot,axis,name):cbProfile(p,axis,name);
      if (!mix) {
        first.append(el("small","","該当なし"));
        table.append(row("hz-row",[first,"—",...sizes().map(()=>"—")]));
        continue;
      }
      if (mix.thin) { first.append(el("small","","少数")); small=true; }
      const jump=()=>{
        if (!replies) { index=focus?decision.slot:mix.largest; load(b,"",filter); return; }
        const open=item.getAttribute("aria-expanded")==="true";
        table.querySelector(".hz-breakdown")?.remove();
        table.querySelector('[aria-expanded="true"]')?.setAttribute("aria-expanded","false");
        if (!open) {
          item.setAttribute("aria-expanded","true");
          item.after(replyBreakdown(b,mix,filter));
          item.scrollIntoView({block:"start"});
        }
      };
      const item=row("hz-row",[first,cell(mix.all),...mix.parts.map(cell)],jump);
      if (replies) item.setAttribute("aria-expanded","false");
      else press(item,b===target);
      table.append(item);
    }
    if (replies) {
      const explain=el("details");
      explain.append(el("summary","","分母と集計方法"),
        note("全CBは、BBが実際に受ける各額の割合で重み付けします。分類を選ぶと、その役・ドローを持つときの割合に変わります。"),
        note("行を開くと上段はCBを受けたときの頻度、下段はフロップ全体でその手がCBを受け、選んだ応答に至る確率です。矢印はリバーのベットなしからありへの変化です。"),
        note("差の内訳には両条件の平均の重みを使います。差が1pt以上で前回からの変化幅の合計を超えると色が付きます。分類が1%未満、各CBの頻度や分類を含む到達率が0.1%未満のときは「少数」と表示します。"));
      section.append(note("BBの応答。上段はリバーで"+data.later.bets[0]+"%ベット可能なときの頻度、下段はなしからの差（pt）です。行を押すと内訳と手札を開けます。"),explain,table);
      return section;
    }
    section.append(note("BBチェック後のBTN"+(filter?"（"+groupLabel(axis,name)+"）":"")+"。上段はリバーで"+data.later.bets[0]+"%ベット可能なときの使用率、下段はベットなしからの差（pt）です。"),
      note(focus?"行を押すと"+decision.name+"の手札を開きます。":"行を押すと差の絶対値が最大のCB額を開きます。"),
      table,note("色付きは差が1pt以上で、両条件の反復変動の合計を超えたセルです。"+
        (small?"レンジの1%未満の分類（少数）は除きます。":"")));
    return section;
  }
  function trends(replies,column) {
    const section=el("section","hz-trends");
    const title=replies?"BB "+replyName():column?"CB"+sizes()[column-1]+"%":"CB計";
    section.append(note(title+"の変化。リバーのベットなしからありへの差を、フロップごとに1例として数えます。行を押すと各ボードを確認できます。"));
    const explain=el("details");
    explain.append(el("summary","","対象と増減の基準"),
      note("頻度の差が1pt以上で、前回からの両条件の変動幅の合計を超えるときに増減を数えます。ほかは保留です。中央値には保留も含めます。"),
      note("対象は全"+profiles.length+"例のうち、分類が両条件でレンジの1%以上の例です。該当する手や前回の結果がない例"+(replies?"、その手でCBを受ける確率が0.1%未満の例":"")+"は除きます。実戦での出現率による重み付けはありません。"));
    section.append(explain);
    for (const axis of ["made","draw"]) {
      const list=el("div","hz-table");
      list.append(row("hz-row analysis-head",[heads[axis]+" · "+(replies?replyName():title),"増","減","保留","中央値 pt"]));
      const names=new Set(profiles.flatMap(p=>Object.keys(p.moves[replies?1:0][axis])));
      for (const name of names) {
        const counts=trend(profiles,p=>{
          if (replies) return replyProfile(p,index-decision.slot,axis,name)?.all;
          const mix=cbProfile(p,axis,name);
          return column?mix?.parts[column-1]:mix?.all;
        });
        const {up,down,close,count,median}=counts;
        const category=el("span","",groupLabel(axis,name));
        category.append(el("small","","対象 "+count+" / "+profiles.length));
        const countCell=(arr,cls)=>el("span",arr.length?cls:"",count?arr.length:"—");
        const show=()=>{
          if (column) setAction(slots()[column-1].slot);
          compare(axis+":"+name,false,column?"focus":undefined);
        };
        list.append(row("hz-row",[category,countCell(up,"positive"),countCell(down,"decrease"),
          countCell(close,""),points(median)],show));
      }
      section.append(list);
    }
    return section;
  }
  async function compare(filter="",fromLink=false,groupView) {
    if (!await summaries(()=>compare(filter,fromLink,groupView))) return;
    blockerOrigin=null;
    const line=el("div","hz-boards");
    const back=button("‹ ",()=>guideState.trends?guide(true,true):choose(index),"text-button");
    back.append(guideState.trends?"解説一覧":flop(target));
    const toggles=el("div","segments small");
    const tabs=["使用率","手の変化"];
    if (changes) tabs.push("CB内訳","BB応答");
    for (const [i,t] of tabs.entries())
      toggles.append(press(button(t,()=>{mode=i;compare(filter);}),i===mode));
    line.append(back,toggles);
    const choices=el("div","hz-choices");
    function select(label) {
      const select=el("select");
      select.setAttribute("aria-label",label);
      choices.append(select);
      return select;
    }
    const replies=mode===3;
    const blockers=replies && groupView==="blockers";
    const canCompare=replies && !filter && profiles.every(p=>p.blockers);
    const action=o=>stage.turn.nodes[o.id].actions[o.i];
    if (blockers && (!canCompare || action(decision).move!=="Raise"))
      throw Error("ブロッカーの比較ではBBのレイズ額を選んでください。");
    const move=select(replies?"BBの応答":"フロップのアクション"), category=select("役・ドロー");
    let parent=move;
    options.forEach((o,i)=>{
      if (replies) {
        if (blockers && action(o).move!=="Raise") return;
        if (!o.slot) move.append(new Option(i?o.title:"レイズ計",decision.slot+i,false,index===decision.slot+i));
        return;
      }
      if (o.slot===i && sizes().length>1) {
        parent=el("optgroup");
        parent.label=o.name+" と応答";
        move.append(parent);
      }
      parent.append(new Option(o.name,i,false,i===index));
    });
    move.onchange=()=>{setAction(Number(move.value));compare(filter,false,groupView);};
    category.add(new Option("全体",""));
    for (const key of ["made","draw"]) {
      const group=el("optgroup");
      group.label=heads[key];
      const names=new Set(profiles.flatMap(p=>Object.keys(p.moves[replies?1:mode===2?0:index][key])));
      for (const n of names) group.append(new Option(groupLabel(key,n),key+":"+n));
      category.append(group);
    }
    category.value=filter;
    if (category.selectedIndex<0) {
      // A classification available to BB may not exist in the BTN range.
      if (filter && !fromLink) return compare();
      throw Error("比較する分類を確認してください。");
    }
    const focus=mode===2 && groupView==="focus" && !response();
    category.onchange=()=>compare(category.value,false,focus?"focus":undefined);
    if (mode>=2) {
      if (!replies) {
        move.remove();
        choices.classList.add("hz-category");
      }
      let detail="boards/"+encodeURIComponent(filter)+(replies?"/replies":"/sizes");
      if (blockers) {
        category.remove();
        choices.append(button("BB応答に戻る",()=>compare(),"text-button"));
        const open=(b,example)=>{
          blockerOrigin={index,id:b.id};
          index=example.slot;
          load(b,example.hand);
        };
        detail+="/blockers";
        panel.replaceChildren(line,choices,blockerTable(ui,profiles,action(decision).pct,flop,open));
      } else if (groupView!=null && !focus) {
        const column=Number(groupView);
        if (!Number.isInteger(column) || column<0 || column>(replies?0:sizes().length))
          throw Error("集計するCB額を確認してください。");
        category.remove();
        choices.classList.remove("hz-category");
        if (!replies) {
          const bet=select("集計するCB額");
          ["CB計",...sizes().map(p=>"CB "+p+"%")].forEach((s,i)=>bet.add(new Option(s,i,false,column===i)));
          bet.onchange=()=>compare(filter,false,bet.value);
        }
        choices.append(button("ボード別に戻る",()=>compare(filter),"text-button"));
        detail+="/"+column;
        panel.replaceChildren(line,choices,trends(replies,column));
      } else {
        if (focus) detail+="/focus";
        const overview=button("役・ドロー別の増減を見る ›",()=>compare(filter,false,focus?slots().indexOf(decision)+1:0),"text-button hz-trend-link");
        panel.replaceChildren(line,choices);
        if (canCompare) {
          const links=el("div","hz-study-links");
          links.append(overview,button("低勝率レイズ ›",()=>{
            if (action(decision).move!=="Raise") setAction(options.findIndex(o=>action(o).move==="Raise"));
            compare("",false,"blockers");
          },"text-button"));
          panel.append(links);
        } else panel.append(overview);
        panel.append(totals(filter,replies,focus));
      }
      share(target.id,index,detail);
      dialog.scrollTop=0;
      return;
    }
    const [kind,name]=filter.split(":");
    const {tally,rows}=across(profiles,index,kind,name);
    const labels={up:"増加",down:"減少",close:"保留",small:"少数",missing:"該当なし",pending:"初回"};
    const counts=el("div","hz-counts");
    for (const [key,n] of Object.entries(tally)) if (n)
      counts.append(el("span",key==="up"?"positive":key==="down"?"decrease":"",labels[key]+" "+n));
    const tableBox=mode?el("div","hz-table"):table("フロップ");
    tableBox.classList.add("hz-overview");
    if (mode) tableBox.append(row("hz-row analysis-head",["フロップ","重なり","変化 pt","反復 pt"]));
    for (const {id,status,group:g} of rows) {
      const b=subjects.find(x=>x.id===id);
      const first=el("span","hz-example");
      first.append(flop(b));
      if (g && filter) first.append(el("small","", "構成比 "+pct((g.weight[0]+g.weight[1])/2)));
      if (!g || mode) first.append(el("small","",mode && ["up","down"].includes(status)?"使用率"+labels[status]:labels[status]));
      const open=()=>{load(b,"",filter);};
      const r=!g ? row("hz-row",[first,"—","—","—"]) : !mode ? values(first,g.rate,open) :
        row("hz-row",[first,g.overlap==null?"—":pct(g.overlap),(g.movement*100).toFixed(1),
          g.drift?(100*Math.max(...g.drift)).toFixed(1):"—"],open);
      if (g && !mode) {
        if (status==="close" || status==="small" || status==="pending") r.lastChild.className="";
        r.lastChild.append(el("small","hz-status",labels[status]));
      }
      if (g) press(r,b===target);
      tableBox.append(r);
    }
    const detail="boards"+(filter||mode?"/"+encodeURIComponent(filter):"")+(mode?"/hands":"");
    const explain=el("details");
    explain.append(el("summary","","集計の基準と反復数"),
      note("各ボードを1例として集計します。最終差が1pt以上で、前回からの両列の変化幅の合計を超えれば増加・減少とします。差が小さいか反復変動内なら保留です。"),
      note("分類が片方で1%未満、または全体のアクション頻度か到達率が0.1%未満なら少数です。該当なしはその分類の手がありません。初回は反復比較ができません。"),
      note([...new Set(profiles.map(p=>(p.previous?p.previous+"→":"")+p.steps+"回"))].join("、")+"。増減は検討用の目安です。"));
    panel.replaceChildren(line,experimentBar(detail),choices,note(subjectName()+"。リバーのベットなしと"+data.later.bets[0]+"%ありを比べます。"),
      counts,explain);
    if (filter) panel.append(note((mode?"":"分類内の使用率です。")+"構成比はレンジに占める分類の割合で、両条件の平均です。"));
    if (mode) panel.append(note("増減は使用率、重なりは選んだ手の構成の一致度です。変化は各手の使用率が動いた幅の加重平均、反復は前回からの同じ指標が大きい方です。"));
    panel.append(tableBox);
    share(target.id,index,detail);
    dialog.scrollTop=0;
  }
  function history() {
    const details=el("details");
    const summary=el("summary","","反復ごとの変化と計算条件（"+stage.steps+"回）");
    const box=table("反復数");
    for (const s of data.stages) box.append(values(s.steps.toLocaleString("ja")+"回",rates(s,decision)));
    const gaps=[stage.turn,stage.river].map(s=>(100*improvement(s)).toFixed(4)+"%");
    details.append(summary,el("h3","",decision.name+"の頻度"),box,
      note("両者の最適応答による改善幅の合計は、初期ポット比でベットなし "+gaps[0]+"、あり "+gaps[1]+"。"));
    if (previous) details.append(note(previous.steps+"→"+stage.steps+"回で、各手の頻度が動いた幅は平均 "+
      report.drift.map(d=>(100*d.movement).toFixed(1)+"pt").join("／")+"。同じ反復数で条件を変えた差は平均 "+
      (100*report.movement).toFixed(1)+"pt。増減の絶対値を配札で加重しています。"));
    if (response()) details.append(note("BBの頻度差のうち、各手の選択が変わった分は "+signed(report.play*100,2)+
      "pt、CBを受けた時点の手札の比率が変わった分は "+signed(report.reach*100,2)+"pt。"));
    details.append(note("比較専用の縮小ツリー。BTN "+bb(book.open)+"、SBフォールド、BBコール。フロップはBBチェック固定、BTNはチェックか"+
      sizes().join("%・")+"%。BBはフォールド、コール、コール後のポットの"+data.menu.raisePot.join("%・")+
      "%レイズ。レイズにはフォールドかコール。ターンはチェックか"+data.later.bets[0]+
      "%ベットで、応答はフォールドかコール。リバーはベットありならターンと同じ選択肢、なしならそのままショーダウンです。"),
      note("どちらも手札と重複しない全ターン・リバーが対象です。重なりは、そのアクションを選んだ手の構成比をスート別に比べ、小さい方を足した値です。"));
    return details;
  }
  function overview() {
    const opts=table("フロップ","hz-actions");
    const bets=slots();
    const checks=[stage.turn,stage.river].map(s=>s.nodes[bets[0].id].actions[0].frequency);
    opts.append(values("BTN Check",checks));
    if (bets.length>1) opts.append(values(subjects.length>1?"BTN CB計 ›":"BTN CB計",
      checks.map(c=>1-c),subjects.length>1?()=>{mode=2;compare();}:null));
    for (const d of bets) {
      const r=values(d.name,rates(stage,d),()=>choose(d.slot));
      if (d===facing() && response()) r.classList.add("hz-facing");
      opts.append(press(r,d===decision));
    }
    opts.append(el("div","hz-caption","BBの応答（"+facing().name+"後）"));
    for (const [i,d] of options.entries()) {
      if (d===facing() || d.slot!==decision.slot) continue;
      const r=values(d.name,rates(stage,d),()=>choose(i));
      opts.append(press(r,i===index));
    }
    panel.append(subjectsBar(),experimentBar(),note("BBチェック固定。リバーのベット有無を比較します。"+
      (bets.length>1?"CB額を押すとBBの応答が切り替わります。":"")),opts);
    const copy=decision.name+(report.views[0].rivals?" · "+bb(decision.to):"");
    panel.append(row("analysis-rate",[el("strong","",copy),"手札の重なり "+(report.overlap==null?"—":pct(report.overlap))]));
    if (rare()) warning();
    if (changes) panel.append(betBreakdown(),initialValue(),ordinaryComparison());
    panel.append(history());
  }
  function initialValue() {
    const info=el("details","hz-first");
    info.append(el("summary","","BTNの初手だけを変えたときのEV差"));
    info.ontoggle=()=>{
      if (!info.open || info.children.length>1) return;
      const stats=firstAction(stage,changes);
      const base=previous && firstAction(previous);
      const delta=x=>signed(x,4)+"bb";
      info.append(note("BTNの最初のチェックと3サイズの選び方だけを入れ替えます。初手以外は両者ともリバーでベットできる条件の戦略に固定します。"));
      const value=(text,n)=>row("analysis-rate",[text,el("strong","",n)]);
      info.append(value("ベットなしの初手",stats.swapped.toFixed(4)+"bb"),
        value("ベットありの初手",stats.native.toFixed(4)+"bb"),
        value("差（あり − なし）",delta(stats.gap)));
      if (base) info.append(value(previous.steps+"回時点の差",delta(base.gap)));
      info.append(note("相手が対応を変えると結果も変わります。特にその手でほとんど使わない額は、その後の戦略が十分に定まっていない可能性があります。"));
      if (stats.gross>0) info.append(note("EV差のプラス分のうち"+pct(stats.rareHand/stats.gross)+
        "は、ベットありでその手が選ぶ頻度が"+pct(rareReach)+"未満の行動を減らした分です。"));
      const box=el("div","hz-table");
      box.append(row("hz-row analysis-head",["手札","なし","あり","差 bb"]));
      for (const h of stats.rows.sort((x,y)=>y.weight*y.gap-x.weight*x.gap).slice(0,5)) {
        const slot=slots().map((o,i)=>({i:o.slot,change:Math.abs(h.change[i+1])}))
          .sort((x,y)=>y.change-x.change)[0].i;
        box.append(row("hz-row",[holder(h.combo),ev(h.swapped),ev(h.native),signed(h.gap,3)],()=>choose(slot,h.combo.name)));
      }
      info.append(el("h3","","全体の差への寄与が大きい手"),note("手札を持つ確率で重み付けした順です。表の値はその手を持ったときのEVです。行を押すと頻度が最も動いたCB額を開きます。"),box);
    };
    return info;
  }
  function ordinaryComparison() {
    const info=el("details","hz-ordinary");
    const content=el("div");
    const subject=target, sample=stage;
    info.append(el("summary","","通常表のCB率と比較"),content);
    info.ontoggle=async()=>{
      if (!info.open) return;
      content.replaceChildren(note("比較表を読み込んでいます…"));
      try {
        const {check,iterations,total,parts}=cbConditions(await read(subject.file),sample);
        if (!info.isConnected || !info.open) return;
        const box=el("div","hz-table");
        box.append(row("hz-row analysis-head",["BTN","通常表","なし","あり"]));
        for (const {name,rate} of [total,...parts])
          box.append(row("hz-row",[name,...rate.map(p=>p==null?"—":frequency(p))]));
        const [normal,turn,river]=total.rate;
        content.replaceChildren(note("BBチェック後のBTN。右2列はリバーでのベットの有無だけを変えた結果です。"),
          box,note("反復数は左から"+iterations.join("、")+"回。— は選択不可です。"),
          el("h3","","通常表 → なし　"+points(turn-normal)+"pt"),
          note("BBのチェック率は"+frequency(check)+"から100%固定に変わり、レイズやターンの選択肢も減ります。"+
            "同じ手での選択の差が"+signed(100*total.play,2)+"pt、チェック後の手札の構成差が"+signed(100*total.reach,2)+"ptです。"),
          el("h3","","なし → あり　"+points(river-turn)+"pt"),
          note("リバーで"+data.later.bets[0]+"%ベットを許したときのCB率の変化です。"));
      } catch (e) {
        content.replaceChildren(el("p","caution",e.message));
      }
    };
    return info;
  }
  function betBreakdown() {
    const {total,toCheck,toBet,resized}=changes;
    const pt=x=>(100*x).toFixed(1)+"pt";
    const info=el("details");
    info.append(el("summary","","BTNの選択変化 "+pt(total)+" の内訳"),
      note("チェックからCB "+pt(toBet)+"、CBからチェック "+pt(toCheck)+"、CBサイズ間 "+pt(resized)+"。"),
      note("各手の頻度を「なし」から「あり」に合わせるのに必要な最小の変更量です。チェック分を先に差し引き、同じ手でサイズごとの増減が相殺する部分をサイズ間に数えます。"));
    if (previous) {
      const drift=["turn","river"].map(k=>pt(cbChange(previous[k],stage[k]).total));
      info.append(note(previous.steps+"→"+stage.steps+"回の同じ指標は、なし "+drift[0]+"、あり "+drift[1]+"。"));
    }
    return info;
  }
  function warning() {
    panel.append(el("p","caution","頻度か到達率が0.1%未満の条件があります。手札の構成は参考値です。"));
  }
  function betPicker(combo="",filter="") {
    if (!response()) return;
    if (sizes().length===1) {
      panel.append(note(facing().name+"に対する応答です。"));
      return;
    }
    const line=el("div","hz-picker");
    const controls=el("div","segments small");
    for (const [i,d] of slots().entries()) controls.append(press(button(sizes()[i]+"%",()=>{
      if (d!==facing()) choose(d.slot+index-decision.slot,combo,filter);
    }),d===facing()));
    line.append(el("span","secondary","相手のCB"),controls);
    panel.append(line);
  }
  function tabs() {
    const bar=el("div","segments small");
    for (const [key,text] of Object.entries(heads)) bar.append(press(button(text,()=>{
      axis=key; group=null; query=""; limit=18; render();
    }),key===axis));
    return bar;
  }
  function view(p) {
    listPosition=dialog.scrollTop;
    pick=p;
    render();
  }
  function hands() {
    if (group) {
      const back=button("‹ "+heads[axis]+"別に戻る",()=>{group=null;render(position);},"text-button");
      const key=axis+":"+group.name;
      panel.append(row("analysis-context",[back,...data.board.map(c=>card(c,true)),decision.name]),experimentBar("",key));
      betPicker("",key);
      panel.append(el("h3","",groupLabel(axis,group.name)+"で"+decision.name+"を選ぶ割合"));
      if (rare()) warning();
      if (subjects.length>1) panel.append(button("この分類のボード別の差 ›",()=>compare(axis+":"+group.name),"text-button"));
    } else {
      panel.append(tabs(),note("配札の重みを加味した頻度差の大きい順です。"));
    }
    const box=table("手札","hz-hands");
    const rows=group?.pairs??report.pairs;
    function filter(reset) {
      if (reset) limit=18;
      box.replaceChildren(box.firstChild);
      const found=rows.filter(p=>!query || [p.combo.name,p.combo.hand].some(s=>s.toLowerCase().includes(query)));
      for (const p of found.slice(0,limit))
        box.append(values(holder(p.combo),p.rows.map(r=>r.frequency),()=>view(p)));
      if (!found.length) box.append(note("該当する手札はありません。"));
      if (found.length>limit) box.append(button("さらに表示（"+limit+" / "+found.length+"）",()=>{
        limit+=32; filter(false);
      },"text-button"));
    }
    if (axis==="combo" && !group) {
      const search=el("input");
      search.type="search";
      search.value=query;
      search.setAttribute("aria-label","手札を検索");
      search.placeholder="手札を検索　例　AJs、AhJh";
      search.oninput=()=>{query=search.value.trim().toLowerCase();filter(true);};
      panel.append(search);
    }
    filter(false);
    panel.append(box);
  }
  function categories() {
    if (group || axis==="combo") return hands();
    panel.append(tabs(),note("各分類の中で"+decision.name+"を選ぶ割合です。行を押すと手札を確認できます。"));
    const box=table(heads[axis],"hz-groups");
    for (const g of split(report.pairs,axis))
      box.append(values(groupLabel(axis,g.name),g.rate,()=>{position=dialog.scrollTop;group=g;limit=18;render();}));
    panel.append(box);
  }
  function callEquity() {
    const info=el("details","hz-call-equity");
    const hand=pick.combo, current=stage, {id,i}=decision;
    info.append(el("summary","","BBの応答別に勝率を見る"));
    info.ontoggle=()=>{
      if (!info.open || info.children.length>1) return;
      const samples=[current.turn,current.river].map(s=>{
        const n=s.nodes[id];
        return showdownByReply(s,n,n.actions[i],counts)(hand);
      });
      const title="リバーのベット";
      const box=table(title,"hz-detail");
      box.firstChild.lastChild.remove();
      const line=(text,fn)=>box.append(row("hz-row",[text,...samples.map(s=>{
        const v=fn(s);
        return v==null?"—":pct(v);
      })]));
      line("BTNチェック時",s=>s.check);
      line("コールする手",s=>s.call?.equity);
      line("レイズする手",s=>s.raise?.equity);
      line("フォールドする手",s=>s.fold.equity);
      box.append(row("hz-row analysis-head",["BBの応答率","なし",data.later.bets[0]+"%あり"]));
      line("フォールド",s=>s.fold.rate);
      line("コール",s=>s.call?.rate);
      line("レイズ計",s=>s.raise?.rate);
      info.append(row("analysis-rate",[flop(target),holder(hand),decision.name]),
        note("上段はその手と最後までカードを配ったときのBTNの勝率です。引き分けは半分に数えます。"),box,
        note("下段はこの2枚で選択中の額を打った場合の応答率です。フォールドする手への勝率は、降りた相手とも最後まで配ったと仮定した値です。"));
      if (samples.some(s=>!s.call))
        info.append(note("到達の小さい手に応答の内訳がないため、コールとレイズを分けられない列があります。"));
    };
    return info;
  }
  function actionEV(node) {
    const base=node.actions.findIndex(a=>a.move===(response()?"Call":"Check"));
    const info=el("details","hz-ev");
    info.open=showActionEV;
    info.ontoggle=()=>{if (info.isConnected) showActionEV=info.open;};
    const box=table("リバーのベット");
    box.firstChild.lastChild.remove();
    let flagged=false;
    for (const [i,action] of node.actions.entries()) {
      const name=label(action,node,true)+(i===base?"（基準）":"");
      const cells=pick.rows.map(r=>{
        const thin=r.mix[i]<rareReach && action.move!=="Fold";
        flagged ||= thin;
        const cell=el("span","",(thin?"※":"")+r.ev[i].toFixed(4));
        if (i!==base) cell.append(el("small","",signed(r.ev[i]-r.ev[base],4)));
        return cell;
      });
      const line=row("hz-row",[name,...cells]);
      if (i===decision.i) line.setAttribute("aria-current","true");
      box.append(line);
    }
    info.append(el("summary","","全アクションのEV（bb）"),
      row("analysis-rate",[flop(target),holder(pick.combo),response()?"BB 対"+facing().title:"BTN"]),
      note("下段は、同じ列の"+(response()?"コール":"チェック")+"との差です。"),box);
    if (flagged) {
      const rareBase=pick.rows.some(r=>r.mix[base]<rareReach);
      info.append(note("※ この手での使用率が"+100*rareReach+"%未満のため、EVは参考値です。"+
        (rareBase?"基準に※が付く列では、下段の差も参考値です。":"")));
    }
    return info;
  }
  function handView() {
    const [a,b]=pick.rows;
    const top=el("div","analysis-context");
    const back=async()=>{
      pick=null;
      if (fromGuide) return guide(false,true);
      if (!blockerOrigin) return render(listPosition);
      const {index:i,id}=blockerOrigin;
      setAction(i);
      await compare("",false,"blockers");
      const item=Array.from(panel.querySelectorAll(".hz-blockers [data-board]")).find(b=>b.dataset.board===id);
      item?.click();
      item?.focus({preventScroll:true});
    };
    const origin=guideState.pocket?"‹ CB額別":"‹ 解説";
    top.append(button(fromGuide?origin:blockerOrigin?"‹ 低勝率レイズ":"‹ 一覧",back,"text-button"),
      ...data.board.map(c=>card(c,true)),el("span","",decision.name));
    const description=el("div","kinds");
    description.append(holder(pick.combo),el("span","",[a.made,...a.tags].join(" · ")));
    const box=table("リバーのベット","hz-detail");
    box.firstChild.lastChild.textContent="";
    function line(text,p,format,cls="") {
      box.append(row("hz-row "+cls,[text,...p.map(v=>v==null?"—":format(v))]));
    }
    line(stage.steps+"回の頻度",pick.rows.map(r=>r.frequency),bar,"emphasis");
    if (previous) line(previous.steps+"回",pick.before,frequency);
    line(decision.name.split(" ")[1]+"のEV（bb）",[a.ev[decision.i],b.ev[decision.i]],ev);
    line("他の最善との差",pick.rows.map(r=>advantage(r,decision.i)),v=>signed(v,3));
    if (report.views[0].rivals) {
      line("続行相手への勝率",[a.equity,b.equity],pct);
      line("除外後のFold率",[a.fold,b.fold],pct);
      line("除外による差",[a.delta,b.delta],v=>signed(v*100,2)+"pt");
    }
    const siblings=report.pairs.filter(p=>p.combo.hand===pick.combo.hand).sort((x,y)=>x.combo.id-y.combo.id);
    const distribution=table(holder(pick.combo),"hz-distribution");
    const node=stage.turn.nodes[decision.id];
    for (const [i,action] of node.actions.entries()) {
      const n=options.findIndex(o=>o.id===decision.id && o.i===i);
      const name=label(action,node,true);
      const change=()=>{
        const id=pick.combo.id;
        setAction(n);
        pick=report.pairs.find(p=>p.combo.id===id);
        if (group) group=split(report.pairs,axis).find(g=>g.name===group.name);
        render();
      };
      const item=values(name,[a.mix[i],b.mix[i]],n===-1?null:change);
      if (n!==-1) press(item,n===index);
      distribution.append(item);
    }
    panel.append(top,experimentBar(pick.combo.name));
    betPicker(pick.combo.name);
    panel.append(description);
    const part=fromGuide && guideState.pocket && response() &&
      handReplies(stage,[pick.combo.name])[0].parts.find(p=>p.slot===decision.slot);
    if (part && part.rare.some(Boolean)) {
      const conditions=["リバーのベットなし","リバーで"+data.later.bets[0]+"%あり"];
      for (const [j,low] of part.rare.entries()) {
        if (!low) continue;
        const cause=part.frequency[j]<rareReach?"BTNの全レンジで"+part.title+"のCBを打つ割合":"この2枚で受けたCBのうち"+part.title+"の割合";
        panel.append(el("p","caution",conditions[j]+"では"+cause+"が"+100*rareReach+"%未満です。CB額別の表で「—」とした頻度を、ここでは参考値として表示します。"));
      }
    } else if (rare()) warning();
    if (subjects.length>1) panel.append(button("この2枚のボード別の差 ›",()=>compareHand(pick.combo),"text-button"));
    panel.append(box,actionEV(node));
    if (changes && !response()) panel.append(callEquity());
    panel.append(distribution,
      note("EVはこの判断からの値です。「他の最善との差」は、選んだ行動のEVから他の行動で一番高いEVを引いた値です。"));
    const cb=response()?stage.turn.nodes[facing().id].actions[facing().i].pct:null;
    const link=ui.ordinaryLink(target,pick.combo.name,cb);
    if (link) panel.append(link);
    if (report.views[0].rivals) panel.append(note("勝率は続行する相手とショーダウンした場合の値です。相手のレンジも条件で変わります。Fold率は自分の2枚を除外する前後で比べています。"));
    const suits=table(pick.combo.hand,"hz-suits");
    for (const s of siblings)
      suits.append(press(values(holder(s.combo),s.rows.map(r=>r.frequency),()=>{pick=s;render();}),s===pick));
    panel.append(suits);
  }
  function render(scroll=0) {
    panel.replaceChildren();
    if (pick) handView();
    else {if (!group) overview();categories();}
    const combo=pick && fromGuide?"example/"+pick.combo.name+guidePath(guideState):pick?.combo.name;
    share(target.id,index,combo??(group?"group/"+encodeURIComponent(axis+":"+group.name):""));
    dialog.scrollTop=scroll;
  }
  await load(example[experiment.file]?example:subjects[0],hand);
}
