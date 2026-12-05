'use strict';
/* ==========================================================================
   生成 5 段时间天空（480×160，硬边像素、≤48 色、确定性）

   产物：
     assets/sky/sky_0.png  上午
     assets/sky/sky_1.png  午后
     assets/sky/sky_2.png  黄昏
     assets/sky/sky_3.png  日落
     assets/sky/sky_4.png  夜

   每张不透明（铺满 480×160），含太阳/月亮、云、夜晚星星；无 Math.random/Date。
   用法:
     node tools/gen_sky.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { Image } = require('./lib/image');
const { writeImage } = require('./lib/io');
const { ROOT } = require('./lib/paths');

const W = 480;
const H = 160;
const OUT_DIR = path.join(ROOT, 'assets', 'sky');

/* --------------------------------------------------------------- 调色板 --- */
const PALETTE = [
  ['sky_hi', '#dceefb'],
  ['sky', '#a8cdec'],
  ['sky_m', '#7fb0d8'],
  ['sky_d', '#5b8cbe'],
  ['sky_dd', '#3f6b9c'],
  ['peach_l', '#fff0d0'],
  ['peach', '#ffd9a0'],
  ['orange_l', '#ffc07a'],
  ['orange', '#ff9d5c'],
  ['orange_d', '#e0743f'],
  ['red', '#e8474a'],
  ['red_d', '#b32b30'],
  ['magenta', '#b05a7a'],
  ['purple', '#6e5a8e'],
  ['purple_d', '#4a3f6b'],
  ['sun_l', '#ffe6a3'],
  ['sun', '#ffd166'],
  ['sun_d', '#e8a93c'],
  ['cloud_hi', '#ffffff'],
  ['cloud', '#e8f2fa'],
  ['cloud_sh', '#b9cfe4'],
  ['cloud_dusk', '#f6c9a0'],
  ['cloud_dusk_sh', '#c98a6a'],
  ['cloud_night_hi', '#7d87ad'],
  ['cloud_night', '#5b6488'],
  ['night_l', '#2a3560'],
  ['night', '#1a2244'],
  ['night_d', '#101630'],
  ['star', '#fff6c8'],
  ['star_dim', '#cfd8ea'],
  ['moon_hi', '#fffbe8'],
  ['moon', '#f4ecc8'],
  ['moon_sh', '#c9bfa0'],
];

const C = Object.create(null);
PALETTE.forEach(([name], i) => {
  C[name] = i;
});
const PALETTE_HEX = PALETTE.map(([, hex]) => hex.toLowerCase());
const PALETTE_RGB = PALETTE_HEX.map((hex) => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]);
if (PALETTE.length > 48) throw new Error('天空调色板 > 48 色');

/* ------------------------------------------------------------- 绘制 --- */
function put(img, x, y, name) {
  x |= 0;
  y |= 0;
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const rgb = PALETTE_RGB[C[name]];
  if (!rgb) throw new Error(`未知天空颜色 ${name}`);
  const o = (y * img.width + x) * 4;
  img.data[o] = rgb[0];
  img.data[o + 1] = rgb[1];
  img.data[o + 2] = rgb[2];
  img.data[o + 3] = 255;
}

