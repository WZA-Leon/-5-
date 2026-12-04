'use strict';
// 生成 2x2 对比：上排静止帧、下排走路帧；左=HEAD 原版、右=当前版；腿部区域放大。
const path = require('path');
const lib = require(path.join(__dirname, '..', 'lib'));
const { readImage, writeImage, Image } = lib;

const CW = 320;
const CH = 460;
const ZOOM = 4;
const X0 = 60;
const X1 = 260;
const Y0 = 235;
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

const panels = [
  cropZoom(orig, 0, 0), // TL: HEAD 静止
  cropZoom(cur, 0, 0),  // TR: 当前 静止
  cropZoom(orig, 4, 0), // BL: HEAD 走路
  cropZoom(cur, 4, 0),  // BR: 当前 走路
];
const gap = 10;
const pw = panels[0].width;
const ph = panels[0].height;
const out = new Image(pw * 2 + gap, ph * 2 + gap);
out.data.fill(255);
const blit = (src, dx, dy) => {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = ((y + dy) * out.width + (x + dx)) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
};
blit(panels[0], 0, 0);
blit(panels[1], pw + gap, 0);
blit(panels[2], 0, ph + gap);
blit(panels[3], pw + gap, ph + gap);
writeImage(path.join(__dirname, 'cmp_idle_walk.png'), out);
console.log(`上排=静止(r0c0) 下排=走路(r0c4) 左=HEAD 右=当前  ${out.width}x${out.height}`);