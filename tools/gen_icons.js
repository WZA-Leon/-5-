'use strict';
/* ==========================================================================
   生成 PWA / Tauri 需要的应用图标（零依赖，纯 Node）。

   做法：
   - 从 assets/hero.png 的第 0 帧（320x460）裁出角色，按 alpha 求紧包围盒；
   - 用面积平均（alpha 加权）缩放，避免最近邻的锯齿；
   - 合成到主题渐变背景上，普通图标带圆角，maskable 版本满幅并留安全区。

   用法:
     node tools/gen_icons.js [输出目录]     # 默认 icons/
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const { ROOT, resolveInput, isInside } = require('./lib/paths');
const { decodePNG, encodePNG } = require('./lib/png');

const SHEET = path.join(ROOT, 'assets', 'hero.png');
const FRAME_W = 320;
const FRAME_H = 460;
const FRAME_INDEX = 0;

// 主题色与背景（与 index.html 的 theme-color / css 变量保持一致）
const TOP = [0x33, 0x35, 0x5c];
const BOTTOM = [0x14, 0x14, 0x22];
const GLOW = [0xf6, 0xc9, 0x8a];

/** 目标尺寸：[文件名, 像素, 是否 maskable] */
const TARGETS = [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true],
  ['apple-touch-icon.png', 180, false],
  ['favicon-32.png', 32, false],
];

/* ------------------------------------------------------------ 图像工具 --- */

/** 从整张精灵表里裁一帧，返回 {w,h,data} */
function cropFrame(sheet, index) {
  const cols = Math.max(1, Math.floor(sheet.width / FRAME_W));
  const cx = (index % cols) * FRAME_W;
  const cy = Math.floor(index / cols) * FRAME_H;
  const w = Math.min(FRAME_W, sheet.width - cx);
  const h = Math.min(FRAME_H, sheet.height - cy);
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((cy + y) * sheet.width + cx) * 4;
    // decodePNG 返回 Uint8Array，统一用 set(subarray) 复制（Buffer 同样支持）
    data.set(sheet.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { w, h, data };
}

/** alpha 紧包围盒；全透明时退回整帧 */
function alphaBBox(img) {
  let x0 = img.w;
  let y0 = img.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.data[(y * img.w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return { x: 0, y: 0, w: img.w, h: img.h };
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * 面积平均缩放（alpha 加权），把 src 的 srcRect 区域画到 dstW x dstH。
 * 返回直通 alpha 的 RGBA。
 */
function resample(src, rect, dstW, dstH) {
  const out = Buffer.alloc(dstW * dstH * 4);
  const sxStep = rect.w / dstW;
  const syStep = rect.h / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = rect.y + dy * syStep;
    const sy1 = rect.y + (dy + 1) * syStep;
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = rect.x + dx * sxStep;
      const sx1 = rect.x + (dx + 1) * sxStep;

      let sumA = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;

      for (let y = Math.floor(sy0); y < Math.ceil(sy1); y++) {
        if (y < 0 || y >= src.h) continue;
        // 该源行覆盖的高度比例
        const wy = Math.min(y + 1, sy1) - Math.max(y, sy0);
        if (wy <= 0) continue;
        for (let x = Math.floor(sx0); x < Math.ceil(sx1); x++) {
          if (x < 0 || x >= src.w) continue;
          const wx = Math.min(x + 1, sx1) - Math.max(x, sx0);
          if (wx <= 0) continue;
          const wgt = wx * wy;
          const o = (y * src.w + x) * 4;
          const a = src.data[o + 3] / 255;
          sumA += a * wgt;
          sumR += src.data[o] * a * wgt;
          sumG += src.data[o + 1] * a * wgt;
          sumB += src.data[o + 2] * a * wgt;
          count += wgt;
        }
      }

      const o = (dy * dstW + dx) * 4;
      if (count <= 0 || sumA <= 0) {
        out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        continue;
      }
      out[o] = Math.round(sumR / sumA);
      out[o + 1] = Math.round(sumG / sumA);
      out[o + 2] = Math.round(sumB / sumA);
      out[o + 3] = Math.round((sumA / count) * 255);
    }
  }
  return out;
}

/** 圆角矩形的覆盖度（0..1，带 1px 抗锯齿） */
function roundRectCoverage(x, y, size, radius) {
  const px = x + 0.5;
  const py = y + 0.5;
  const r = radius;
  // 到内缩矩形的最近角距离
  const cx = Math.min(Math.max(px, r), size - r);
  const cy = Math.min(Math.max(py, r), size - r);
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.sqrt(dx * dx + dy * dy) - r;
  return Math.min(1, Math.max(0, 0.5 - d));
}

/** 生成一张图标 */
function renderIcon(size, maskable, charRect, char) {
  const px = Buffer.alloc(size * size * 4);

  // 1) 背景：竖向渐变 + 中心暖色光晕
  for (let y = 0; y < size; y++) {
    const t = y / (size - 1 || 1);
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      let r = TOP[0] + (BOTTOM[0] - TOP[0]) * t;
      let g = TOP[1] + (BOTTOM[1] - TOP[1]) * t;
      let b = TOP[2] + (BOTTOM[2] - TOP[2]) * t;

      const nx = (x / size - 0.5) * 2;
      const ny = (y / size - 0.42) * 2;
      const glow = Math.max(0, 1 - Math.sqrt(nx * nx + ny * ny) / 1.15);
      const k = glow * glow * 0.35;
      r += (GLOW[0] - r) * k;
      g += (GLOW[1] - g) * k;
      b += (GLOW[2] - b) * k;

      px[o] = Math.round(r);
      px[o + 1] = Math.round(g);
      px[o + 2] = Math.round(b);
      px[o + 3] = 255;
    }
  }

  // 2) 角色：普通图标占 74%，maskable 收进 62% 安全区
  const fill = maskable ? 0.62 : 0.74;
  const boxH = size * fill;
  const boxW = boxH * (charRect.w / charRect.h);
  const dw = Math.max(1, Math.round(boxW));
  const dh = Math.max(1, Math.round(boxH));
  const sprite = resample(char, charRect, dw, dh);

  const ox = Math.round((size - dw) / 2);
  const oy = Math.round(size * (maskable ? 0.5 : 0.52) - dh / 2);
  for (let y = 0; y < dh; y++) {
    const ty = oy + y;
    if (ty < 0 || ty >= size) continue;
    for (let x = 0; x < dw; x++) {
      const tx = ox + x;
      if (tx < 0 || tx >= size) continue;
      const s = (y * dw + x) * 4;
      const a = sprite[s + 3] / 255;
      if (a <= 0) continue;
      const d = (ty * size + tx) * 4;
      px[d] = Math.round(sprite[s] * a + px[d] * (1 - a));
      px[d + 1] = Math.round(sprite[s + 1] * a + px[d + 1] * (1 - a));
      px[d + 2] = Math.round(sprite[s + 2] * a + px[d + 2] * (1 - a));
    }
  }

  // 3) 圆角遮罩（maskable 由系统裁剪，保持满幅）
  if (!maskable) {
    const radius = size * 0.22;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const cov = roundRectCoverage(x, y, size, radius);
        const o = (y * size + x) * 4;
        px[o + 3] = Math.round(px[o + 3] * cov);
      }
    }
  }

  return px;
}

