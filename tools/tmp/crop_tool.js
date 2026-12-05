'use strict';
// 裁剪并放大指定区域，用于核对吊灯/地板细节（只读）。
const path = require('path');
const lib = require(path.join(__dirname, '..', 'lib'));
const { readImage, writeImage, Image } = lib;

const src = process.argv[2];
const x0 = Number(process.argv[3]);
const y0 = Number(process.argv[4]);
const w = Number(process.argv[5]);
const h = Number(process.argv[6]);
const z = Number(process.argv[7] || 4);
const outName = process.argv[8] || 'crop.png';

const img = readImage(src);
const out = new Image(w * z, h * z);
for (let y = 0; y < h * z; y++) {
  for (let x = 0; x < w * z; x++) {
    const sx = Math.min(img.width - 1, x0 + Math.floor(x / z));
    const sy = Math.min(img.height - 1, y0 + Math.floor(y / z));
    const si = (sy * img.width + sx) * 4;
    const di = (y * out.width + x) * 4;
    out.data[di] = img.data[si];
    out.data[di + 1] = img.data[si + 1];
    out.data[di + 2] = img.data[si + 2];
    out.data[di + 3] = img.data[si + 3];
  }
}
writeImage(path.join(__dirname, outName), out);
console.log(`crop ${x0},${y0} ${w}x${h} x${z} -> ${out.width}x${out.height}`);