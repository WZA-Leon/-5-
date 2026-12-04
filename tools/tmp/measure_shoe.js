'use strict';
// 量鞋的几何：HEAD vs 当前，浅灰鞋面像素的 bbox/面积/逐行宽度，判断是「压扁」还是「细节丢失」。
const path = require('path');
const { readImage } = require(path.join(__dirname, '..', 'lib'));

const CW = 320;
const CH = 460;
const orig = readImage(path.join(__dirname, 'orig_hero.png'));
const cur = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));

function isShoe(r, g, b, a) {
  if (a < 128) return false;
  const lum = (r + g + b) / 3;
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  return lum > 95 && sat < 45; // 浅灰/白鞋面（排除深色裤、红色条纹、肤色）
}

function shoeStats(img, col, row) {
  let n = 0;
  let x0 = 1e9;
  let y0 = 1e9;
  let x1 = -1;
  let y1 = -1;
  const rowWidth = new Map();
  for (let y = 360; y < 460; y++) {
    for (let x = 60; x < 260; x++) {
      const i = ((row * CH + y) * img.width + (col * CW + x)) * 4;
      if (isShoe(img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3])) {
        n += 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        rowWidth.set(y, (rowWidth.get(y) || 0) + 1);
      }
    }
  }
  const widths = [...rowWidth.entries()].sort((a, b) => a[0] - b[0]);
  return { n, bbox: [x0, y0, x1 - x0 + 1, y1 - y0 + 1], widths: widths.map(([y, w]) => `${y}:${w}`).join(' ') };
}

for (const col of [0, 4]) {
  const a = shoeStats(orig, col, 0);
  const b = shoeStats(cur, col, 0);
  console.log(`r0c${col} HEAD  鞋像素=${a.n} bbox=${a.bbox.join(',')}`);
  console.log(`r0c${col} 当前 鞋像素=${b.n} bbox=${b.bbox.join(',')}`);
  console.log(`        HEAD 逐行宽: ${a.widths}`);
  console.log(`        当前 逐行宽: ${b.widths}`);
  console.log('');
}