'use strict';
/* 临时预览：指定 props 精灵放大 5x 并排检查细节。
   用法: node tools/tmp/preview_props_some.js clock_face switch_plate_on ... */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const names = process.argv.slice(2);
const S = 5;
const GAP = 10;
const atlas = readImage(path.join(ROOT, 'assets', 'props', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'props', 'atlas.json'), 'utf8'));
const items = names.map((n) => ({ name: n, r: meta.sprites[n] })).filter((it) => it.r);
const maxH = Math.max(...items.map((it) => it.r[3])) * S;
const W = GAP + items.reduce((s, it) => s + it.r[2] * S + GAP, 0);
const H = maxH + GAP * 2;
const out = new Image(W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 36 : 50;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
let ox = GAP;
for (const it of items) {
  const [rx, ry, rw, rh] = it.r;
  const oy = GAP + Math.floor((maxH - rh * S) / 2);
  for (let y = 0; y < rh * S; y++) {
    for (let x = 0; x < rw * S; x++) {
      const s = ((ry + Math.floor(y / S)) * atlas.width + rx + Math.floor(x / S)) * 4;
      if (!atlas.data[s + 3]) continue;
      const d = ((oy + y) * W + ox + x) * 4;
      out.data[d] = atlas.data[s];
      out.data[d + 1] = atlas.data[s + 1];
      out.data[d + 2] = atlas.data[s + 2];
      out.data[d + 3] = 255;
    }
  }
  ox += rw * S + GAP;
}
const file = path.join(ROOT, 'tools', 'tmp', 'props_some_5x.png');
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${W}x${H} :: ${items.map((i) => i.name).join(', ')}`);
