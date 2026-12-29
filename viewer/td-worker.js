import { Study, RangeView } from "./td-study.js";

let study, view;
// An opponent's public decision does not change the five under inspection.
// After a real exchange, the next hand is a new selection for that seat.
const inspected=new Map();
function handKey(view) {
  const last=view.position.history.findLast(a=>a.actor===view.actor && a.draw && a.code!=="0");
  return view.actor+"/"+(last ? last.path+last.code : "");
}
self.onmessage=({data})=>{
  const {id,request}=data;
  const send=message=>self.postMessage({id,...message});
  const progress=status=>send({status});
  try {
    const {level,cap,path,hand}=request;
    if (request.fresh) inspected.clear();
    let result;
    if (request.onlyHand) result={detail:view.detail(hand)};
    else {
      if (!study || level!==study.settings.level || cap!==study.settings.cap) {
        study=view=null;
        study=new Study({level,cap},progress);
      }
      const position=study.locate(path,progress);
      view=new RangeView(study,position,request);
      result=view.report(hand ?? inspected.get(handKey(view)));
    }
    if (hand!=null && result.detail)
      inspected.set(handKey(view),result.detail.cards.toReversed().join(""));
    if (result.detail && typeof result.detail.key==="string") {
      const variants=view.variants(result.detail.key);
      // Large draw counts can contain thousands of ranks. Show the
      // highest-weight alternatives and always keep a manual selection.
      const selected=variants.find(v=>v.id===result.detail.order);
      result.variants=variants.slice(0,50);
      if (selected && !result.variants.includes(selected)) result.variants.push(selected);
    }
    send({result});
  } catch (error) { send({error:error.message}); }
};
