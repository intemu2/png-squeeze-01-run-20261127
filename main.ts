// png-squeeze-01 entry v1 (adaptive screen + zlib sweep).
// Strategy, all lossless and deterministic (fixed work, no clock, no randomness):
//  - Colour form per image, from the kit's scale.mjs: palette (type 3, count/luminance
//    order, transparent entries first) when <=256 colours; grey (0) / grey+alpha (4)
//    when every pixel is grey; RGB (2) / RGBA (6) otherwise; single transparent value
//    keyed by tRNS (type 0/2) instead of an alpha channel when possible.
//  - Filter per form: every fixed filter (0..4), min-sum, fewest-pairs and brute-force
//    (per-row zlib trial, kit's filtered()), screened at zlib level 6 / memLevel 8.
//    Keep the 3 best candidates by screened bytes.
//  - Final deflate sweep on those 3 candidates: level 9 at memLevel 5/6/8 and
//    strategy 0/1, plus level 6/memLevel 8 as a fallback — 6 combos each, keep
//    the smallest PNG total.
//    (memLevel 5/6 beats 8/9 on every practice instance at level 9 — e.g. i003:
//    105,261 at M6 vs 106,644 at M8; strategy 1 beats 0 on i006 by ~4.5 KB —
//    neither is uniformly best, hence the sweep.)
//  - Fallback: fixed-Paeth RGBA at level 9 if the screen ever throws, so every
//    instance is still answered in the stated format.
// PNG writing/reading: kit's png.mjs (make.fun's own, MIT) and scale.mjs (MIT);
// their headers are preserved in those files. This file is the entry's own code.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePng, ihdrOf, pngOf } from './png.mjs';
import { filtered, formsOf, pngOfForm, SCREEN } from './scale.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// PNG overhead outside IDAT+PLTE+tRNS: signature 8 + IHDR 25 + IDAT 12 + IEND 12.
const OVERHEAD = 57;
const chunkBytes = (f) => (f.plte === null ? 0 : 12 + f.plte.length) + (f.trns === null ? 0 : 12 + f.trns.length);

// The 3 best (form, filter choice, filtered data) by screened (level 6) bytes.
function screenTop3(rgba) {
  const top = [];
  for (const form of formsOf(rgba)) {
    const chunks = chunkBytes(form);
    for (const choice of form.filters) {
      const data = filtered(form.samples, W, H, form.bpp, choice);
      const bytes = deflateSync(data, SCREEN).length + chunks;
      const cand = { form, choice, data, bytes };
      let at = top.findIndex((c) => bytes < c.bytes);
      if (at === -1 && top.length < 3) at = top.length;
      if (at !== -1) top.splice(at, 0, cand);
      if (top.length > 3) top.length = 3;
    }
  }
  return top;
}

// zlib parameter combos: [level, strategy, memLevel]. Order is the tie-break.
// Measured on the practice set: memLevel 5/6 beat 8/9 on every instance at level 9
// (e.g. i003: 105,261 at M6 vs 106,644 at M8; i006 strategy 1: 177,553 at M6
// vs 178,606 at M8), and strategy 1 wins on i006 while 0 wins elsewhere.
const PARAMS = [
  [9, 0, 6],
  [9, 0, 5],
  [9, 1, 6],
  [9, 1, 5],
  [9, 0, 8],
  [6, 0, 8],
];

function bestPng(rgba) {
  const top = screenTop3(rgba);
  let best = null;
  for (const cand of top) {
    const chunks = chunkBytes(cand.form);
    for (const [level, strategy, memLevel] of PARAMS) {
      const zlib = deflateSync(cand.data, { level, strategy, memLevel });
      const total = zlib.length + chunks + OVERHEAD;
      if (best === null || total < best.total) best = { total, form: cand.form, zlib };
    }
  }
  return pngOfForm(W, H, best.form, best.zlib);
}

// Fixed-Paeth RGBA fallback (house baseline's pack, pngjs-derived, MIT).
function paethPredictor(l, a, u) {
  const p = l + a - u;
  const pl = Math.abs(p - l);
  const pa = Math.abs(p - a);
  const pu = Math.abs(p - u);
  if (pl <= pa && pl <= pu) return l;
  if (pa <= pu) return a;
  return u;
}
function packPaeth(rgba) {
  const bw = W * 4;
  const raw = new Uint8Array((bw + 1) * H);
  for (let y = 0; y < H; y++) {
    const rp = y * (bw + 1);
    const pp = y * bw;
    raw[rp] = 4;
    for (let x = 0; x < bw; x++) {
      const left = x >= 4 ? rgba[pp + x - 4] : 0;
      const up = y > 0 ? rgba[pp + x - bw] : 0;
      const ul = y > 0 && x >= 4 ? rgba[pp + x - bw - 4] : 0;
      raw[rp + 1 + x] = rgba[pp + x] - paethPredictor(left, up, ul);
    }
  }
  return pngOf([
    ['IHDR', ihdrOf(W, H, 6)],
    ['IDAT', new Uint8Array(deflateSync(raw, { level: 9, strategy: 0 }))],
    ['IEND', new Uint8Array(0)],
  ]);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  if (!image.ok) throw new Error(`${id}/image.png: ${image.why}`);
  let out;
  try {
    out = bestPng(image.rgba);
  } catch {
    out = packPaeth(image.rgba);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), out);
}
