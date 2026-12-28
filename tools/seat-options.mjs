import assert from "node:assert/strict";
import { seats } from "../viewer/strategy.js";
import { sharedChoices } from "./raise-grid.mjs";
import config from "../config/size-field-co.json" with {type:"json"};

const factors=config.searches[0].fourFactors;
export const seatStack=config.stack;
const tenth=n=>Math.round(10*n + 1e-10)/10;

// Use both samples of exactly the standard 3-bet at each position. A
// percentage is a shared rule only when every resulting total was solved.
function replyOptions(samples,open,three) {
  const rows = samples.map(g=>g.fixed.filter(p=>p.three===three));
  const best = rows.map(list=>Math.max(...list.map(p=>p.openerEv)));
  const totals = rows[0].map(({four},i)=>({rule:four,amount:four,
    losses:rows.map((list,k)=>best[k]-list[i].openerEv)}));
  const relative = ["min",...factors].map(rule=>{
    const amount = tenth(rule==="min" ? 2*three-open : rule*three);
    const option = totals.find(x=>x.amount===amount);
    return option && {...option,rule};
  }).filter(Boolean);
  return {totals,relative};
}

export function seatOptions(games,{strict=true}={}) {
  const spots=games.map(({opener,defender,open,three,samples,ranked})=>{
    const raises=ranked.map(({three,losses})=>({rule:three,amount:three,losses}));
    const options=replyOptions(samples,open,three);
    if (strict) assert.equal(options.relative.length,1+factors.length,"Missing fixed 4-bet at "+open+" / "+three);
    return {opener,defender,three,raises,...options};
  });
  const results = [];
  function add(seat,action,group) {
    const third = action==="3bet";
    const rivals = group.map(s=>third?s.opener:s.defender);
    // The unrestricted response also includes the non-grid published sizes.
    const all = group.map(s=>third?s.raises:s.totals);
    const menus=action==="4bet-rule" ? group.map(s=>s.relative) : all;
    const choices=menus.some(m=>!m.length)?[]:sharedChoices(menus,all);
    results.push({seat,action,rivals,...(!third && {facing:group.map(s=>s.three)}),choices});
  }
  for (const seat of seats) {
    const three = spots.filter(s=>s.defender===seat);
    if (three.length) add(seat,"3bet",three);
    if (seat==="BB" && three.length>1) add(seat,"3bet",three.filter(s=>s.opener!=="SB"));
    const four = spots.filter(s=>s.opener===seat);
    if (four.length) {
      add(seat,"4bet",four);
      add(seat,"4bet-rule",four);
    }
  }
  return results;
}
