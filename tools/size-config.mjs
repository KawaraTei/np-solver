import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

// Compare independent chance samples while keeping the source opening locked.
export const alternateSeed = 2701;
// Hold CO's reply at twice the raise when comparing position or precision.
export const contrastBets = [7.5,11.5];

export async function sizingConfig(workers=3, fine=false) {
  assert(Number.isInteger(workers) && workers >= 1 && workers <= 16);
  const cfg = JSON.parse(await readFile(new URL("../config/nl50.json", import.meta.url)));
  assert.notEqual(cfg.chance.seed,alternateSeed);
  cfg.workers = workers;
  assert.equal(cfg.focus.stack,100);
  cfg.chance.flops = fine ? 16 : 8;
  cfg.accuracy.rounds = fine ? 8 : 7;
  cfg.accuracy.preflop = fine ? 1500 : 750;
  cfg.focus = {stack:100,turns:3,postflop:fine ? 300 : 180};
  if (fine) cfg.focus.publicFlops = 4;
  Object.assign(cfg.threeWay.accuracy, fine ?
    { rounds:8, warmup:320, preflop:1200, sampleSteps:180, batch:512, draws:1536 } :
    { rounds:7, warmup:240, preflop:950, sampleSteps:120, batch:384, draws:1024 });
  return cfg;
}
