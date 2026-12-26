import { readFile, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createHash } from "node:crypto";
import { solveRiver } from "../viewer/river-solver.js";
import { transfer } from "../viewer/river-source.js";
import { groupKey } from "../viewer/strategy.js";
import { parseBoard } from "../viewer/river-cards.js";

async function fromLibrary([folder, depth, id, move, board, destination]) {
  if (!destination) throw Error('node tools/river.mjs --from library 100 BTN-BB Call "Ks 9h 5s 2d 8c" settings.json');
  parseBoard(board);
  const dataDir = join(folder, "data");
  const data = JSON.parse(await readFile(join(dataDir, "index.json")));
  const cache = new Map();
  const library = { data, async get(stack, key) {
    const entry = data.entries.find(e => e.stack === stack && groupKey(e) === key);
    if (!entry || basename(entry.file) !== entry.file) throw Error("局面が見つかりません " + key);
    if (cache.has(key)) return cache.get(key);
    const buf = await readFile(join(dataDir, entry.file));
    if (createHash("sha256").update(buf).digest("hex") !== entry.digest) throw Error("計算ファイルが一致しません");
    const tree = { ...JSON.parse(buf), key, caller: entry.caller, solveOpen: entry.solveOpen, field: entry.field };
    cache.set(key, tree);
    return tree;
  } };
  const settings = await transfer(library, Number(depth), id, move);
  settings.board = board;
  await writeFile(destination, JSON.stringify(settings, null, 2) + "\n", { flag: "wx" });
  console.log(settings.source.line.join(" / "), settings.source.seats, settings.pot, settings.stack);
}

const [input, output] = process.argv.slice(2);
if (input === "--from") {
  try { await fromLibrary(process.argv.slice(3)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (!input) {
  console.error("node tools/river.mjs <settings.json> [result.json]");
  console.error('node tools/river.mjs --from <library> <stack> <decision> <move> "<board>" <settings.json>');
  process.exitCode = 2;
} else {
  try {
    const settings = JSON.parse((await readFile(input, "utf8")).replace(/^\uFEFF/, ""));
    const start = performance.now();
    const solution = solveRiver(settings);
    const elapsed = (performance.now() - start) / 1000;
    const { status, nodes, hands } = solution;
    console.log(JSON.stringify({
      iterations: status.iteration, gapBb: status.gap, gapPercent: status.percent,
      ev: status.ev, decisions: nodes.length, hands: hands.length,
      opening: nodes[0].actions.map(a => [a.move, a.to, a.frequency]),
      seconds: +elapsed.toFixed(3), peakMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1)
    }, null, 2));
    if (output) await writeFile(output, JSON.stringify(solution), { flag: "wx" });
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
