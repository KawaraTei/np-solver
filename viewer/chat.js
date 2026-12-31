import { captureContext } from "./chat-context.js";
import markup from "./chat.html";
import styles from "./chat.css";

// Isolate the widget from the viewer's generic dialog, form and button rules.
const host = document.createElement("np-chat");
const root = host.attachShadow({mode:"open"});
root.innerHTML = "<style>" + styles + "</style>" + markup;
const dock = document.querySelector("header .tools");
dock.append(host);
const q = selector => root.querySelector(selector);
const launch = q("#launch"), chat = q("#chat"), log = q("#log");
const login = q("#login"), terms = q("#terms"), input = q("textarea");
const consentKey = "np-solver.research.v1";
let session, sending = false, awaitingLogin = false, noticeTimer, resetTimer;
const history = [];

// Keep the bottom-right anchor and let CSS constrain the preferred size on smaller screens.
const sizeKey = "np-solver.chat-size";
const expand = q("#expand");
function setExpanded(active) {
  chat.classList.toggle("expanded", active);
  expand.title = active ? "元のサイズに戻す" : "最大化";
  expand.setAttribute("aria-label", expand.title);
}
expand.onclick = () => setExpanded(!chat.classList.contains("expanded"));
function setSize(width, height) {
  chat.style.setProperty("--chat-width", Math.max(340, width) + "px");
  chat.style.setProperty("--chat-height", Math.max(340, height) + "px");
}
try {
  const saved = JSON.parse(localStorage.getItem(sizeKey));
  if (Number.isFinite(saved?.width) && Number.isFinite(saved?.height)) setSize(saved.width, saved.height);
} catch {}
for (const grip of root.querySelectorAll(".resize")) {
  const edge = grip.dataset.edge;
  grip.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || chat.classList.contains("resizing")) return;
    event.preventDefault();
    const start = chat.getBoundingClientRect();
    grip.setPointerCapture(event.pointerId);
    chat.classList.add("resizing");
    let changed = false;
    grip.onpointermove = move => {
      if (move.pointerId !== event.pointerId) return;
      const dx = edge === "top" ? 0 : event.clientX - move.clientX;
      const dy = edge === "left" ? 0 : event.clientY - move.clientY;
      if (!changed && !dx && !dy) return;
      if (!changed) setExpanded(false);
      changed = true;
      setSize(start.width + dx, start.height + dy);
    };
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      chat.classList.remove("resizing");
      if (!changed || chat.hidden) return;
      const {width, height} = chat.getBoundingClientRect();
      setSize(width, height);
      try { localStorage.setItem(sizeKey, JSON.stringify({width, height})); } catch {}
    };
  };
}
q('[data-edge="corner"]').ondblclick = () => {
  setExpanded(false);
  chat.style.removeProperty("--chat-width");
  chat.style.removeProperty("--chat-height");
  try { localStorage.removeItem(sizeKey); } catch {}
};

const returnTo = () => "?return_to=" + encodeURIComponent(location.pathname + location.search + location.hash);
function showLogin() {
  if (!login.open) login.showModal();
}
// Keep manual ranges, solved rivers and modal selections in the original tab.
// A notification only triggers a fresh server-side identity check.
const channel = typeof BroadcastChannel === "function" && new BroadcastChannel("np-chat-login");
if (channel) channel.onmessage = () => { if (awaitingLogin) openChat(); };
q("#signin").onclick = () => { awaitingLogin = true; };
q("#cancel").onclick = () => login.close();
login.onclose = () => { awaitingLogin = false; };
window.addEventListener("focus", () => { if (awaitingLogin) openChat(); });
if (location.search === "?chat-login=done") {
  window.history.replaceState(null,"","/" + location.hash);
  if (channel) channel.postMessage("complete");
  window.close();
}
terms.oncancel = event => event.preventDefault();
q("#agree").onclick = () => {
  try { localStorage.setItem(consentKey, "yes"); } catch {}
  terms.close();
  sync();
};
let agreed = false;
try { agreed = localStorage.getItem(consentKey) === "yes"; } catch {}
if (!agreed) terms.showModal();

// When the viewer opens a native modal, only its descendants can receive input.
let behindTerms = null;
function sync() {
  const modal = document.querySelector("dialog[open]");
  if (terms.open) {
    if (modal && modal !== behindTerms) {
      terms.close();
      terms.showModal();
    }
    behindTerms = modal;
    return;
  }
  const parent = modal?.querySelector(".dialog-head") || dock;
  if (parent !== host.parentNode && !login.open) {
    host.toggleAttribute("compact",parent !== dock);
    parent.insertBefore(host,parent.querySelector("#close"));
  }
  if (!chat.hidden) {
    q("#selection").textContent = captureContext().label;
    q("#signout").href = "/signout-with-chatgpt" + returnTo();
  }
}
new MutationObserver(sync).observe(document.body, {subtree:true,childList:true,characterData:true,
  attributes:true,attributeFilter:["open","hidden","aria-pressed","aria-current","aria-busy"]});
for (const name of ["hashchange","change","input"]) window.addEventListener(name,sync);
login.addEventListener("close",sync);
host.addEventListener("click", event => event.stopPropagation());
sync();

