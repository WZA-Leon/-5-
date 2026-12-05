'use strict';
/* ==========================================================================
   场景道具精灵图集验收（临时脚本，不进产品路径）
   用法: node tools/tmp/check_props.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { ROOT, readImage, writeImage, Image } = require('../lib');
const { PALETTE_HEX } = require('../gen_props');

const ATLAS = path.join(ROOT, 'assets', 'props', 'atlas.png');
const META = path.join(ROOT, 'assets', 'props', 'atlas.json');
const GEN = path.join(ROOT, 'tools', 'gen_props.js');
const PREVIEW = path.join(ROOT, 'tools', 'tmp', 'props_preview.png');

const REQUIRED = {
  door_closed: [48, 72],
  door_open: [48, 72],
  window_wide: [64, 48],
  corridor_end: [64, 48],
  stair_up: [48, 64],
  stair_down: [48, 64],
  hoop: [48, 80],
  bars: [48, 48],
  equip_door: [48, 72],
  planter: [24, 32],
  locker: [24, 40],
  clock_face: [24, 24],
  switch_plate_on: [16, 24],
  switch_plate_off: [16, 24],
  hydrant: [16, 24],
  sign_board: [64, 40],
  chalkboard: [96, 64],
  lamp: [32, 20],
};

const failures = [];
function fail(msg) {
  failures.push(msg);
  console.log('FAIL', msg);
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function runGen() {
  const r = spawnSync(process.execPath, [GEN], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gen_props.js exit ${r.status}\n${r.stderr || r.stdout}`);
  return { png: fs.readFileSync(ATLAS), json: fs.readFileSync(META) };
}

const run1 = runGen();
const run2 = runGen();
const det = sha(run1.png) === sha(run2.png) && sha(run1.json) === sha(run2.json) && run1.png.equals(run2.png);
if (!det) fail('生成器不确定（两次 sha 不同）');
console.log(`determinism png ${sha(run2.png)}`);
console.log(`            json ${sha(run2.json)}  两次一致=${det}`);

let meta;
try {
  meta = JSON.parse(run2.json.toString('utf8'));
} catch (err) {
  fail(`atlas.json 解析失败：${err.message}`);
}
if (!meta || !meta.sprites) {
  console.error('\n=== FAIL ===');
  process.exit(1);
}
const atlas = readImage(ATLAS);
const W = atlas.width;
const H = atlas.height;
console.log(`atlas ${W}x${H}px sprites=${Object.keys(meta.sprites).length}`);

/* 键 / 尺寸 / 越界 / 重叠 */
const rects = [];
for (const [name, [w, h]] of Object.entries(REQUIRED)) {
  const r = meta.sprites[name];
  if (!r) {
    fail(`缺少 sprite：${name}`);
    continue;
  }
  const [x, y, rw, rh] = r;
  if (rw !== w || rh !== h) fail(`${name} 尺寸 ${rw}x${rh}，契约要求 ${w}x${h}`);
  if ([x, y, rw, rh].some((v) => !Number.isInteger(v))) fail(`${name} rect 非整数：${r}`);
  if (x < 0 || y < 0 || x + rw > W || y + rh > H) fail(`${name} 越界：${r}`);
  rects.push({ name, x, y, w: rw, h: rh });
}
for (const name of Object.keys(meta.sprites)) {
  if (!(name in REQUIRED)) fail(`多余的 sprite 键（未在契约中）：${name}`);
}
for (let i = 0; i < rects.length; i++) {
  for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i];
    const b = rects[j];
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    if (ix > 0 && iy > 0) fail(`矩形重叠：${a.name} 与 ${b.name}`);
  }
}

