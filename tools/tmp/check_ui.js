'use strict';
/* ==========================================================================
   像素 UI 组件图集验收（临时脚本，不进产品路径）
   用法: node tools/tmp/check_ui.js

   检查项：
   1) 连跑两次 node tools/gen_ui.js，atlas.png / atlas.json 字节级一致
   2) atlas.json 结构：tiles[name]=[x,y,w,h]；slices[name]={rect,border}
   3) 必需键全覆盖；rect 在界内、整数、互不重叠
   4) 9-slice：border 各分量 ≤ 对应边/2；t+b < h、l+r < w；中心区纯色可拉伸
   5) 固定 tiles：16×16 或 32×32、非空
   6) 硬 alpha、整表 ≤48 色且颜色都来自固定调色板
   7) 生成 9-slice 拉伸预览 tools/tmp/ui_slice_preview.png（panel/button 各 3 种尺寸）
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { ROOT, readImage, writeImage, Image } = require('../lib');
const { PALETTE_HEX, SLICE_DIR } = require('../gen_ui');

const ATLAS = path.join(ROOT, 'assets', 'ui', 'atlas.png');
const META = path.join(ROOT, 'assets', 'ui', 'atlas.json');
const GEN = path.join(ROOT, 'tools', 'gen_ui.js');
const PREVIEW = path.join(ROOT, 'tools', 'tmp', 'ui_slice_preview.png');

const REQUIRED_SLICES = [
  'panel',
  'panel_dark',
  'panel_inset',
  'button',
  'button_hover',
  'button_active',
  'button_primary',
  'button_primary_active',
  'button_danger',
  'keycap',
  'toast',
  'bar_track',
  'bar_fill',
  'scrollbar_track',
  'scrollbar_thumb',
];
const REQUIRED_TILES = [
  'icon_play',
  'icon_sound_on',
  'icon_sound_off',
  'icon_fullscreen',
  'icon_menu',
  'icon_star_on',
  'icon_star_off',
  'icon_lock',
  'icon_clock',
  'icon_arrow_left',
  'icon_arrow_right',
  'icon_arrow_up',
  'icon_arrow_down',
  'icon_check',
  'icon_close',
  'switch_on',
  'switch_off',
  'seg_on',
  'seg_off',
  'logo_mark',
  'icon_install',
  'icon_pad_left',
  'icon_pad_right',
  'icon_action_key',
  'icon_pause',
];

const failures = [];
function fail(msg) {
  failures.push(msg);
  console.log('FAIL', msg);
}
function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/* -------------------------------------------------- 1) 确定性 --- */
function readSlices() {
  const out = {};
  if (!fs.existsSync(SLICE_DIR)) return out;
  for (const entry of fs.readdirSync(SLICE_DIR).sort()) {
    if (!entry.endsWith('.png')) continue;
    out[entry.slice(0, -4)] = fs.readFileSync(path.join(SLICE_DIR, entry));
  }
  return out;
}
function runGen() {
  const r = spawnSync(process.execPath, [GEN], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gen_ui.js exit ${r.status}\n${r.stderr || r.stdout}`);
  return { png: fs.readFileSync(ATLAS), json: fs.readFileSync(META), slices: readSlices() };
}
const run1 = runGen();
const run2 = runGen();
const shaPng = sha(run2.png);
const shaJson = sha(run2.json);
const sliceKeys1 = Object.keys(run1.slices);
const sliceKeys2 = Object.keys(run2.slices);
const sameSliceSet = sliceKeys1.length === sliceKeys2.length && sliceKeys1.every((k, i) => k === sliceKeys2[i]);
const sameSliceBytes = sameSliceSet && sliceKeys2.every((k) => run1.slices[k].equals(run2.slices[k]));
const deterministic =
  sha(run1.png) === sha(run2.png) &&
  sha(run1.json) === sha(run2.json) &&
  run1.png.equals(run2.png) &&
  sameSliceBytes;
if (!deterministic) fail('生成器不确定（atlas 或 slices PNG 两次 sha 不同）');
console.log(`determinism png ${shaPng}`);
console.log(`            json ${shaJson}`);
console.log(`            slices ${sliceKeys2.length} 张 文件集合一致=${sameSliceSet} 字节一致=${sameSliceBytes}`);
console.log(`            两次一致=${deterministic}`);

/* -------------------------------------------------- 2) json 结构 --- */
let meta;
try {
  meta = JSON.parse(run2.json.toString('utf8'));
} catch (err) {
  fail(`atlas.json 解析失败：${err.message}`);
}
if (!meta) {
  console.log('\n=== FAIL ===');
  process.exit(1);
}
if (!meta.tiles || typeof meta.tiles !== 'object') fail('缺少 tiles 对象');
if (!meta.slices || typeof meta.slices !== 'object') fail('缺少 slices 对象');
const atlas = readImage(ATLAS);
const W = atlas.width;
const H = atlas.height;
console.log(`atlas ${W}x${H}px`);

/* ------------------------------- 2b) 独立 slice PNG（file 协议用） --- */
const sliceFiles = run2.slices;
const sliceNames = Object.keys(meta.slices).sort();
const fileNames = Object.keys(sliceFiles).sort();
if (sliceNames.length !== fileNames.length) {
  fail(`slices 目录 PNG 数量 ${fileNames.length} != atlas.json slices ${sliceNames.length}`);
}
let sliceTotalBytes = 0;
for (const name of sliceNames) {
  const o = meta.slices[name];
  const buf = sliceFiles[name];
  if (!buf) {
    fail(`缺少独立 slice PNG：assets/ui/slices/${name}.png`);
    continue;
  }
  sliceTotalBytes += buf.length;
  let img;
  try {
    img = Image.fromPNG(buf);
  } catch (err) {
    fail(`slice PNG 无法解码 ${name}.png：${err.message}`);
    continue;
  }
  const [x, y, w, h] = o.rect;
  if (img.width !== w || img.height !== h) {
    fail(`${name}.png 尺寸 ${img.width}x${img.height}，rect 是 ${w}x${h}`);
  }
  const crop = atlas.crop(x, y, w, h);
  let diff = 0;
  let semi = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] !== 0 && img.data[i + 3] !== 255) semi++;
    if (
      img.data[i] !== crop.data[i] ||
      img.data[i + 1] !== crop.data[i + 1] ||
      img.data[i + 2] !== crop.data[i + 2] ||
      img.data[i + 3] !== crop.data[i + 3]
    ) {
      diff++;
    }
  }
  if (semi) fail(`${name}.png 有 ${semi} 个半透明像素`);
  if (diff) fail(`${name}.png 与 atlas 对应 rect 不一致（${diff} px 不同）`);
}
for (const name of fileNames) {
  if (!meta.slices[name]) fail(`slices 目录存在多余 PNG：${name}.png（atlas.json 里没有该 slice）`);
}
console.log(`slices 独立 PNG ${fileNames.length} 张，共 ${sliceTotalBytes} bytes（与 atlas rect 逐像素一致）`);

/* -------------------------------------------------- 3) 键/矩形 --- */
for (const name of REQUIRED_SLICES) if (!meta.slices[name]) fail(`缺少 slice：${name}`);
for (const name of REQUIRED_TILES) if (!meta.tiles[name]) fail(`缺少 tile：${name}`);

const rects = [];
function checkRect(owner, r, kind) {
  if (!Array.isArray(r) || r.length !== 4 || r.some((v) => !Number.isInteger(v))) {
    fail(`${owner} rect 非法：${JSON.stringify(r)}`);
    return;
  }
  const [x, y, w, h] = r;
  if (w <= 0 || h <= 0) fail(`${owner} 尺寸非正：${w}x${h}`);
  if (x < 0 || y < 0 || x + w > W || y + h > H) fail(`${owner} 越界：${r}（atlas ${W}x${H}）`);
  rects.push({ owner, x, y, w, h, kind });
}
for (const [name, r] of Object.entries(meta.tiles)) checkRect(`tile:${name}`, r, 'tile');
for (const [name, o] of Object.entries(meta.slices)) {
  if (!o || !Array.isArray(o.border) || o.border.length !== 4) {
    fail(`slice:${name} border 非法`);
    continue;
  }
  checkRect(`slice:${name}`, o.rect, 'slice');
}

// 非重叠
for (let i = 0; i < rects.length; i++) {
  for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i];
    const b = rects[j];
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    if (ix > 0 && iy > 0) fail(`矩形重叠：${a.owner} 与 ${b.owner}`);
  }
}

/* -------------------------------------------------- 4) 9-slice 约束 + 中心纯色 --- */
const tileOf = (r) => atlas.crop(r[0], r[1], r[2], r[3]);
for (const [name, o] of Object.entries(meta.slices)) {
  const r = o.rect;
  const [bt, br, bb, bl] = o.border;
  if ([bt, br, bb, bl].some((v) => !Number.isInteger(v) || v < 0)) {
    fail(`${name} border 非非负整数：${o.border}`);
    continue;
  }
  if (bt * 2 > r[3] || bb * 2 > r[3] || bl * 2 > r[2] || br * 2 > r[2]) {
    fail(`${name} border 超过对应边长/2`);
  }
  if (bt + bb > r[3] || bl + br > r[2]) fail(`${name} border 吃掉了内容区`);
  // 中心区必须纯色 + 不透明（否则拉伸会糊/变形）；宽度为 0 的窄切片（如 scrollbar_thumb）跳过
  const cw = r[2] - bl - br;
  const ch = r[3] - bt - bb;
  const img = tileOf(r);
  const colors = new Set();
  let semi = 0;
  for (let y = bt; y < r[3] - bb; y++) {
    for (let x = bl; x < r[2] - br; x++) {
      const i = (y * r[2] + x) * 4;
      const a = img.data[i + 3];
      if (a !== 255) semi++;
      colors.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`);
    }
  }
  if (semi) fail(`${name} 中心区有 ${semi} 个非不透明像素`);
  if (cw > 0 && ch > 0 && colors.size !== 1) {
    fail(`${name} 中心区不是纯色（${colors.size} 色），9-slice 拉伸会脏`);
  }
  console.log(
    `  slice ${name.padEnd(22)} rect=[${r.join(', ')}] border=[${o.border.join(', ')}] center=${
      cw > 0 && ch > 0 ? [...colors][0] : '(无中心区)'
    }`
  );
}

