'use strict';
/* 临时预览：指定 UI 元素放大 12x 并排，用于检查细节。
   用法: node tools/tmp/preview_ui_some.js panel button button_active ... */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const names = process.argv.slice(2);
const S = 12;
const GAP = 8;
const atlas = readImage(path.join(ROOT, 'assets', 'ui', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'ui', 'atlas.json'), 'utf8'));
const look = (name) => {
  if (meta.tiles[name]) return meta.tiles[name];
  if (meta.slices[name]) return meta.slices[name].rect;
  return null;
};
const items = names.map((n) => ({ name: n, r: look(n) })).filter((it) => it.r);
const W = GAP + items.reduce((s, it) => s + it.r[2] * S + GAP, 0);
const H = 40 * S + GAP * 2;
const out = new Image(W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 38 : 52;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
let ox = GAP;
for (const it of items) {
  const [rx, ry, rw, rh] = it.r;
  const oy = GAP + Math.floor((40 * S - rh * S) / 2);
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
const file = path.join(ROOT, 'tools', 'tmp', 'ui_some_12x.png');
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${W}x${H} :: ${items.map((i) => i.name).join(', ')}`);
