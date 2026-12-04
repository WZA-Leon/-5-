'use strict';
// 2x2 对比：脚踝/鞋部区域（上排静止 r0c0，下排走路 r0c4；左=HEAD 右=当前），8× 放大。
const path = require('path');
const lib = require(path.join(__dirname, '..', 'lib'));
const { readImage, writeImage, Image } = lib;

const CW = 320;
const CH = 460;
const ZOOM = 8;
const X0 = 90;
const X1 = 250;
const Y0 = 380;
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
  cropZoom(orig, 0, 0),
  cropZoom(cur, 0, 0),
  cropZoom(orig, 4, 0),
  cropZoom(cur, 4, 0),
];
const gap = 8;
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
writeImage(path.join(__dirname, 'cmp_shoes.png'), out);
console.log(`上=静止 下=走路 左=HEAD 右=当前  ${out.width}x${out.height}`);