/* -------------------------------------------------- 5) 固定 tiles --- */
for (const [name, r] of Object.entries(meta.tiles)) {
  const w = r[2];
  const h = r[3];
  if (w !== h || (w !== 16 && w !== 32)) fail(`tile:${name} 尺寸必须是 16×16 或 32×32，实际 ${w}x${h}`);
  const img = tileOf(r);
  let opaque = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) opaque++;
  if (!opaque) fail(`tile:${name} 全透明（空图标）`);
}

/* -------------------------------------------------- 6) 颜色 / alpha --- */
const declared = new Set(PALETTE_HEX);
const used = new Set();
let semi = 0;
let opaque = 0;
for (let i = 0; i < atlas.data.length; i += 4) {
  const a = atlas.data[i + 3];
  if (a === 0) continue;
  if (a !== 255) {
    semi++;
    continue;
  }
  opaque++;
  const hex = '#' + [atlas.data[i], atlas.data[i + 1], atlas.data[i + 2]]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  used.add(hex);
}
if (semi) fail(`存在半透明像素 ${semi} 个`);
const extra = [...used].filter((c) => !declared.has(c));
if (extra.length) fail(`使用调色板外颜色：${extra.join(', ')}`);
if (used.size > 48) fail(`实际使用 ${used.size} 色 > 48`);
console.log(`alpha opaque=${opaque} semi=${semi}; palette 声明 ${PALETTE_HEX.length} 色 / 使用 ${used.size} 色`);

