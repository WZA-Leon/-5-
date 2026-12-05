'use strict';
/* ==========================================================================
   天空图验收（临时脚本，不进产品路径）
   用法: node tools/tmp/check_sky.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { ROOT, readImage, writeImage, Image } = require('../lib');
const { PALETTE_HEX } = require('../gen_sky');

const GEN = path.join(ROOT, 'tools', 'gen_sky.js');
const DIR = path.join(ROOT, 'assets', 'sky');
const NAMES = ['sky_0', 'sky_1', 'sky_2', 'sky_3', 'sky_4'];
const PREVIEW = path.join(ROOT, 'tools', 'tmp', 'sky_preview.png');
const W = 480;
const H = 160;

const failures = [];
function fail(msg) {
  failures.push(msg);
  console.log('FAIL', msg);
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function runGen() {
  const r = spawnSync(process.execPath, [GEN], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gen_sky.js exit ${r.status}\n${r.stderr || r.stdout}`);
  return NAMES.map((n) => fs.readFileSync(path.join(DIR, `${n}.png`)));
}

const run1 = runGen();
const run2 = runGen();
const hashes = run2.map(sha);
for (let i = 0; i < NAMES.length; i++) {
  if (sha(run1[i]) !== sha(run2[i]) || !run1[i].equals(run2[i])) fail(`${NAMES[i]} 两次生成 sha 不同`);
}
const uniq = new Set(hashes);
if (uniq.size !== NAMES.length) fail('5 个时段天空存在重复图（应各不相同）');
hashes.forEach((h, i) => console.log(`determinism ${NAMES[i]} sha256=${h}`));

/* 尺寸 / 不透明 / 颜色 */
const imgs = NAMES.map((n) => readImage(path.join(DIR, `${n}.png`)));
for (let i = 0; i < imgs.length; i++) {
  const img = imgs[i];
  if (img.width !== W || img.height !== H) fail(`${NAMES[i]} 尺寸 ${img.width}x${img.height}，期望 ${W}x${H}`);
  const colors = new Set();
  let nonOpaque = 0;
  for (let o = 0; o < img.data.length; o += 4) {
    if (img.data[o + 3] !== 255) nonOpaque++;
    colors.add(
      '#' +
        [img.data[o], img.data[o + 1], img.data[o + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')
    );
  }
  if (nonOpaque) fail(`${NAMES[i]} 有 ${nonOpaque} 个非不透明像素（应铺满不透明）`);
  if (colors.size > 48) fail(`${NAMES[i]} 色数 ${colors.size} > 48`);
  const extra = [...colors].filter((c) => !new Set(PALETTE_HEX).has(c));
  if (extra.length) fail(`${NAMES[i]} 使用调色板外颜色：${extra.join(', ')}`);
  console.log(`${NAMES[i]} ${img.width}x${img.height} colors=${colors.size} bytes=${run2[i].length}`);
}
if (PALETTE_HEX.length > 48) fail(`天空调色板声明 ${PALETTE_HEX.length} 色 > 48`);

/* 预览：5 张竖向拼接 2x */
const scale = 2;
const gap = 8;
const Wp = W * scale;
const Hp = imgs.reduce((s, im) => s + im.height * scale + gap, gap);
const out = new Image(Wp, Hp);
out.fill([24, 24, 32, 255]);
let oy = gap;
for (const im of imgs) {
  const big = im.resize(im.width * scale, im.height * scale, 'nearest');
  out.copyInto(big, 0, oy);
  for (let x = 0; x < Wp; x += 8) out.set(x, oy + big.height + 3, [90, 96, 120, 255]);
  oy += big.height + gap;
}
writeImage(PREVIEW, out);
console.log(`preview ${path.relative(ROOT, PREVIEW)} ${previewSize(out)}`);
function previewSize(img) {
  return `${img.width}x${img.height}`;
}

if (failures.length) {
  console.error(`\n=== FAIL：${failures.length} 项不合格 ===`);
  process.exit(1);
}
console.log('\n=== PASS：5 段天空 480×160、不透明、≤48 色、确定性 OK ===');
process.exit(0);
