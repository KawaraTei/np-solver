import {cards,symbol} from "./river-cards.js";

export function el(tag,cls,text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text!=null) n.textContent = text;
  return n;
}
export function button(text,on,cls) {
  const b = el("button",cls,text);
  b.onclick = on;
  return b;
}
export function press(b,on) { b.setAttribute("aria-pressed",on); return b; }
export function card(name,compact=false) {
  if (compact) return el("span","mini-card card-"+name[1],symbol(name));
  const c = el("span","playing-card card-"+name[1],name[0]);
  c.append(el("span","",symbol(name).slice(1)));
  return c;
}
export function pair(combo) {
  return [card(cards[combo.a],true),card(cards[combo.b],true)];
}
