'use strict';
/* 临时预览：指定瓦片放大 16x 拼一排（检查细节）。
   用法: node tools/tmp/preview_some.js switch_on switch_off desk ... */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const names = process.argv.slice(2);
if (!names.length) names.push('switch_on', 'switch_off', 'desk', 'chair', 'door_closed', 'door_open');
const TILE = 16;
const S = 16;
const GAP = 4;
const atlas = readImage(path.join(ROOT, 'assets', 'tiles', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'tiles', 'atlas.json'), 'utf8'));
const W = names.length * (TILE * S + GAP) + GAP;
const H = TILE * S + GAP * 2;
const out = new Image(W, H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 3) + (y >> 3)) & 1 ? 40 : 56;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
let ox = GAP;
for (const name of names) {
  const pos = meta.tiles[name];
  if (!pos) {
    console.log('MISSING', name);
    ox += TILE * S + GAP;
    continue;
  }
  const tile = atlas.crop(pos[0] * TILE, pos[1] * TILE, TILE, TILE);
  for (let y = 0; y < TILE * S; y++) {
    for (let x = 0; x < TILE * S; x++) {
      const s = (Math.floor(y / S) * TILE + Math.floor(x / S)) * 4;
      if (!tile.data[s + 3]) continue;
      const d = ((GAP + y) * W + ox + x) * 4;
      out.data[d] = tile.data[s];
      out.data[d + 1] = tile.data[s + 1];
      out.data[d + 2] = tile.data[s + 2];
      out.data[d + 3] = 255;
    }
  }
  ox += TILE * S + GAP;
}
const file = path.join(ROOT, 'tools', 'tmp', 'some_tiles_16x.png');
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${W}x${H} :`, names.join(', '));