/* 逐 sprite：透明背景 / 非空 / 关键区域 */
const tileOf = (r) => atlas.crop(r[0], r[1], r[2], r[3]);
for (const [name, [w, h]] of Object.entries(REQUIRED)) {
  const r = meta.sprites[name];
  if (!r) continue;
  const img = tileOf(r);
  let transparent = 0;
  let opaque = 0;
  for (let i = 3; i < img.data.length; i += 4) {
    if (img.data[i] === 0) transparent++;
    else opaque++;
  }
  if (!transparent) fail(`${name} 没有透明像素（应为透明背景精灵）`);
  if (!opaque) fail(`${name} 全透明（空精灵）`);
  if (name === 'window_wide') {
    // 4 块窗格必须透明
    let holes = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (img.data[(y * w + x) * 4 + 3] === 0) holes++;
      }
    }
    if (holes < 400) fail(`window_wide 透明窗格像素只有 ${holes}，疑似没留窗洞`);
  }
  if (name === 'sign_board') {
    // 中间纸面应为空白纯色（运行时叠字）
    const colors = new Set();
    for (let y = 14; y < 30; y++) {
      for (let x = 18; x < 46; x++) {
        const i = (y * w + x) * 4;
        colors.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]},${img.data[i + 3]}`);
      }
    }
    if (colors.size !== 1) fail(`sign_board 中间不是空白纯色（${colors.size} 色）`);
  }
}

/* 颜色 / alpha */
const declared = new Set(PALETTE_HEX);
const used = new Set();
let semi = 0;
let opaqueAll = 0;
for (let i = 0; i < atlas.data.length; i += 4) {
  const a = atlas.data[i + 3];
  if (a === 0) continue;
  if (a !== 255) {
    semi++;
    continue;
  }
  opaqueAll++;
  used.add(
    '#' +
      [atlas.data[i], atlas.data[i + 1], atlas.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')
  );
}
if (semi) fail(`存在半透明像素 ${semi} 个`);
const extra = [...used].filter((c) => !declared.has(c));
if (extra.length) fail(`使用调色板外颜色：${extra.join(', ')}`);
if (used.size > 48) fail(`实际使用 ${used.size} 色 > 48`);
console.log(`alpha opaque=${opaqueAll} semi=${semi}; palette 声明 ${PALETTE_HEX.length} 色 / 使用 ${used.size} 色`);

/* 预览图：2x 放大、分行、棋盘背景 */
function makePreview() {
  const scale = 2;
  const gap = 10;
  const maxW = 960;
  const items = Object.entries(meta.sprites).map(([name, r]) => ({ name, r }));
  const rows = [];
  let cur = { w: gap, h: 0, items: [] };
  for (const it of items) {
    const w = it.r[2] * scale;
    const h = it.r[3] * scale;
    if (cur.w + w + gap > maxW) {
      rows.push(cur);
      cur = { w: gap, h: 0, items: [] };
    }
    cur.items.push({ ...it, w, h, x: cur.w });
    cur.w += w + gap;
    cur.h = Math.max(cur.h, h);
  }
  rows.push(cur);
  const Hp = rows.reduce((s, r) => s + r.h + gap, 0);
  const out = new Image(maxW, Hp);
  for (let y = 0; y < Hp; y++) {
    for (let x = 0; x < maxW; x++) {
      const dark = ((x >> 3) + (y >> 3)) & 1 ? 34 : 48;
      out.set(x, y, [dark, dark, dark + 6, 255]);
    }
  }
  let oy = gap;
  for (const row of rows) {
    for (const it of row.items) {
      const [rx, ry] = it.r;
      for (let y = 0; y < it.h; y++) {
        for (let x = 0; x < it.w; x++) {
          const s = ((ry + Math.floor(y / scale)) * atlas.width + rx + Math.floor(x / scale)) * 4;
          if (!atlas.data[s + 3]) continue;
          const d = ((oy + y) * maxW + it.x + x) * 4;
          out.data[d] = atlas.data[s];
          out.data[d + 1] = atlas.data[s + 1];
          out.data[d + 2] = atlas.data[s + 2];
          out.data[d + 3] = 255;
        }
      }
    }
    oy += row.h + gap;
  }
  return out;
}
const preview = makePreview();
writeImage(PREVIEW, preview);
console.log(`preview ${path.relative(ROOT, PREVIEW)} ${preview.width}x${preview.height}`);

if (failures.length) {
  console.error(`\n=== FAIL：${failures.length} 项不合格 ===`);
  process.exit(1);
}
console.log(`\n=== PASS：sprite ${Object.keys(REQUIRED).length}/${Object.keys(REQUIRED).length}，尺寸/键/矩形/透明/配色/确定性 OK ===`);
process.exit(0);
