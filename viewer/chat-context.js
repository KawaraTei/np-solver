// Capture only the solver's own output at send time. Never include the page
// body, query string, imported histories, saved names, or free-text inputs.
const one = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector))
  .filter(node => !node.closest("[hidden],dialog:not([open])"));
const clean = value => value.trim().replace(/\s+/g, " ");
const contents = node => node ? clean([...node.childNodes].map(part => part.textContent).join(" ")) : "";
const text = selector => contents(all(selector)[0]);
const selected = selector => text(selector + ' [aria-pressed="true"]');
const board = selector => all(selector + " .playing-card").map(card => card.textContent).join("");
const rows = (selector, max = 12) => all(selector).slice(0, max).map(row =>
  [...row.children].filter(cell => !cell.hidden).map(contents).join(" | ").slice(0, 220));
const label = (...parts) => parts.filter(Boolean).join(" · ").slice(0, 70);
const active = selector => all(selector + ' [aria-pressed="true"]')[0];

function preflop(hash) {
  const [depth, node] = hash.slice(1).split("/");
  const hand = text("#hand"), table = document.title.split(" · ")[0];
  const depthLabel = depth && !table.includes("bb") ? depth + "bb" : "";
  const heading = text("#heading");
  const opener = node?.split(/[.-]/)[0];
  const spot = opener && !heading.startsWith(opener) ? opener + " → " + heading : heading;
  return {
    label: label(table, depthLabel, spot, hand),
    table, stackBB: depth && Number(depth), node, hand, heading,
    history: all("#history .trail span").map(step => step.textContent),
    pot: text("#pot"), reach: text("#history .arrival"), remaining: text("#own"),
    view: selected(".mode") || contents(active("#totals")?.querySelector("span")) + "頻度",
    chart: selected("#depthBox"), actions: rows("#detail tr"),
    note: text("#message") || text("#detail .hint")
  };
}

function boards() {
  const cards = board("#community");
  const hand = text("#hand").split(" ")[0];
  const combo = active("#suitsPanel")?.title.split(/\s/)[0];
  const actor = text("#actor").split(" ")[0];
  return {
    label: label(cards, actor || text("#end h2"), combo || hand),
    board: cards, table: text("#context"), actor, hand, combo,
    history: all("#trail button:not(.skip)").map(step => step.textContent),
    pot: text("#pot"), stack: label(text("#stackLabel"), text("#left")),
    view: selected("#turn .segments:not(#mixMode)"),
    frequencyFor: selected("#mixMode"), choices: rows("#choices button"),
    ev: text("#selection > span:last-child"), actions: rows("#breakdown .break-row"),
    note: label(text("#amountNote"), text("#rare")), result: text("#end"),
    scope: text("#scope"), accuracy: text("#accuracyLine")
  };
}

function runouts() {
  const cards = board("#board");
  const tab = selected("#tabs");
  const detail = all(".play-hand")[0];
  const hands = !one("#hands").hidden;
  const handSeat = selected("#hands .segments");
  const hand = hands ? one("#hands select")?.value :
    text(".play-hand .pick-line button").split(" ")[0] || selected("#play .matrix");
  const combo = active(hands ? "#hands .suits" : ".play-hand .combo-list")?.getAttribute("aria-label");
  const actor = one(".play-choices")?.getAttribute("aria-label")?.split("の")[0];
  const result = {
    label: label(cards, detail ? actor : tab, handSeat, combo || hand),
    board: cards, table: text("#spot"), tab: detail ? "ハンド別の戦略" : tab,
    flop: text("#lines .notation"), turn: selected(".line-choice"),
    actor, decision: selected("#play .decision") || text("#play .trace"),
    pot: text("#play .node-pot"), range: rows(".play-choice"),
    hand, combo, handSeat, ev: text(".pick-value"), actions: rows(".pick-mixes tr"),
    note: text(".absent") || text(".rare-node") || text(".play-loading"),
    comparison: rows("#comparison .headline tr"), texture: text("#texture"),
    comparedStreet: selected(".which-side"), aggregation: selected("#examples .segments"),
    metric: text("#examples option:checked"), chart: selected(".chart-tools"),
    equity: rows("#study-chart tr")
  };
  if (hands) {
    result.handAnalysis = rows("#hands .one-hand tr");
    result.handType = text("#hands .one-hand p");
  }
  if (!one("#bets").hidden) {
    result.replyMode = selected(".reply-mode");
    result.responses = all("#bets .actions").map(section => ({
      line: contents(section.querySelector("h3")),
      sizes: [...section.querySelectorAll(".response-link")].map(row => row.title)
    }));
  }
  return result;
}

function river() {
  const solved = !one("#result").hidden;
  const cards = board(solved ? "#outBoard" : "#board");
  const hand = text("#suits .choice-head h2").split(" ")[0];
  const combo = active("#suits")?.getAttribute("aria-label")?.split(" ")[0];
  const actor = text("#actor").replace(/ の判断$/, "");
  const result = {
    label: label("リバー解析", cards, solved ? actor : "条件", combo || hand),
    board: cards, solved, actor, hand, combo, pot: text("#potNow"),
    history: text("#path"), view: selected("#modes"), frequencyFor: selected("#decision .bar-legend"),
    selection: text("#actionTable .choice-head"), actions: rows("#actionTable tr"),
    note: text("#riverRisk") || text("#actionTable .hint"), accuracy: text("#metrics"),
    conditions: text("#qualityInfo")
  };
  if (!solved) {
    result.editing = selected("#ranges");
    result.ranges = all("#ranges button").map(contents);
    result.brush = selected("#brushes");
    result.settings = { jam: one("#jam").checked, raiseUnit: one("#raiseUnit").value };
    for (const key of ["pot", "stack", "bets", "raises", "rake", "cap", "target", "iterations"]) {
      const value = one("#" + key).value.trim();
      if (/^[\d.,、，\s]{1,64}$/.test(value)) result.settings[key] = value;
    }
  }
  return result;
}