/* ------------------------------------------------------------------ 主流程 --- */

function main() {
  const outDir = process.argv[2] ? resolveInput(process.argv[2]) : path.join(ROOT, 'icons');
  if (!isInside(ROOT, outDir)) {
    console.error('refusing to write outside the project:', outDir);
    process.exit(1);
  }
  if (!fs.existsSync(SHEET)) {
    console.error('missing sprite sheet:', path.relative(ROOT, SHEET));
    process.exit(1);
  }

  const sheet = decodePNG(fs.readFileSync(SHEET));
  const frame = cropFrame(sheet, FRAME_INDEX);
  const rect = alphaBBox(frame);
  if (rect.w < 4 || rect.h < 4) {
    console.error('frame', FRAME_INDEX, 'is empty; nothing to draw');
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [name, size, maskable] of TARGETS) {
    const px = renderIcon(size, maskable, rect, frame);
    const buf = encodePNG(size, size, px);
    const file = path.join(outDir, name);
    fs.writeFileSync(file, buf);
    written.push({ name, size, bytes: buf.length, maskable });
  }

  console.log(`icons -> ${path.relative(ROOT, outDir)}`);
  console.log(`  source frame ${FRAME_INDEX} bbox ${rect.w}x${rect.h} @ ${rect.x},${rect.y}`);
  for (const w of written) {
    console.log(`  ${w.name.padEnd(24)} ${String(w.size).padStart(4)}px  ${(w.bytes / 1024).toFixed(1)} KB${w.maskable ? '  (maskable)' : ''}`);
  }
}

if (require.main === module) main();

module.exports = { main, TARGETS, renderIcon, cropFrame, alphaBBox, resample };