/* -------------------------------------------------- 7) 9-slice 拉伸预览 --- */
/** 最近邻 9-slice 拉伸：四角 1:1，四边与中心按 border 映射（像素级，不插值） */
function stretchNine(img, rect, border, dw, dh) {
  const [rx, ry, rw, rh] = rect;
  const [bt, br, bb, bl] = border;
  const out = new Image(dw, dh);
  const cw = rw - bl - br;
  const ch = rh - bt - bb;
  const mapX = (x) => {
    if (x < bl) return rx + x;
    if (x >= dw - br) return rx + rw - (dw - x);
    return rx + bl + Math.min(cw - 1, Math.floor(((x - bl) * cw) / (dw - bl - br)));
  };
  const mapY = (y) => {
    if (y < bt) return ry + y;
    if (y >= dh - bb) return ry + rh - (dh - y);
    return ry + bt + Math.min(ch - 1, Math.floor(((y - bt) * ch) / (dh - bt - bb)));
  };
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const s = (mapY(y) * img.width + mapX(x)) * 4;
      out.set(x, y, [img.data[s], img.data[s + 1], img.data[s + 2], img.data[s + 3]]);
    }
  }
  return out;
}

function makeSlicePreview() {
  const bgW = 600;
  const bgH = 316;
  const canvas = new Image(bgW, bgH);
  for (let y = 0; y < bgH; y++) {
    for (let x = 0; x < bgW; x++) {
      const dark = ((x >> 3) + (y >> 3)) & 1 ? 34 : 46;
      canvas.set(x, y, [dark, dark, dark + 5, 255]);
    }
  }
  const draw = (name, dw, dh, dx, dy) => {
    const o = meta.slices[name];
    if (!o) return;
    const img = stretchNine(atlas, o.rect, o.border, dw, dh);
    canvas.copyInto(img, dx, dy);
    // 目标框提示（灰色 1px，画在目标外侧，不覆盖像素）
    for (let x = dx - 1; x <= dx + dw; x++) {
      if (x >= 0 && x < bgW) {
        if (dy - 1 >= 0) canvas.set(x, dy - 1, [88, 94, 120, 255]);
        if (dy + dh < bgH) canvas.set(x, dy + dh, [88, 94, 120, 255]);
      }
    }
    for (let y = dy - 1; y <= dy + dh; y++) {
      if (y >= 0 && y < bgH) {
        if (dx - 1 >= 0) canvas.set(dx - 1, y, [88, 94, 120, 255]);
        if (dx + dw < bgW) canvas.set(dx + dw, y, [88, 94, 120, 255]);
      }
    }
  };
  // 面板：3 种尺寸
  draw('panel', 72, 56, 10, 10);
  draw('panel', 160, 80, 92, 10);
  draw('panel', 240, 100, 262, 10);
  // 按钮：3 种尺寸
  draw('button', 100, 28, 10, 126);
  draw('button', 170, 34, 120, 126);
  draw('button', 260, 40, 300, 126);
  // 其他状态
  draw('panel_dark', 120, 60, 10, 178);
  draw('button_primary', 120, 34, 140, 178);
  draw('button_active', 120, 34, 270, 178);
  draw('button_danger', 120, 34, 400, 178);
  draw('keycap', 44, 44, 534, 172);
  // 进度条
  draw('bar_track', 280, 24, 10, 252);
  draw('bar_fill', 220, 24, 302, 252);
  draw('toast', 150, 40, 10, 276);
  draw('button_primary_active', 120, 34, 180, 279);
  return canvas;
}

const preview = makeSlicePreview();
writeImage(PREVIEW, preview.resize(preview.width * 2, preview.height * 2, 'nearest'));
console.log(`preview ${path.relative(ROOT, PREVIEW)} ${preview.width * 2}x${preview.height * 2}`);

/* -------------------------------------------------- 汇总 --- */
if (failures.length) {
  console.error(`\n=== FAIL：${failures.length} 项不合格 ===`);
  process.exit(1);
}
console.log(
  `\n=== PASS：slice ${REQUIRED_SLICES.length}/${REQUIRED_SLICES.length}、tile ${REQUIRED_TILES.length}/${REQUIRED_TILES.length}、确定性 OK、≤48 色、硬 alpha、9-slice 中心纯色 ===`
);
process.exit(0);
