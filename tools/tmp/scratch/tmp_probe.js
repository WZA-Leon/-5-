'use strict';
// 只读探针：量 tmp_pix4.png 的真实像素块大小与调色板规模
const path = require('node:path');
const ROOT = __dirname;
const lib = require(path.join(ROOT, 'tools', 'lib'));
const img = lib.readImage(path.join(ROOT, 'tmp_pix4.png'));
const W = img.width, H = img.height, d = img.data;
const at = (x, y) => { const o = (y * W + x) * 4; return d[o] + ',' + d[o + 1] + ',' + d[o + 2] + ',' + d[o + 3]; };

for (const k of [2, 3, 4, 5]) {
  for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    let uni = 0, tot = 0;
    for (let y = oy; y + k - 1 < H; y += k) for (let x = ox; x + k - 1 < W; x += k) {
      const p = at(x, y); let ok = true;
      for (let j = 0; j < k && ok; j++) for (let i = 0; i < k && ok; i++) if (at(x + i, y + j) !== p) ok = false;
      if (ok) uni++; tot++;
    }
    console.log(`k=${k} off=(${ox},${oy}) uniform=${(100 * uni / tot).toFixed(1)}%`);
  }
}
const cols = new Map(); let semi = 0, opaque = 0;
for (let i = 0; i < d.length; i += 4) {
  const a = d[i + 3];
  if (a === 0) continue;
  if (a < 255) semi++; else opaque++;
  cols.set((d[i] << 16) | (d[i + 1] << 8) | d[i + 2], 1);
}
console.log('unique RGB:', cols.size, 'semi-alpha px:', semi, 'opaque:', opaque);