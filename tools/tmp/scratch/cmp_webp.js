'use strict';
// Lead 临时用：比较 assets/hero.png 与 ffmpeg 解码后的 webp 是否逐像素一致。
const path = require('path');
const lib = require(path.join(__dirname, '..', 'lib'));
const { readImage } = lib;

const a = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));
const b = readImage(path.join(__dirname, 'webp_check.png'));

let maxDelta = 0;
let diffPixels = 0;
let semiA = 0;
const colors = new Set();
const dataA = a.data;
const dataB = b.data;
const n = Math.min(dataA.length, dataB.length);
for (let i = 0; i < n; i += 4) {
  const dr = Math.abs(dataA[i] - dataB[i]);
  const dg = Math.abs(dataA[i + 1] - dataB[i + 1]);
  const db = Math.abs(dataA[i + 2] - dataB[i + 2]);
  const da = Math.abs(dataA[i + 3] - dataB[i + 3]);
  const d = Math.max(dr, dg, db, da);
  if (d > 0) { diffPixels += 1; if (d > maxDelta) maxDelta = d; }
  if (dataA[i + 3] > 0 && dataA[i + 3] < 255) semiA += 1;
  if (dataB[i + 3] > 0 && dataB[i + 3] < 255) semiA += 1;
  colors.add(dataB[i] << 16 | dataB[i + 1] << 8 | dataB[i + 2]);
}
console.log('size A=' + a.width + 'x' + a.height + ' B=' + b.width + 'x' + b.height);
console.log('diffPixels=' + diffPixels + ' maxChannelDelta=' + maxDelta + ' pngSemiOrWebpSemi=' + semiA);
console.log('webpDistinctColors=' + colors.size);