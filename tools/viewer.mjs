import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";

const ui = fileURLToPath(new URL("../viewer/", import.meta.url));
const assets = ["index.html", "mark.svg", "app.js", "strategy.js", "theme.css",
  "river.html", "river.css", "river-ui.js", "river-report.js", "river-worker.js",
  "river-cards.js", "river-solver.js", "river-source.js"];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const [cmd, folder = "library", arg] = process.argv.slice(2);
const data = resolve(folder, "data");
const group = "(?:UTG|HJ|CO|BTN|SB)(?:\\.(?:HJ|CO|BTN|SB)\\.BB)?";
const namePattern = new RegExp("^\\d+-" + group + "-[a-f0-9]{16}\\.json$");
const packPattern = new RegExp("^(" + group + ")(?:-summary|(?:-(?:HJ|CO|BTN|SB|BB|[cfrjl]))*-hands)\\.json$");
const key = e => e.caller ? [e.opener, e.caller, "BB"].join(".") : e.opener;
const encode = value => Buffer.from(JSON.stringify(value));

function catalogBytes(catalog) {
  const entries = catalog.entries.map(({stack, opener, caller, decisions}) => ({stack, opener, caller, decisions}));
  return encode({ ...catalog, entries });
}

// Transpose stack-major files into one navigation summary per line and one
// hand table per decision. Comparing 15 depths never fetches 15 whole trees.
function bundle(trees) {
  const details = new Map();
  const rows = trees.map(t => {
    const nodes = t.nodes.map(({ own, actions, ...n }) => {
      const file = n.id + "-hands.json";
      assert(packPattern.test(file));
      if (!details.has(file)) details.set(file, []);
      const hands = actions.map(({ move, mix, ev }) => ({ move, mix, ev }));
      details.get(file).push({ stack: t.stack, own, actions: hands });
      return { ...n, actions: actions.map(({ mix, ev, ...a }) => a) };
    });
    return { stack: t.stack, opener: t.opener, history: [t.history.at(-1)], nodes };
  });
  const files = new Map();
  files.set(trees[0].nodes[0].id + "-summary.json", encode(rows));
  for (const [file, hands] of details) files.set(file, encode(hands));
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
  if (!seat && name !== "index.json") throw new Error();
  const catalog = JSON.parse(await readFile(join(data, "index.json")));
  if (name === "index.json") return catalogBytes(catalog);
  const entries = catalog.entries.filter(e => key(e) === seat);
  if (!entries.length) throw new Error();
  const revision = entries.map(e => e.digest).join("-");
  if (cache.get(seat)?.revision !== revision) {
    const files = Promise.all(entries.map(checkedTree)).then(rows => bundle(rows.map(r => r.tree)));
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
  assert.equal(catalog.version, "pf-1");
  assert.equal(new Set(catalog.hands).size, 169);
  const liveFiles = new Set(catalog.entries.map(e => e.file));
  assert.equal(liveFiles.size, catalog.entries.length);
  assert(liveFiles.size > 0);
  const trees = new Map();
  const groups = new Map(catalog.entries.map(e => [e.stack + "/" + key(e), e]));
  assert.equal(groups.size, liveFiles.size);
  const allowance = new Set(["index.json"]);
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
      assert(groups.has(e.stack + "/" + e.opener), "Missing opening range");
      assert.equal(tree.nodes[0].actor, e.caller);
      const blind = tree.nodes.find(n => n.id === key(e) + "-c");
      assert.equal(blind.actor, "BB");
      assert(Math.abs(blind.pot - (2 * blind.facing + (e.caller === "SB" ? 1 : 1.5))) < 1e-5);
    }
    const last = tree.history.at(-1);
    assert.equal(last.round, e.caller ? catalog.threeWay.accuracy.rounds :
      e.opener === "SB" && catalog.limpRounds || catalog.accuracy.rounds);
    assert(last.gain >= -1e-8 && last.maxPostGainFraction >= -1e-8);
    maxGain = Math.max(maxGain, last.gain);
    maxDelta = Math.max(maxDelta, last.rangeDelta);
    maxPost = Math.max(maxPost, last.maxPostGainFraction);
    for (const n of tree.nodes) {
      const msg = e.file + " " + n.id;
      assert(n.probability >= 0 && n.probability <= 1 && n.pot >= 1.5, msg);
      assert.equal(n.own.length, 169);
      assert(n.own.every(x => x >= 0 && x <= 1));
      assert(Math.abs(n.actions.reduce((s, a) => s + a.frequency, 0) - 1) < 1e-6, msg);
      for (const a of n.actions) {
        assert(!a.next || ids.has(a.next), msg);
        if (e.caller && a.next) {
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
      allowance.add(key(e) + "-summary.json");
      for (const id of ids) allowance.add(id + "-hands.json");
    }
  }
  if (writeTo) {
    for (const item of await readdir(join(writeTo, "data")))
      assert(allowance.has(item), "Stale data present. Export into a new directory.");
    for (const groupTrees of trees.values()) {
      for (const [name, contents] of bundle(groupTrees)) {
        assert(packPattern.test(name) && allowance.has(name));
        await writeFile(join(writeTo, "data", name), contents);
      }
    }
    for (const name of assets) await writeFile(join(writeTo, name), await readFile(join(ui, name)));
    await writeFile(join(writeTo, "data", "index.json"), catalogBytes(catalog));
  }
  console.log({ depths: new Set(catalog.entries.map(e => e.stack)).size, files: liveFiles.size,
    decisions: count, bytes, maxGain, maxDelta, maxPost });
}

if (cmd === "serve") {
  const port = Number(arg ?? 7361);
  createServer(async (req, res) => {
    try {
      const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
      if (!["GET", "HEAD"].includes(req.method)) throw new Error();
      const buf = file.startsWith("data/") ? await servePack(file.slice(5)) :
        assets.includes(file) ? await readFile(join(ui, file)) : null;
      if (!buf) throw new Error();
      res.writeHead(200, { "Content-Type": types[extname(file)] + "; charset=utf-8",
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
  console.error("Usage: node tools/viewer.mjs serve <library> [port] | check <library> | export <library> <directory>");
  process.exitCode = 2;
}
