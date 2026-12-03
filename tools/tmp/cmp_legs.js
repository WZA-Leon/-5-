'use strict';
// 生成「提交版 vs 当前版」同帧腿部并排放大图，用于判断两腿层级是否反了。
const path = require('path');
const { readImage, writeImage } = require(path.join(__dirname, '..', 'lib'));

const ROW = Number(process.argv[2] || 0);
const COL = Number(process.argv[3] || 4);
const ZOOM = Number(process.argv[4] || 3);
const Y0 = 230;
const Y1 = 460;

const orig = readImage(path.join(__dirname, 'orig_hero.png'));
const cur = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));

const cw = 320;
const crop = (img, col, row) => {
  const out = new (require(path.join(__dirname, '..', 'lib')).Image)(cw, Y1 - Y0);
  for (let y = Y0; y < Y1; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((row * 460 + y) * img.width + (col * cw + x)) * 4;
      const di = ((y - Y0) * cw + x) * 4;
      out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1];
      out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = img.data[si + 3];
    }
  }
  return out;
};

const zoom = (img, z) => {
  const out = new (require(path.join(__dirname, '..', 'lib')).Image)(img.width * z, img.height * z);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const si = (Math.floor(y / z) * img.width + Math.floor(x / z)) * 4;
      const di = (y * out.width + x) * 4;
      out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1];
      out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = img.data[si + 3];
    }
  }
  return out;
};

const a = zoom(crop(orig, COL, ROW), ZOOM);
const b = zoom(crop(cur, COL, ROW), ZOOM);
const gap = 12;
const out = new (require(path.join(__dirname, '..', 'lib')).Image)(a.width + b.width + gap, a.height);
out.data.fill(0);
for (let i = 0; i < out.data.length; i += 4) { out.data[i] = 40; out.data[i + 1] = 40; out.data[i + 2] = 40; out.data[i + 3] = 255; }
const blit = (src, dx) => {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = (y * out.width + (x + dx)) * 4;
      out.data[di] = src.data[si]; out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2]; out.data[di + 3] = src.data[si + 3];
    }
  }
};
blit(a, 0);
blit(b, a.width + gap);
writeImage(path.join(__dirname, `cmp_legs_r${ROW}c${COL}.png`), out);
console.log('left=HEAD original, right=current  ' + out.width + 'x' + out.height);