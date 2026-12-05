'use strict';
/* 临时预览：把 assets/tiles/atlas.png 放大并对齐到 16px 网格，方便目视检查。
   用法: node tools/tmp/preview_tiles.js [scale] [outfile] */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const scale = Number(process.argv[2] || 8);
const outFile = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(ROOT, 'tools', 'tmp', `tiles_preview_${scale}x.png`);

const atlas = readImage(path.join(ROOT, 'assets', 'tiles', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'tiles', 'atlas.json'), 'utf8'));
const { tileSize, cols, rows, tiles } = meta;

const gap = 2;
const cw = tileSize * scale;
const W = cols * (cw + gap) + gap;
const H = rows * (cw + gap) + gap;
const out = new Image(W, H);

// 棋盘格底 + 中灰格缝，透明处可辨认
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dark = ((x >> 2) + (y >> 2)) & 1 ? 32 : 48;
    out.set(x, y, [dark, dark, dark + 6, 255]);
  }
}
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    const ox = gap + c * (cw + gap);
    const oy = gap + r * (cw + gap);
    for (let y = 0; y < cw; y++) {
      for (let x = 0; x < cw; x++) {
        const sx = c * tileSize + Math.floor(x / scale);
        const sy = r * tileSize + Math.floor(y / scale);
        const s = (sy * atlas.width + sx) * 4;
        const o = ((oy + y) * W + ox + x) * 4;
        const a = atlas.data[s + 3];
        if (a === 0) continue;
        out.data[o] = atlas.data[s];
        out.data[o + 1] = atlas.data[s + 1];
        out.data[o + 2] = atlas.data[s + 2];
        out.data[o + 3] = 255;
      }
    }
  }
}
fs.mkdirSync(path.dirname(outFile), { recursive: true });
writeImage(outFile, out);
console.log(`preview ${path.relative(ROOT, outFile)} ${W}x${H}`);
for (let r = 0; r < rows; r++) {
  const row = Object.entries(tiles)
    .filter(([, v]) => v[1] === r)
    .sort((a, b) => a[1][0] - b[1][0])
    .map(([k, v]) => `${v[0]}:${k}`);
  console.log(`row ${r}: ${row.join('  ')}`);
}
