'use strict';
// 静止帧整身对比：左=HEAD 原版 r0c0，右=当前 r0c0，6× 最近邻。
const path = require('path');
const lib = require(path.join(__dirname, '..', 'lib'));
const { readImage, writeImage, Image } = lib;

const CW = 320;
const CH = 460;
const ZOOM = 5;
const X0 = 80;
const X1 = 250;
const Y0 = 60;
const Y1 = 460;

const orig = readImage(path.join(__dirname, 'orig_hero.png'));
const cur = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));

function cropZoom(img, col, row) {
  const w = (X1 - X0) * ZOOM;
  const h = (Y1 - Y0) * ZOOM;
  const out = new Image(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = X0 + Math.floor(x / ZOOM);
      const sy = Y0 + Math.floor(y / ZOOM);
      const si = ((row * CH + sy) * img.width + (col * CW + sx)) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = img.data[si];
      out.data[di + 1] = img.data[si + 1];
      out.data[di + 2] = img.data[si + 2];
      out.data[di + 3] = img.data[si + 3];
    }
  }
  return out;
}

const a = cropZoom(orig, 0, 0);
const b = cropZoom(cur, 0, 0);
const gap = 10;
const out = new Image(a.width * 2 + gap, a.height);
out.data.fill(255);
const blit = (src, dx) => {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = (y * out.width + (x + dx)) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
};
blit(a, 0);
blit(b, a.width + gap);
writeImage(path.join(__dirname, 'cmp_idle_full.png'), out);
console.log(`左=HEAD 右=当前（r0c0 静止）${out.width}x${out.height}`);