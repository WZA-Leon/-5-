'use strict';
// 客观定位「红条纹」所在腿（条纹属于 leg_r），用于判断两腿是否被水平翻转。
const path = require('path');
const { readImage } = require(path.join(__dirname, '..', 'lib'));

const orig = readImage(path.join(__dirname, 'orig_hero.png'));
const cur = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));

function stripeCentroid(img, col, row) {
  let sx = 0;
  let n = 0;
  let minX = 1e9;
  let maxX = -1e9;
  for (let y = 0; y < 460; y++) {
    for (let x = 0; x < 320; x++) {
      const i = ((row * 460 + y) * img.width + (col * 320 + x)) * 4;
      const r = img.data[i];
      const g = img.data[i + 1];
      const b = img.data[i + 2];
      const a = img.data[i + 3];
      if (a > 128 && r > 110 && g < 90 && b < 90 && r - Math.max(g, b) > 40) {
        sx += x; n += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return { n, cx: n ? sx / n : null, minX, maxX };
}

for (const col of [0, 4, 8, 12]) {
  const a = stripeCentroid(orig, col, 0);
  const b = stripeCentroid(cur, col, 0);
  console.log(`r0c${col}  原版 红像素=${a.n} cx=${a.cx ? a.cx.toFixed(1) : '-'} x∈[${a.minX},${a.maxX}]` +
    `   当前 红像素=${b.n} cx=${b.cx ? b.cx.toFixed(1) : '-'} x∈[${b.minX},${b.maxX}]` +
    `   ${a.cx && b.cx ? (b.cx < a.cx ? '→ 当前偏左(疑似水平翻转)' : '→ 当前偏右') : ''}`);
}