/** 固定哈希（星星等确定性排布，替代 Math.random） */
function hash(x, y, salt) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(salt | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 水平色带 + 边界 1 行棋盘抖动过渡（硬边，不插值） */
function paintBands(img, stops) {
  for (let y = 0; y < H; y++) {
    let ci = 0;
    for (let i = 0; i < stops.length; i++) if (y >= stops[i][0]) ci = i;
    const name = stops[ci][1];
    const next = stops[ci + 1] ? stops[ci + 1][1] : null;
    const boundary = stops[ci + 1] ? stops[ci + 1][0] : H;
    for (let x = 0; x < W; x++) {
      let use = name;
      if (next && y === boundary - 1 && ((x + y) & 1) === 0) use = next;
      put(img, x, y, use);
    }
  }
}

/** 云：多个圆盘并集 + 平底（硬边像素，无抗锯齿） */
function puffyCloud(img, cx, cy, w, h, hi, body, shade) {
  const left = Math.round(cx - w / 2);
  const right = Math.round(cx + w / 2);
  const top = Math.round(cy - h);
  const bumps = [
    [-w * 0.3, -h * 0.34, h * 0.42],
    [-w * 0.04, -h * 0.6, h * 0.52],
    [w * 0.26, -h * 0.36, h * 0.46],
    [w * 0.08, -h * 0.22, h * 0.38],
  ];
  for (let y = top; y <= cy; y++) {
    for (let x = left; x <= right; x++) {
      let inside = false;
      for (const [ox, oy, r] of bumps) {
        const dx = x - (cx + ox);
        const dy = y - (cy + oy);
        if (dx * dx + dy * dy <= r * r) {
          inside = true;
          break;
        }
      }
      if (!inside) continue;
      const name = y < cy - h * 0.56 ? hi : y > cy - h * 0.22 ? shade : body;
      put(img, x, y, name);
    }
  }
}

/** 1px 线（用于太阳光芒）；粗度用半径近似 */
function drawLine(img, x0, y0, x1, y1, name, r = 1) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const len2 = vx * vx + vy * vy || 1;
  const rr = r * r;
  for (let y = Math.min(y0, y1) - 2; y <= Math.max(y0, y1) + 2; y++) {
    for (let x = Math.min(x0, x1) - 2; x <= Math.max(x0, x1) + 2; x++) {
      let t = ((x - x0) * vx + (y - y0) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const dx = x - (x0 + t * vx);
      const dy = y - (y0 + t * vy);
      if (dx * dx + dy * dy <= rr + 0.4) put(img, x, y, name);
    }
  }
}

/** 太阳：像素圆盘 + 8 向连续光芒 */
function drawSun(img, cx, cy, r, core, hi, rim, ray, rayLen = 14) {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      let name = core;
      if (d2 > (r - 2) * (r - 2)) name = rim;
      else if (dx < -r * 0.25 && dy < -r * 0.25) name = hi;
      put(img, x, y, name);
    }
  }
  if (rayLen <= 0) return;
  const dirs = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  for (const [dx, dy] of dirs) {
    drawLine(
      img,
      cx + dx * (r + 4),
      cy + dy * (r + 4),
      cx + dx * (r + 4 + rayLen),
      cy + dy * (r + 4 + rayLen),
      ray,
      1.2
    );
  }
}

/** 月亮：圆盘 + 少量环形山 + 高光 */
function drawMoon(img, cx, cy, r) {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      let name = 'moon';
      if (d2 > (r - 2) * (r - 2)) name = 'moon_sh';
      else if (dx < -r * 0.35 && dy < -r * 0.35) name = 'moon_hi';
      put(img, x, y, name);
    }
  }
  for (const [ox, oy, rr] of [
    [-4, -5, 2],
    [5, 1, 3],
    [-6, 5, 2],
  ]) {
    for (let y = -rr; y <= rr; y++) {
      for (let x = -rr; x <= rr; x++) {
        if (x * x + y * y > rr * rr) continue;
        put(img, cx + ox + x, cy + oy + y, 'moon_sh');
      }
    }
  }
}

/** 夜晚星星（确定性，避开月亮附近） */
function drawStars(img, count, avoidX, avoidY, avoidR) {
  for (let i = 0; i < count; i++) {
    const x = hash(i, 7, 101) % W;
    const y = hash(i, 13, 102) % 118;
    if ((x - avoidX) ** 2 + (y - avoidY) ** 2 < avoidR * avoidR) continue;
    const bright = hash(i, 17, 103) % 100;
    if (bright < 78) put(img, x, y, 'star_dim');
    else {
      put(img, x, y, 'star');
      if (bright > 92) {
        put(img, x - 1, y, 'star_dim');
        put(img, x + 1, y, 'star_dim');
        put(img, x, y - 1, 'star_dim');
        put(img, x, y + 1, 'star_dim');
      }
    }
  }
}

/* --------------------------------------------------------- 5 个时段 --- */
/** 上午 */
function buildMorning() {
  const img = new Image(W, H);
  paintBands(img, [
    [0, 'sky_m'],
    [26, 'sky'],
    [70, 'sky'],
    [108, 'sky_hi'],
    [134, 'peach_l'],
    [150, 'peach'],
  ]);
  drawSun(img, 356, 40, 17, 'sun', 'sun_l', 'sun_d', 'sun_l');
  puffyCloud(img, 120, 108, 120, 34, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 300, 78, 90, 26, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 430, 112, 70, 20, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 230, 128, 110, 28, 'cloud_hi', 'cloud', 'cloud_sh');
  return img;
}

