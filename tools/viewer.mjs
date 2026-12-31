import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { groupKey as key, comboCount, comparisonSpots, directId, firstMix, Library, profileFor } from "../viewer/strategy.js";
import { responseToThreeBet, threeBetReplies } from "./fold-response.mjs";
import { continuationReader } from "./continuation.mjs";
import { sizeReports, sizeGuide, seatGuide } from "./size-reports.mjs";
import { boardBytes, boardFile } from "./board-catalog.mjs";
import { boardTransfer } from "./board-transfer.mjs";
import { viewerBoards } from "./runout-library.mjs";

const ui = fileURLToPath(new URL("../viewer/", import.meta.url));
const shared = ["mark.svg", "theme.css", "river.css", "river-cards.js", "board-ui.js"];
const draw = ["27td.html", "27td.css", "27td.js", "td-hand.js", "td-text.js", "td-worker.js",
  "td-cards.js", "td-model.js", "td-solver.js", "td-study.js"];
const holdem = ["index.html", "app.js", "strategy.js", "data-source.js", "defense.js", "sizes.js", "raise-hands.js",
  "river.html", "river-ui.js", "river-report.js", "river-worker.js",
  "river-solver.js", "river-source.js", "boards-btn-bb.json",
  "boards.html", "boards.css", "boards.js", "board-data.js", "board-transfer.js", "board-study.js", "board-inspector.js",
  "range-equity.js", "equity-chart.js", "equity-chart.css", "runout-types.js",
  "runout-data.js", "runouts.html", "runouts.css", "runouts.js", "runout-report.js", "runout-notes.js",
  "runout-examples.js", "runout-actions.js", "runout-solve.js",
  "board-horizon.js", "board-compare.js", "board-blockers.js", "board-cost.js", "board-cost-hands.js",
  "feedback.html", "feedback.css", "feedback.js", "feedback-data.js",
  "board-guide.js", "board-notes.js", "board-import.js", "hand-history.js", "history-match.js", "history-line.js"];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const [cmd, folder = "library", arg] = process.argv.slice(2);
const combined = !process.argv.includes("--holdem-only");
const assets = [...shared, ...holdem, ...(combined ? [...draw, "game-switch.js"] : [])];
// The menu exists only when both games are installed together locally.
async function asset(name) {
  const bytes = await readFile(join(ui, name));
  const game = name === "index.html" ? "holdem" : name === "27td.html" ? "draw" : null;
  if (!combined || !game) return bytes;
  return Buffer.from(bytes.toString().replace("</head>",
    `  <script type="module" src="./game-switch.js" data-game="${game}"></script>\n</head>`));
}
const data = resolve(folder, "data");
const group = "(?:UTG|HJ|CO|BTN|SB)(?:\\.field|\\.(?:HJ|CO|BTN|SB)\\.BB(?:\\.joint)?)?";
const namePattern = new RegExp("^\\d+-" + group + "-[a-f0-9]{16}\\.json$");
const packPattern = new RegExp("^(" + group + ")(?:-summary|(?:-(?:HJ|CO|BTN|SB|BB|[ocfrjl]))*-hands)\\.bin$");
const encode = value => Buffer.from(JSON.stringify(value));