function addLine(kind, text) {
  const p = document.createElement("div");
  p.className = kind;
  p.textContent = text;
  log.append(p);
  log.scrollTop = log.scrollHeight;
  return p;
}
function update() {
  const empty = session.remaining === 0;
  clearTimeout(resetTimer);
  if (!chat.hidden && !sending && session.resetAt) {
    resetTimer = setTimeout(() => { if (!chat.hidden && !sending) openChat(); },
      Math.max(1000,session.resetAt - Date.now() + 500));
  }
  q("#quota").textContent = session.remaining == null ? "無制限" : "本日あと" + session.remaining + "問";
  q("#clear").disabled = sending || !history.length;
  input.disabled = empty || !session.ready;
  q("#send").disabled = input.disabled || sending || !input.value.trim();
  q("#limit")?.remove();
  if (input.disabled) {
    const line = addLine("status",empty ? "今日の質問は上限に達しました。日本時間の午前0時にリセットされます。" :
      "AIチャットは現在準備中です。");
    line.id = "limit";
  }
}
function clearChat() {
  history.length = 0;
  input.value = "";
  log.replaceChildren();
  addLine("status","開いている画面と選択内容を質問に添付します。");
  if (session.ready && session.remaining !== 0) {
    for (const prompt of ["今の局面を解説して","選んだハンドの頻度とEVを比較して"]) {
      const example = document.createElement("button");
      example.className = "example";
      example.textContent = prompt;
      example.onclick = () => { input.value = prompt; update(); input.focus(); };
      log.append(example);
    }
  }
  update();
}
function closeChat() {
  chat.hidden = true;
  launch.setAttribute("aria-expanded","false");
  launch.focus({preventScroll:true});
}
q("#close").onclick = closeChat;
q("#clear").onclick = clearChat;
root.addEventListener("keydown", event => {
  if (event.key === "Escape" && !chat.hidden) {
    event.preventDefault();
    event.stopPropagation();
    closeChat();
  }
});
async function request(body) {
  if (body) {
    const {pageRelease} = await import("./data-source.js");
    body = {...body, release:await pageRelease()};
  }
  const response = await fetch("/api/chat",body ? {
    method:"POST",headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  } : {cache:"no-store"});
  const data = await response.json();
  if (typeof data.signedIn !== "boolean") throw Error();
  return data;
}
async function openChat() {
  if (launch.disabled || terms.open) return;
  launch.disabled = true;
  q("#notice").hidden = true;
  try {
    const state = await request();
    if (!state.signedIn) {
      if (!chat.hidden) closeChat();
      return showLogin();
    }
    if (login.open) login.close();
    const reset = session?.id !== state.id;
    session = state;
    launch.setAttribute("aria-expanded","true");
    chat.hidden = false;
    if (reset) clearChat();
    else update();
    sync();
    q("#close").focus({preventScroll:true});
    log.scrollTop = log.scrollHeight;
  } catch {
    q("#notice").textContent = "ログイン状態を確認できません。再度お試しください。";
    q("#notice").hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => q("#notice").hidden = true, 6000);
  } finally {
    launch.disabled = false;
  }
}
launch.onclick = () => chat.hidden ? openChat() : closeChat();
window.addEventListener("pageshow", e => { if (e.persisted && !chat.hidden) closeChat(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !chat.hidden && !sending) openChat();
});

input.oninput = () => {
  input.style.height = "";
  input.style.height = input.scrollHeight + "px";
  update();
};
input.onkeydown = event => {
  if (event.key === "Enter" && !event.isComposing && !event.shiftKey && !matchMedia("(pointer:coarse)").matches) {
    event.preventDefault();
    q("form").requestSubmit();
  }
};
q("form").onsubmit = async event => {
  event.preventDefault();
  const question = input.value.trim();
  if (sending || !question || input.disabled) return;
  const context = captureContext();
  const owner = session.id;
  sending = true;
  if (!history.length) log.replaceChildren();
  const asked = addLine("question",question);
  const label = document.createElement("small");
  label.textContent = context.label;
  asked.prepend(label);
  input.value = "";
  input.oninput();
  const pending = addLine("status","データを確認中…");
  try {
    const result = await request({question, context, history:history.slice(-3), accepted:true, id:owner});
    if (session.id !== owner) return;
    if (!result.signedIn || result.id !== owner) {
      closeChat();
      session = undefined;
      log.replaceChildren();
      history.length = 0;
      if (!result.signedIn) showLogin();
      else await openChat();
      return;
    }
    session = result;
    if (!result.answer) {
      if (result.error) addLine("error",result.error);
      if (!input.value) input.value = question;
      return;
    }
    history.push({question, label:context.label, answer:result.answer.slice(0,1200)});
    const answer = addLine("answer",result.answer);
    for (const source of result.sources) {
      if (!/^\/(?:(?:boards|runouts|river)(?:\.html)?)?(?:#|$)/.test(source.url)) continue;
      const a = document.createElement("a");
      a.className = "source";
      a.href = source.url;
      a.textContent = source.title;
      a.target = "_blank";
      a.rel = "noopener";
      answer.append(a);
    }
    log.scrollTop = answer.offsetTop - log.offsetTop - 16;
  } catch {
    addLine("error","回答を取得できません。接続を確認してください。");
    if (!input.value) input.value = question;
  } finally {
    pending.remove();
    sending = false;
    if (session) update();
  }
};
