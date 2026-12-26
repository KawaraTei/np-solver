import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";

const ui = fileURLToPath(new URL("../viewer/", import.meta.url));
const assets = ["index.html", "mark.svg", "app.js", "strategy.js", "theme.css"];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const [cmd, folder = "library", arg] = process.argv.slice(2);
const data = resolve(folder, "data");
const group = "(?:UTG|HJ|CO|BTN|SB)(?:\\.(?:HJ|CO|BTN|SB)\\.BB)?";
const namePattern = new RegExp("^\\d+-" + group + "-[a-f0-9]{16}\\.json$");
const summaryPattern = new RegExp("^data/(" + group + ")-summary\\.json$");
const key = e => e.caller ? [e.opener, e.caller, "BB"].join(".") : e.opener;

// The overview is derived from the same checked files as the detail views. Reading
// the depth chart or validating a jump needs only one small file per opening seat.
async function summary(catalog, seat) {
  const rows = [];
  for (const entry of catalog.entries.filter(e => key(e) === seat)) {
    assert(namePattern.test(entry.file));
    const tree = JSON.parse(await readFile(join(data, entry.file)));
    const nodes = tree.nodes.map(({ id, probability, actions }) => ({
      id, probability, actions: actions.map(({ move, to, frequency }) => ({ move, to, frequency }))
    }));
    rows.push({ stack: entry.stack, nodes });
  }
  return Buffer.from(JSON.stringify(rows));
}

async function inspect(writeTo) {
  const index = await readFile(join(data, "index.json"));
  const catalog = JSON.parse(index);
  assert.equal(catalog.version, "pf-1");
  assert.equal(new Set(catalog.hands).size, 169);
  const liveFiles = new Set(catalog.entries.map(e => e.file));
  assert.equal(liveFiles.size, catalog.entries.length);
  assert(liveFiles.size > 0);
  const seats = new Set(catalog.entries.map(key));
  const groups = new Map(catalog.entries.map(e => [e.stack + "/" + key(e), e]));
  assert.equal(groups.size, liveFiles.size);
  const allowance = new Set([...liveFiles, "index.json", ...[...seats].map(s => s + "-summary.json")]);
  if (writeTo) {
    await mkdir(join(writeTo, "data"), { recursive: true });
    for (const item of await readdir(writeTo))
      assert(item === "data" || assets.includes(item), "Use a dedicated export directory");
    for (const item of await readdir(join(writeTo, "data")))
      assert(allowance.has(item), "Stale data present. Export into a new directory.");
  }
  let count = 0, bytes = index.length, maxGain = 0, maxDelta = 0, maxPost = 0;
  for (const e of catalog.entries) {
    assert(namePattern.test(e.file));
    const buf = await readFile(join(data, e.file));
    assert.equal(createHash("sha256").update(buf).digest("hex"), e.digest, e.file);
    const tree = JSON.parse(buf);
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
    bytes += buf.length;
    if (writeTo) await writeFile(join(writeTo, "data", e.file), buf);
  }
  if (writeTo) {
    for (const seat of seats) {
      const name = seat + "-summary.json";
      assert(summaryPattern.test("data/" + name));
      await writeFile(join(writeTo, "data", name), await summary(catalog, seat));
    }
    for (const name of assets) await writeFile(join(writeTo, name), await readFile(join(ui, name)));
    await writeFile(join(writeTo, "data", "index.json"), index);
  }
  console.log({ depths: new Set(catalog.entries.map(e => e.stack)).size, files: liveFiles.size,
    decisions: count, bytes, maxGain, maxDelta, maxPost });
}

if (cmd === "serve") {
  const port = Number(arg ?? 7361);
  createServer(async (req, res) => {
    try {
      const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
      const path = assets.includes(file) ? join(ui, file) :
        file.startsWith("data/") && (file === "data/index.json" || namePattern.test(file.slice(5))) ? join(data, file.slice(5)) : null;
      const seat = summaryPattern.exec(file)?.[1];
      if ((!path && !seat) || !["GET", "HEAD"].includes(req.method)) throw new Error();
      const buf = seat ? await summary(JSON.parse(await readFile(join(data, "index.json"))), seat) : await readFile(path);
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
