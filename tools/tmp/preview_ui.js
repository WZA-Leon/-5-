'use strict';
/* 临时预览：把 assets/ui/atlas.png 按 json 矩形放大，方便目视检查图标与组件。
   用法: node tools/tmp/preview_ui.js [scale] */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const scale = Number(process.argv[2] || 8);
const atlas = readImage(path.join(ROOT, 'assets', 'ui', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'ui', 'atlas.json'), 'utf8'));
const items = [];
for (const [name, r] of Object.entries(meta.tiles)) items.push({ name, r, kind: 'tile' });
for (const [name, o] of Object.entries(meta.slices)) items.push({ name, r: o.rect, kind: 'slice' });

const gap = 6;
const cols = 8;
const cellW = 48 * scale;
const cellH = 32 * scale;
const rows = Math.ceil(items.length / cols);
const W = cols * (cellW + gap) + gap;
const H = rows * (cellH + gap) + gap;
const out = new Image(W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 38 : 52;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
items.forEach((it, idx) => {
  const [rx, ry, rw, rh] = it.r;
  const c = idx % cols;
  const r = Math.floor(idx / cols);
  const ox = gap + c * (cellW + gap) + Math.floor((cellW - rw * scale) / 2);
  const oy = gap + r * (cellH + gap) + Math.floor((cellH - rh * scale) / 2);
  for (let y = 0; y < rh * scale; y++) {
    for (let x = 0; x < rw * scale; x++) {
      const sx = rx + Math.floor(x / scale);
      const sy = ry + Math.floor(y / scale);
      const s = (sy * atlas.width + sx) * 4;
      if (!atlas.data[s + 3]) continue;
      const d = ((oy + y) * W + ox + x) * 4;
      out.data[d] = atlas.data[s];
      out.data[d + 1] = atlas.data[s + 1];
      out.data[d + 2] = atlas.data[s + 2];
      out.data[d + 3] = 255;
    }
  }
  // 边框提示
  const bx = ox - 2;
  const by = oy - 2;
  for (let x = bx; x < bx + rw * scale + 4; x++) {
    out.set(x, by, [90, 96, 120, 255]);
    out.set(x, by + rh * scale + 3, [90, 96, 120, 255]);
  }
  for (let y = by; y < by + rh * scale + 4; y++) {
    out.set(bx, y, [90, 96, 120, 255]);
    out.set(bx + rw * scale + 3, y, [90, 96, 120, 255]);
  }
});
const file = path.join(ROOT, 'tools', 'tmp', `ui_preview_${scale}x.png`);
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${W}x${H}`);
console.log(items.map((it, i) => `${i}:${it.name}`).join('  '));