// Benchmarks are annotations, never solver inputs. Ship a row only with
// the precise strategy used to compute it, including in the local server.
async function catalogBytes(catalog, sizes, boards) {
  const entries = catalog.entries.map(({stack, opener, caller, solveOpen, field, decisions}) =>
    ({stack, opener, caller, solveOpen, field, decisions}));
  const local = join(data, "..", "comparison.json");
  const compared = existsSync(local) ? local : join(ui, "..", "benchmarks", "nl50-100.json");
  let comparison;
  if (existsSync(compared)) {
    const { report, revisions, source } = JSON.parse(await readFile(compared));
    assert(source.name && /^https:\/\//.test(source.url) && source.stack === 100 && source.rake === .05 && source.cap === 4);
    assert.deepEqual(report.map(r => r.spot), comparisonSpots);
    const library = new Library(catalog);
    const exact = report.every(row => {
      const group = row.id.split("-")[0];
      const [opener, actor] = row.spot.split("-");
      const target = directId(library, opener, actor, 100);
      return (!target || target === row.id) && catalog.entries.some(e => e.stack === 100 && key(e) === group && revisions[group] === e.digest);
    });
    if (exact && catalog.rake === .05 && catalog.cap === 4) comparison = { report, source };
    else if (compared === local && cmd !== "serve") throw Error("Comparison is stale. Regenerate it for the solved trees before export.");
  }
  const studies = Object.fromEntries([...sizes].map(([seat, report]) =>
    [seat, ["opens","raises"].filter(k => report[k])]));
  return encode({ ...catalog, entries, comparison, studies, sizeGuide:sizeGuide(sizes),
    seatGuide:seatGuide(sizes), boardCount:boards?.book.boards.length });
}

// Include the control mix only in the requested hand table. In particular it
// never increases the catalogue or the first load of a different stack.
async function priceStudies(catalog) {
  const local = join(data, "..", "squeezes.json");
  const path = existsSync(local) ? local : join(ui, "..", "benchmarks", "squeezes-nl50-100.json");
  if (!existsSync(path)) return;
  const bytes = await readFile(path);
  const { revisions, baseline, report } = JSON.parse(bytes);
  const exact = catalog.threeWay?.squeezePlusCallStack === 100 &&
    Object.entries(revisions).every(([group, digest]) => catalog.entries.some(e =>
      e.stack === 100 && (e.field || e.solveOpen) && key(e) === group && e.digest === digest));
  if (!exact) {
    if (path === local && cmd !== "serve") throw Error("Squeeze comparison is stale. Regenerate it for the solved trees.");
    return;
  }
  const rows = new Map();
  for (const { id, ...row } of report) {
    const group = id.split("-")[0];
    assert(!rows.has(id) && revisions[group] && /^[0-9a-f]{64}$/.test(baseline[group]));
    assert(row.controlMix.length === 169 && row.frequencies.length === 2);
    rows.set(id, row);
  }
  return { rows, revision: createHash("sha256").update(bytes).digest("hex") };
}
function checkPrices(row, names, n) {
  const size = n.actions.find(a => a.move === "Squeeze")?.to ?? null;
  assert.equal(row.sizes[1], size);
  assert.equal(row.sizes[0], size === null ? null : Math.round(n.facing * 50) / 10);
  const rates = [[0,0,0], [0,0,0]];
  let tv = 0;
  for (const [i, h] of names.entries()) {
    const w = comboCount(h) / 1326;
    const p = row.controlMix[i], q = firstMix(n, i);
    assert(p.length === 3 && p.every(v => v >= 0 && v <= 1) && Math.abs(p[0]+p[1]+p[2]-1) < .000003);
    for (let k = 0; k < 3; ++k) {
      tv += w * Math.abs(p[k] - q[k]) / 2;
      rates[0][k] += w * p[k];
      rates[1][k] += w * q[k];
    }
  }
  assert(Math.abs(tv - row.tv) < .000002, n.id);
  assert(rates.every((a,i) => a.every((v,k) => Math.abs(v - row.frequencies[i][k]) < .000002)), n.id);
}

// Transpose stack-major files into one navigation summary per line and one
// hand table per decision. Comparing 15 depths never fetches 15 whole trees.
let reader;
function continuationValues(tree, catalog) {
  if (tree.stack !== catalog.threeWay?.field?.stack ||
      !/^(SB|\w+\.field|BTN\.SB\.BB\.joint)$/.test(tree.nodes[0].id)) return;
  const order = catalog.hands.join(",");
  if (reader?.order !== order) reader = { order, evaluate: continuationReader(catalog.hands) };
  return reader.evaluate(tree).best;
}
function bundle(trees, catalog, prices) {
  const names = catalog.hands;
  const details = new Map();
  const rows = trees.map(t => {
    const optimized = continuationValues(t, catalog);
    const nodes = t.nodes.map(({ own, actions, ...n }) => {
      const file = n.id + "-hands.bin";
      assert(packPattern.test(file));
      if (!details.has(file)) details.set(file, []);
      const values = n.level <= 2 && n.id !== "SB-BB-l" ? optimized?.get(n.id) : undefined;
      const hands = actions.map(({ move, mix, ev }, i) => ({
        move, mix, ev, best: values?.[i].map(v => +v.toFixed(5))
      }));
      const bb = { ...n, actions };
      const response = responseToThreeBet(names, t, bb, true);
      const replies = response && threeBetReplies(t, bb, response);
      const squeezeStudy = t.stack === 100 ? prices?.rows.get(n.id) : undefined;
      details.get(file).push({ stack: t.stack, own, actions: hands, replies, squeezeStudy });
      return { ...n, actions: actions.map(({ mix, ev, ...a }) => a) };
    });
    return { stack: t.stack, opener: t.opener, history: [t.history.at(-1)], nodes };
  });
  const files = new Map();
  files.set(trees[0].nodes[0].id + "-summary.bin", gzipSync(encode(rows)));
  for (const [file, hands] of details) files.set(file, gzipSync(encode(hands)));
  return files;
}

async function checkedTree(e) {
  assert(namePattern.test(e.file));
  const buf = await readFile(join(data, e.file));
  assert.equal(createHash("sha256").update(buf).digest("hex"), e.digest, e.file);
  return { tree: JSON.parse(buf), size: buf.length };
}

// Cache only projections of verified local files. A new completed solve
// replaces the affected group without restarting the loopback server.
const cache = new Map();
async function servePack(name) {
  const seat = packPattern.exec(name)?.[1];
  const sizing = /^(UTG|HJ|CO|BTN|SB)-sizes\.json$/.exec(name)?.[1];
  const ranges = /^ranges-[a-f0-9]{20}\.bin$/.test(name);
  const postflop = name==="boards.json" || boardFile.test(name);
  if (!seat && !sizing && !ranges && !postflop && name !== "index.json") throw new Error();
  const catalog = JSON.parse(await readFile(join(data, "index.json")));
  if (postflop) {
    const boards = await viewerBoards(folder,catalog,false);
    if (!boards) return;
    if (name==="boards.json") return encode(boards.book);
    if (boards.names.has(name)) return boardTransfer(await boardBytes(folder,name));
    return;
  }
  if (!seat) {
    const rangeFiles = new Map();
    const sizes = await sizeReports(catalog, folder, false, rangeFiles);
    if (ranges) return rangeFiles.get(name)?.();
    return sizing ? encode(sizes.get(sizing)) : catalogBytes(catalog, sizes, await viewerBoards(folder,catalog,false));
  }
  const entries = catalog.entries.filter(e => key(e) === seat);
  if (!entries.length) throw new Error();
  const prices = entries.some(e => e.field || e.solveOpen) ? await priceStudies(catalog) : undefined;
  const revision = entries.map(e => e.digest).join("-") + (prices?.revision ?? "");
  if (cache.get(seat)?.revision !== revision) {
    const files = Promise.all(entries.map(checkedTree)).then(rows => bundle(rows.map(r => r.tree), catalog, prices));
    cache.set(seat, { revision, files });
    files.catch(() => { if (cache.get(seat)?.files === files) cache.delete(seat); });
  }
  const buf = (await cache.get(seat).files).get(name);
  if (!buf) throw new Error();
  return buf;
}

async function inspect(writeTo) {
  const index = await readFile(join(data, "index.json"));
  const catalog = JSON.parse(index);
  const rangeFiles = new Map();
  const sizes = await sizeReports(catalog, folder, true, rangeFiles);
  const boards = await viewerBoards(folder,catalog,true);
  const packedIndex = await catalogBytes(catalog, sizes, boards);
  const prices = await priceStudies(catalog);
  let priceRows = 0;
  assert.equal(catalog.version, "pf-1");
  assert.equal(new Set(catalog.hands).size, 169);
  const liveFiles = new Set(catalog.entries.map(e => e.file));
  assert.equal(liveFiles.size, catalog.entries.length);
  assert(liveFiles.size > 0);
  const trees = new Map();
  const groups = new Map(catalog.entries.map(e => [e.stack + "/" + key(e), e]));
  assert.equal(groups.size, liveFiles.size);
  const allowance = new Set(["index.json", ...rangeFiles.keys(), ...[...sizes.keys()].map(o => o + "-sizes.json")]);
  if (writeTo) {
    await mkdir(join(writeTo, "data"), { recursive: true });
    for (const item of await readdir(writeTo))
      assert(item === "data" || assets.includes(item), "Use a dedicated export directory");
  }
  let count = 0, bytes = index.length, maxGain = 0, maxDelta = 0, maxPost = 0;
  for (const e of catalog.entries) {
    const { tree, size } = await checkedTree(e);
    assert.equal(e.file, e.stack + "-" + key(e) + "-" + tree.id + ".json");
    assert.equal(tree.stack, e.stack);
    assert.equal(tree.opener, e.opener);
    assert.equal(tree.nodes.length, e.decisions);
    const ids = new Set(tree.nodes.map(n => n.id));
    assert.equal(ids.size, e.decisions);
    assert.equal(tree.nodes[0].id, key(e));
    if (e.caller) {
      const response = key(e) + (e.solveOpen ? "-o" : "");
      if (e.solveOpen) {
        const start = tree.nodes[0];
        assert.equal(start.actor, e.opener);
        assert.equal(start.probability, 1);
        assert.equal(start.actions.find(a => a.move === "Open")?.next, response);
        const fold = tree.nodes.find(n => n.id === response + "-f");
        assert.equal(fold.actor, "BB");
        assert(!fold.actions.some(a => a.move === "Squeeze"));
      } else assert(groups.has(e.stack + "/" + e.opener), "Missing opening range");
      assert.equal(tree.nodes.find(n => n.id === response).actor, e.caller);
      const blind = tree.nodes.find(n => n.id === response + "-c");
      assert.equal(blind.actor, "BB");
      assert(Math.abs(blind.pot - (2 * blind.facing + (e.caller === "SB" ? 1 : 1.5))) < 1e-5);
    }
    const last = tree.history.at(-1);
    const model = profileFor(catalog, e.stack);
    assert.equal(last.round, e.caller || e.field ? model.threeWay.accuracy.rounds :
      e.opener === "SB" && model.limpRounds || model.accuracy.rounds);
    assert(last.gain >= -1e-8 && last.maxPostGainFraction >= -1e-8);
    maxGain = Math.max(maxGain, last.gain);
    maxDelta = Math.max(maxDelta, last.rangeDelta);
    maxPost = Math.max(maxPost, last.maxPostGainFraction);
    for (const n of tree.nodes) {
      const msg = e.file + " " + n.id;
      if (e.stack === 100 && prices?.rows.has(n.id)) {
        checkPrices(prices.rows.get(n.id), catalog.hands, n);
        priceRows++;
      }
      assert(n.probability >= 0 && n.probability <= 1 && n.pot >= 1.5, msg);
      assert.equal(n.own.length, 169);
      assert(n.own.every(x => x >= 0 && x <= 1));
      const response = responseToThreeBet(catalog.hands, tree, n, true);
      if (response) {
        const three = n.actions.find(a => a.move === "ThreeBet");
        const fold = response.reply.actions.find(a => a.move === "Fold");
        // Reconstruct the unconditional arrival masses independently of the
        // C# engine. Saved per-hand frequencies are rounded to five decimals.
        let arrives = 0, raises = 0, folded = 0;
        for (const [i, name] of catalog.hands.entries()) {
          const p = response.reach[i] * comboCount(name) / 1326;
          arrives += p;
          raises += p * three.mix[i];
          folded += p * three.mix[i] * response.fold[i];
        }
        assert(Math.abs(arrives - n.probability) < .00003, msg + " blocker reach");
        assert(Math.abs(raises - response.reply.probability) < .00003, msg + " 3-bet reach");
        assert(Math.abs(folded - response.reply.probability * fold.frequency) < .00003, msg + " opener fold");
        const replies = threeBetReplies(tree, n, response);
        for (const r of replies) {
          const prob = response.reach.reduce((v, a, i) =>
            v + a * comboCount(catalog.hands[i]) / 1326 * three.mix[i] * r.probability[i], 0);
          const saved = response.reply.actions.find(a => a.move === r.move);
          assert(Math.abs(prob - response.reply.probability * saved.frequency) < .00003, msg + " " + r.move);
        }
        for (let i = 0; i < 169; ++i) {
          const p = replies.reduce((s, r) => s + r.probability[i], 0);
          const ev = replies.reduce((s, r) => s + r.contribution[i], 0);
          assert(Math.abs(p - 1) < .00003 && Math.abs(ev - three.ev[i]) < .000001, msg + " 3-bet EV");
        }
      }
      assert(Math.abs(n.actions.reduce((s, a) => s + a.frequency, 0) - 1) < 1e-6, msg);
      for (const a of n.actions) {
        assert(!a.next || ids.has(a.next), msg);
        if ((e.caller || e.field) && a.next) {
          const child = tree.nodes.find(n => n.id === a.next);
          assert(Math.abs(child.probability - n.probability * a.frequency) < 1e-7, msg + " reach");
          assert(Math.abs(child.pot - n.pot - (a.to - n.paid)) < 1e-5, msg + " pot");
        }
        assert(a.to <= e.stack && a.mix.length === 169 && a.ev.length === 169, msg);
        assert(a.ev.every(Number.isFinite) && a.mix.every(x => x >= 0 && x <= 1), msg);
        if (a.move === "Fold") assert(a.ev.every(x => x === 0), msg);
      }
      for (let h = 0; h < 169; ++h)
        assert(Math.abs(n.actions.reduce((s, a) => s + a.mix[h], 0) - 1) <= .000021, msg);
      count++;
    }
    bytes += size;
    if (writeTo) {
      if (!trees.has(key(e))) trees.set(key(e), []);
      trees.get(key(e)).push(tree);
      allowance.add(key(e) + "-summary.bin");
      for (const id of ids) allowance.add(id + "-hands.bin");
    }
  }
  assert.equal(priceRows, prices?.rows.size ?? 0, "Unknown decision in squeeze report");
  if (boards) {
    allowance.add("boards.json");
    for (const name of boards.names) {
      allowance.add(name);
      const buf = await boardBytes(folder,name);
      if (writeTo) await writeFile(join(writeTo,"data",name),boardTransfer(buf));
    }
    if (writeTo) await writeFile(join(writeTo,"data","boards.json"),encode(boards.book));
  }
  if (writeTo) {
    for (const item of await readdir(join(writeTo, "data")))
      assert(allowance.has(item), "Stale data present. Export into a new directory.");
    for (const groupTrees of trees.values()) {
      for (const [name, contents] of bundle(groupTrees, catalog, prices)) {
        assert(packPattern.test(name) && allowance.has(name));
        await writeFile(join(writeTo, "data", name), contents);
      }
    }
    for (const [seat, report] of sizes) await writeFile(join(writeTo, "data", seat + "-sizes.json"), encode(report));
    for (const [name, pack] of rangeFiles) await writeFile(join(writeTo, "data", name), pack());
    for (const name of assets) await writeFile(join(writeTo, name), await asset(name));
    await writeFile(join(writeTo, "data", "index.json"), packedIndex);
  }
  console.log({ depths: new Set(catalog.entries.map(e => e.stack)).size, files: liveFiles.size,
    decisions: count, bytes, maxGain, maxDelta, maxPost });
}

if (cmd === "export-27td" && process.argv[3]) {
  const output = resolve(folder);
  const names = [...shared, ...draw];
  const filename = n => n === "27td.html" ? "index.html" : n;
  await mkdir(output, {recursive:true});
  for (const item of await readdir(output))
    assert(names.map(filename).includes(item), "Use a dedicated Triple Draw export directory");
  for (const name of names) await writeFile(join(output, filename(name)), await readFile(join(ui, name)));
  console.log("2-7 Triple Draw", names.length, "files");
} else if (cmd === "serve") {
  const port = Number(arg ?? 7361);
  createServer(async (req, res) => {
    try {
      const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
      if (!["GET", "HEAD"].includes(req.method)) throw new Error();
      const buf = file.startsWith("data/") ? await servePack(file.slice(5)) :
        assets.includes(file) ? await asset(file) : null;
      if (!buf) throw new Error();
      res.writeHead(200, { "Content-Type": file.endsWith(".bin") ? "application/octet-stream" : types[extname(file)] + "; charset=utf-8",
        "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
      res.end(req.method === "HEAD" ? null : buf);
    } catch { res.writeHead(404); res.end(); }
  }).listen(port, "127.0.0.1", () => {
    const url = "http://127.0.0.1:" + port + "/";
    console.log(url);
    if (process.argv.includes("--open") && process.platform === "win32") {
      const exe = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
        .filter(Boolean).map(root => join(root, "Google", "Chrome", "Application", "chrome.exe")).find(existsSync);
      if (exe) spawn(exe, [url], { detached: true, stdio: "ignore" }).unref();
    }
  });
} else if (cmd === "check" || cmd === "export" && arg) {
  await inspect(cmd === "export" ? resolve(arg) : undefined);
} else {
  console.error("Usage: node tools/viewer.mjs serve <library> [port] | check <library> | export <library> <directory> [--holdem-only] | export-27td <directory>");
  process.exitCode = 2;
}