/** 午后 */
function buildAfternoon() {
  const img = new Image(W, H);
  paintBands(img, [
    [0, 'sky_d'],
    [34, 'sky_m'],
    [82, 'sky'],
    [118, 'sky_hi'],
    [140, 'peach_l'],
  ]);
  drawSun(img, 300, 28, 20, 'sun', 'sun_l', 'sun_d', 'sun');
  puffyCloud(img, 120, 118, 130, 36, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 360, 76, 90, 26, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 210, 58, 60, 18, 'cloud_hi', 'cloud', 'cloud_sh');
  puffyCloud(img, 280, 132, 120, 30, 'cloud_hi', 'cloud', 'cloud_sh');
  return img;
}

/** 黄昏 */
function buildDusk() {
  const img = new Image(W, H);
  paintBands(img, [
    [0, 'purple'],
    [28, 'magenta'],
    [56, 'red_d'],
    [82, 'orange_d'],
    [108, 'orange'],
    [132, 'peach'],
    [148, 'peach_l'],
  ]);
  drawSun(img, 120, 106, 18, 'sun', 'sun_l', 'sun_d', 'orange_l');
  puffyCloud(img, 320, 62, 100, 30, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  puffyCloud(img, 180, 92, 70, 22, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  puffyCloud(img, 390, 128, 120, 32, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  puffyCloud(img, 70, 58, 60, 18, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  return img;
}

/** 日落 */
function buildSunset() {
  const img = new Image(W, H);
  paintBands(img, [
    [0, 'purple_d'],
    [24, 'purple'],
    [50, 'magenta'],
    [76, 'red_d'],
    [98, 'orange_d'],
    [120, 'orange'],
    [138, 'peach'],
    [150, 'peach_l'],
  ]);
  // 半落的太阳（底部被画面裁掉；不画光芒，避免割裂）
  drawSun(img, 240, 148, 22, 'sun', 'sun_l', 'sun_d', 'orange', 0);
  puffyCloud(img, 110, 72, 90, 28, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  puffyCloud(img, 370, 98, 80, 24, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  puffyCloud(img, 290, 132, 130, 34, 'peach_l', 'cloud_dusk', 'cloud_dusk_sh');
  return img;
}

/** 夜 */
function buildNight() {
  const img = new Image(W, H);
  paintBands(img, [
    [0, 'night_d'],
    [32, 'night'],
    [84, 'night'],
    [118, 'night_l'],
    [142, 'night_l'],
  ]);
  drawStars(img, 90, 112, 40, 22);
  drawMoon(img, 112, 40, 16);
  puffyCloud(img, 340, 88, 110, 30, 'cloud_night_hi', 'cloud_night', 'night');
  puffyCloud(img, 220, 108, 80, 22, 'cloud_night_hi', 'cloud_night', 'night');
  puffyCloud(img, 400, 132, 120, 34, 'cloud_night_hi', 'cloud_night', 'night');
  return img;
}

const SKY_BUILDERS = [buildMorning, buildAfternoon, buildDusk, buildSunset, buildNight];
const SKY_NAMES = ['sky_0', 'sky_1', 'sky_2', 'sky_3', 'sky_4'];

/* ------------------------------------------------------------ 主流程 --- */
function buildAll() {
  const images = SKY_BUILDERS.map((fn) => fn());
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (img.width !== W || img.height !== H) throw new Error(`sky_${i} 尺寸错误`);
    const colors = new Set();
    for (let o = 0; o < img.data.length; o += 4) {
      const a = img.data[o + 3];
      if (a !== 255) throw new Error(`sky_${i} 存在非不透明像素 alpha=${a}`);
      colors.add((img.data[o] << 16) | (img.data[o + 1] << 8) | img.data[o + 2]);
    }
    if (colors.size > 48) throw new Error(`sky_${i} 色数 ${colors.size} > 48`);
  }
  return images;
}

function main() {
  const images = buildAll();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  images.forEach((img, i) => {
    const file = path.join(OUT_DIR, `${SKY_NAMES[i]}.png`);
    writeImage(file, img, { level: 6 });
    const buf = fs.readFileSync(file);
    const colors = new Set();
    for (let o = 0; o < img.data.length; o += 4) {
      colors.add((img.data[o] << 16) | (img.data[o + 1] << 8) | img.data[o + 2]);
    }
    console.log(
      `${path.relative(ROOT, file)}  ${img.width}x${img.height}  ${buf.length} bytes  colors=${colors.size}  sha256=${crypto
        .createHash('sha256')
        .update(buf)
        .digest('hex')}`
    );
  });
  console.log(`palette ${PALETTE.length}/48 色`);
}

if (require.main === module) main();

module.exports = { main, buildAll, SKY_NAMES, PALETTE_HEX };
