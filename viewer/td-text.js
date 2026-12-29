import {seats} from "./td-solver.js";

export const pct=(x,digits=1)=>{
  const limit=.5*10**-digits;
  if (x>0 && 100*x<limit) return "<"+(10**-digits).toFixed(digits)+"%";
  if (100*x>=100-limit) return "100%";
  return x ? (x*100).toFixed(digits)+"%" : "0%";
};
export const bb=x=>Math.abs(x)<.005 ? "0.00" : (x>0 ? "+" : "−")+Math.abs(x).toFixed(2);
export const drawName=d=>d ? d+"枚" : "パット";
export const stage=(r,draw)=>draw ? "第"+(4-r)+"ドロー" :
  ["最終ベット","第2ドロー後","第1ドロー後","配札直後"][r];
export function actionName(a,amount=false) {
  if (/^[0-5]$/.test(a.code)) return drawName(Number(a.code));
  const name=({x:"チェック",b:"ベット",f:"フォールド",c:"コール",r:"レイズ"})[a.code];
  return name+(amount && (a.to || a.cost) ? " "+(a.to ?? a.cost)+"bb" : "");
}
export const actionText=a=>seats[a.actor]+" "+actionName(a,true);
