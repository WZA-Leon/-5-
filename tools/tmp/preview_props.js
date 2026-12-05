'use strict';
/* 临时预览：assets/props/atlas.png 按 json 矩形 2x 放大、分行排布。
   用法: node tools/tmp/preview_props.js [scale] */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const scale = Number(process.argv[2] || 2);
const atlas = readImage(path.join(ROOT, 'assets', 'props', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'props', 'atlas.json'), 'utf8'));
const items = Object.entries(meta.sprites).map(([name, r]) => ({ name, r }));

const MAX_W = 960;
const GAP = 10;
const rows = [];
let cur = { w: GAP, h: 0, items: [] };
for (const it of items) {
  const w = it.r[2] * scale;
  const h = it.r[3] * scale;
  if (cur.w + w + GAP > MAX_W) {
    rows.push(cur);
    cur = { w: GAP, h: 0, items: [] };
  }
  cur.items.push({ ...it, w, h, x: cur.w });
  cur.w += w + GAP;
  cur.h = Math.max(cur.h, h);
}
rows.push(cur);
const H = rows.reduce((s, r) => s + r.h + GAP, 0);
const out = new Image(MAX_W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < MAX_W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 36 : 50;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
let oy = GAP;
for (const row of rows) {
  for (const it of row.items) {
    const [rx, ry] = it.r;
    for (let y = 0; y < it.h; y++) {
      for (let x = 0; x < it.w; x++) {
        const s = ((ry + Math.floor(y / scale)) * atlas.width + rx + Math.floor(x / scale)) * 4;
        if (!atlas.data[s + 3]) continue;
        const d = ((oy + y) * MAX_W + it.x + x) * 4;
        out.data[d] = atlas.data[s];
        out.data[d + 1] = atlas.data[s + 1];
        out.data[d + 2] = atlas.data[s + 2];
        out.data[d + 3] = 255;
      }
    }
    // 边框提示
    for (let x = it.x - 2; x < it.x + it.w + 2; x++) {
      if (x >= 0 && x < MAX_W) {
        if (oy - 2 >= 0) out.set(x, oy - 2, [90, 96, 120, 255]);
        if (oy + it.h + 1 < H) out.set(x, oy + it.h + 1, [90, 96, 120, 255]);
      }
    }
  }
  oy += row.h + GAP;
}
const file = path.join(ROOT, 'tools', 'tmp', `props_preview_${scale}x.png`);
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${MAX_W}x${H}`);
console.log(items.map((it) => `${it.name}[${it.r.join(',')}]`).join('  '));