function tripleDraw() {
  const hand = board("#five"), heading = text("#phase");
  return {
    label: label("27TD", heading, selected("#actions .segments"), hand),
    table: text(".structure"), heading, hand, seat: text("#handTitle"),
    history: all("#trail > *").map(step => step.textContent),
    pot: text("#potSize"), conditions: text("#metrics"),
    choices: rows("#actions .action"), result: all("#actions > :is(span,strong)").map(contents),
    view: selected("#modes"), grouping: text("#grouping option:checked"),
    range: rows("#rangeHead, #rangeList [aria-pressed=true]"), scope: text("#groupCaption"),
    handType: text("#handStatus"), actions: rows("#handRows > div, #handRows > button"),
    exchange: text("#drawResult .result-title"), keep: all("#five button[aria-pressed=false] .playing-card").map(contents),
    outcomes: rows("#drawResult .hit, #drawResult .share-line"), comparison: rows("#vs[open] .vs-line"),
    blockers: rows("#blockers[open] .block-line", 14),
    note: [text("#warning"), text("#rare"), text("#handNote")].filter(Boolean)
  };
}

function feedback(hash) {
  const hand = selected("#content .matrix");
  const combo = hash.startsWith("#flop/") ? hash.split("/")[5] : "";
  const cards = board(".flopLine");
  const tab = text("#studyNav [aria-current]");
  return {
    label: label("先読みの効果", tab, cards, combo || hand), tab, board: cards, hand, combo,
    selection: all("#content [aria-pressed=true]").map(node => node.textContent),
    decision: text("#content .decision [aria-current]"), actions: rows(".holding .choiceTable > div")
  };
}

function withPanel(context) {
  const title = text("dialog[open] .dialog-head h2");
  if (!title || one("dialog[open] .play-hand")) return context;
  // A comparison can navigate to another board without changing the
  // underlying action table. Distinguish its numbers from that table.
  const horizon = one("dialog[open] #body .horizon");
  const mini = selector => all("#body " + selector + " .mini-card").map(card => card.textContent).join("");
  const caption = horizon ? label(title, mini(".analysis-context"),
    text("#body .analysis-context > span:last-child:not(.mini-card)"), mini(".kinds")) :
    label(title, context.label);
  const root = "dialog[open] :is(#body .analysis,#body .equity-panel,#dialogBody .size-panel,#dialogBody .compare-list)";
  const choices = all(root + " :is([aria-pressed=true],option:checked)")
    .slice(0, 12).map(el => clean(el.textContent).slice(0, 80));
  const selection = [".analysis-context", ".kinds", ".guide-text h3", ".size-title"]
    .map(selector => text(root + " " + selector)).filter(Boolean);
  const values = rows(root + " :is(.hz-row,tr)", 16);
  return { ...(horizon ? {} : context), label: caption, panel: { title, choices, selection, values } };
}

const screens = { preflop, boards, runouts, river, feedback, "27td": tripleDraw };

// The river editor does not rewrite its URL. Accept known entry routes only.
const riverRoutes = [
  /^#manual$/,
  /^#boards\/[a-z0-9-]+\/[0-7]{4,15}(?:\/[AKQJT2-9shdco]{2,4})?$/,
  /^#runout\/[a-z0-9-]+\/[A2-9TJQK][shdc]\/[A2-9TJQK][shdc]\/[01]$/,
  /^#\d+\/[\w.-]+\/(?:Call|Check|Fold)(?:\/[AKQJT2-9so]{2,3})?$/
];
function route(key) {
  const raw = location.hash;
  if (!/^#[\w./?=&%-]{1,240}$/.test(raw)) return "";
  if (key === "river" && !riverRoutes.some(pattern => pattern.test(raw))) return "";
  return raw;
}

export function captureContext() {
  const page = location.pathname.replace(/\/$/, "").split("/").pop().replace(/\.html$/, "");
  const key = Object.hasOwn(screens, page) ? page : "preflop";
  const fallback = { page: key, hash: "", label: text("header h1") || "プリフロップ" };
  if (one("main[hidden],main [aria-busy=true],#screen[hidden],#study[hidden]")) return fallback;
  const hash = route(key);
  const { label: caption, ...context } = withPanel(screens[key](hash));
  context.equityCursor = all(".eq-plot[aria-valuetext]").map(plot => plot.getAttribute("aria-valuetext"));
  const result = { page: key, hash, label: caption || fallback.label };
  let remaining = 6000 - JSON.stringify(result).length;
  for (const [name, value] of Object.entries(context)) {
    if (value == null || value === "" || Array.isArray(value) && !value.length) continue;
    const size = JSON.stringify({[name]: value}).length - 1;
    if (size <= remaining) {
      result[name] = value;
      remaining -= size;
    }
  }
  return result;
}
