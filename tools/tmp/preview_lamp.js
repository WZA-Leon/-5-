'use strict';
/* 临时预览：lamp 精灵 8x 放大（棋盘背景）。 */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const S = 8;
const atlas = readImage(path.join(ROOT, 'assets', 'props', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'props', 'atlas.json'), 'utf8'));
const r = meta.sprites.lamp;
if (!r) throw new Error('atlas.json 里没有 lamp');
const [rx, ry, rw, rh] = r;
const W = rw * S + 16;
const H = rh * S + 16;
const out = new Image(W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 34 : 50;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
for (let y = 0; y < rh * S; y++) {
  for (let x = 0; x < rw * S; x++) {
    const s = ((ry + Math.floor(y / S)) * atlas.width + rx + Math.floor(x / S)) * 4;
    if (!atlas.data[s + 3]) continue;
    const d = ((8 + y) * W + 8 + x) * 4;
    out.data[d] = atlas.data[s];
    out.data[d + 1] = atlas.data[s + 1];
    out.data[d + 2] = atlas.data[s + 2];
    out.data[d + 3] = 255;
  }
}
const file = path.join(ROOT, 'tools', 'tmp', 'lamp_preview_8x.png');
writeImage(file, out);
console.log(`lamp rect=[${r.join(', ')}]  wrote ${path.relative(ROOT, file)} ${W}x${H}`);
