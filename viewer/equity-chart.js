import {pct} from "./strategy.js";
import {nodeRanges,players,streets,label} from "./board-data.js";
import {button,card,el,pair,press} from "./board-ui.js";
import {atPercentile,handEquity,rangeEquity,tailFraction,strongThreshold} from "./range-equity.js";

const tail=100*tailFraction+"%", threshold=100*strongThreshold+"%";
function svg(tag,attrs) {
  const n=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [key,value] of Object.entries(attrs)) n.setAttribute(key,value);
  return n;
}
const y=q=>+(100*(1-q)).toFixed(4);
function trace(seat,start) {
  const x=q=>+(100*(q-start)/(1-start)).toFixed(4);
  let d="";
  for (const r of seat.rows) {
    if (r.end<=start) continue;
    d+=(d?"V":"M0 ")+y(r.equity)+"H"+x(r.end);
  }
  return d;
}

export function equityChart(profile,{actor,name,select,inspect,view,comparison}={}) {
  const {seats}=profile;
  const root=el("div","eq-chart");
  const toolbar=el("div","eq-toolbar");
  const mode=el("div","segments small");
  mode.setAttribute("role","group");
  mode.setAttribute("aria-label","横軸の範囲");
  const all=button("全体",()=>redraw(false));
  const upper=button("上位"+tail,()=>redraw(true));
  mode.append(all,upper);
  toolbar.append(el("strong","","横軸の範囲"),mode);
  const header=el("div","eq-scores");
  for (const i of [0,1]) {
    const tile=el("div","eq-seat eq-seat-"+i);
    tile.append(el("span","",comparison?players[i]:players[i]+" 全体平均"),el("b","",pct(seats[i].mean)));
    header.append(tile);
  }
  const axes=el("div","eq-axes");
  const plot=el("div","eq-plot");
  plot.tabIndex=0;
  plot.setAttribute("role","slider");
  plot.setAttribute("aria-label","弱い手からの累積割合");
  plot.setAttribute("aria-valuemax","100");
  const drawing=svg("svg",{viewBox:"0 0 100 100",preserveAspectRatio:"none","aria-hidden":"true"});
  const guide=el("span","eq-rule"),dots=seats.map((_,s)=>el("span","eq-dot eq-seat-"+s));
  const bottom=el("div","eq-ticks");
  for (const n of [0,25,50,75,100]) {
    const side=el("span","eq-side",n+"%");
    side.style.bottom=n+"%";
    axes.append(side);
  }
  plot.append(drawing,guide,...dots);
  axes.append(plot,bottom);
  const readout=el("div","eq-readout");
  const focus=el("div","eq-current");
  const current=actor!=null && name && handEquity(seats[actor],name);
  const subtitle=el("div","eq-subtitle");
  const stats=el("div","eq-stats");
  for (const [title,key] of [["上位"+tail+"の平均","top"],["勝率"+threshold+"以上の割合","strong"]]) {
    const row=el("div","eq-stat");
    row.append(el("span","",title),...seats.map((s,i)=>el("strong","eq-seat-"+i,pct(s[key]))));
    stats.append(row);
  }
  const caption=el("div","eq-stat eq-legend");
  caption.append(el("span","","レンジ内の分布"),...players.map((p,i)=>el("span","eq-seat-"+i,p)));
  stats.prepend(caption);
  const help=el("details","eq-help");
  help.append(el("summary","","チャートの読み方"),el("p","",
    "各席の手を弱い順に並べています。各手の横幅には、この局面まで残る頻度と相手に配れる手の組み合わせを反映しています。左右の手はそれぞれのレンジで同じ順位にある例です。"),
    el("p","","グラフを横になぞると、各位置の手と勝率を確認できます。「上位"+tail+"」で横軸の右端を拡大できます。上の全体平均は拡大しても変わりません。"),
    el("p","","残りのカードをすべて開いた場合の勝ちを1、引き分けを0.5とします。以後のベットやフォールド、レーキは含みません。同率の手は一例です。"));
  let low=0, cursor=view?.position??(current?.rows?.length===1?
    (current.rows[0].start+current.rows[0].end)/2:1-tailFraction);
  function point(q,linked=false) {
    cursor=Math.min(1,Math.max(low,q));
    if (view) Object.assign(view,{position:cursor,upper:low>0});
    if (!linked) comparison?.onPoint(cursor);
    const percent=+((cursor-low)*100/(1-low)).toFixed(4)+"%";
    guide.style.left=percent;
    const p=(100*cursor).toFixed(1);
    plot.setAttribute("aria-valuenow",p);
    const sample=seats.map(s=>atPercentile(s,cursor));
    plot.setAttribute("aria-valuetext","弱い方から"+p+"%。"+sample.map((r,i)=>
      players[i]+" "+r.combo.name+" "+pct(r.equity)).join("、"));
    subtitle.textContent="弱い方から "+p+"%";
    readout.replaceChildren(...sample.map((r,i)=>{
      dots[i].style.left=percent;
      dots[i].style.top=y(r.equity)+"%";
      const onPress=inspect?inspect(i,r.combo):i===actor && select?()=>select(r.combo.name):null;
      const b=onPress?button("",onPress):el("div");
      b.className="eq-sample eq-seat-"+i;
      b.append(el("small","",players[i]),...pair(r.combo),el("strong","",pct(r.equity)));
      if (onPress) b.setAttribute("aria-label",inspect?players[i]+" "+r.combo.name+"を比較":r.combo.name+"の戦略を開く");
      return b;
    }));
  }
  function redraw(zoom,restore=false) {
    low=zoom?1-tailFraction:0;
    press(all,!zoom);press(upper,zoom);
    plot.setAttribute("aria-valuemin",Math.round(low*100));
    bottom.replaceChildren();
    drawing.replaceChildren();
    if (!zoom) drawing.append(svg("rect",{class:"eq-tail",x:100*(1-tailFraction),width:100*tailFraction,y:0,height:100}));
    const count=zoom?5:4;
    for (let i=0;i<=count;i++) {
      const pos=100*i/count;
      const tick=el("span","",Math.round(100*low+pos*(1-low))+"%");
      tick.style.left=pos+"%";
      bottom.append(tick);
      drawing.append(svg("path",{class:"eq-grid",d:"M"+pos+" 0V100"}));
    }
    for (const level of [0,25,50,75,100]) drawing.append(svg("path",{class:"eq-grid",d:"M0 "+level+"H100"}));
    for (const [i,s] of seats.entries()) drawing.append(svg("path",{class:"eq-line eq-seat-"+i,d:trace(s,low)}));
    point(zoom && cursor<=low && !restore?1-tailFraction/2:cursor,true);
  }
  const locate=e=>{
    const rect=plot.getBoundingClientRect();
    point(low+(e.clientX-rect.left)/rect.width*(1-low));
  };
  plot.onpointerdown=e=>{
    plot.setPointerCapture(e.pointerId);
    locate(e);
  };
  plot.onpointermove=e=>{if (plot.hasPointerCapture(e.pointerId)) locate(e);};
  plot.onkeydown=e=>{
    const step=(1-low)/100;
    const q={ArrowLeft:cursor-step,ArrowRight:cursor+step,ArrowUp:cursor+step,ArrowDown:cursor-step,
      Home:low,End:1,PageUp:cursor+step*10,PageDown:cursor-step*10}[e.key];
    if (q!=null) {e.preventDefault();point(q);}
  };
  if (comparison) {
    comparison.bind({point:q=>point(q,true),redraw});
    root.append(header,axes,subtitle,readout);
    redraw(!!view?.upper,true);
    return root;
  }
  if (current) {
    focus.append(el("span","",players[actor]+" の選択中の手"),
      ...(current.rows.length===1?pair(current.rows[0].combo):[el("strong","",name)]),
      el("strong","",pct(current.equity)));
  }
  root.append(toolbar,header,axes,subtitle,
    el("div","eq-basis","相手レンジに対する各手の勝率"),readout);
  if (select && actor!=null) root.append(el("p","eq-action",players[actor]+"の手を押すと戦略が開きます。"));
  if (inspect) root.append(el("p","eq-action","手札を押すと、その手の勝率を比較できます。"));
  root.append(stats);
  if (current) root.append(focus);
  root.append(help);
  redraw(!!view?.upper,true);
  return root;
}

export async function openEquity({state,example,name,read,modal,dialog,select}) {
  const {street,node,depth,trail}=state;
  const panel=el("div","equity-panel"),line=el("div","eq-context");
  line.append(...street.board.map(c=>card(c,true)),el("strong","",players[node.actor]+"の判断"));
  const path=streets.slice(0,depth+1).map((stage,i)=>{
    const actions=trail.filter(t=>t.depth===i).map(t=>players[t.actor]+" "+label(t.action,t,true));
    return stage+" · "+(actions.join(" → ")||"開始時");
  });
  const status=el("p","secondary","両レンジの勝率を計算中…");
  panel.append(line,el("div","eq-path",path.join("\n")),status);
  modal("エクイティチャート",panel);
  try {
    const counts=depth<2?await read(example.equityFile):null;
    if (!panel.isConnected || !dialog.open) return;
    const profile=rangeEquity(street.board,nodeRanges(street,node),counts);
    status.replaceWith(equityChart(profile,{actor:node.actor,name,select}));
    if (state.rare) panel.append(el("p","caution","到達の少ない判断です。小さな差は参考値です。"));
  } catch (e) {
    status.textContent=e.message;
  }
}
