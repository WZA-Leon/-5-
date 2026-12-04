'use strict';
// 最终验收：webp(无损) 解码后与 png 逐像素比对 + 色数/半透明统计。
const path = require('path');
const { readImage } = require(path.join(__dirname, '..', 'lib'));

const a = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));
const b = readImage(path.join(__dirname, 'webp_final.png'));

let diff = 0;
let maxD = 0;
let semi = 0;
const colors = new Set();
for (let i = 0; i < a.data.length; i += 4) {
  const d = Math.max(
    Math.abs(a.data[i] - b.data[i]),
    Math.abs(a.data[i + 1] - b.data[i + 1]),
    Math.abs(a.data[i + 2] - b.data[i + 2]),
    Math.abs(a.data[i + 3] - b.data[i + 3]),
  );
  if (d > 0) { diff += 1; if (d > maxD) maxD = d; }
  if (a.data[i + 3] > 0 && a.data[i + 3] < 255) semi += 1;
  if (a.data[i + 3] > 0) colors.add((a.data[i] << 16) | (a.data[i + 1] << 8) | a.data[i + 2]);
}
console.log(`size=${a.width}x${a.height}/${b.width}x${b.height} diffPixels=${diff} maxChannelDelta=${maxD}`);
console.log(`visibleColors=${colors.size} semiPixels=${semi}`);