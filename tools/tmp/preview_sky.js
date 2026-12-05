'use strict';
/* 临时预览：5 张天空竖向拼接 2x（上午→夜）。 */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const names = ['sky_0', 'sky_1', 'sky_2', 'sky_3', 'sky_4'];
const scale = 2;
const gap = 8;
const imgs = names.map((n) => readImage(path.join(ROOT, 'assets', 'sky', `${n}.png`)));
const W = 480 * scale;
const H = imgs.reduce((s, im) => s + im.height * scale + gap, gap);
const out = new Image(W, H);
out.fill([24, 24, 32, 255]);
let oy = gap;
for (const im of imgs) {
  const big = im.resize(im.width * scale, im.height * scale, 'nearest');
  out.copyInto(big, 0, oy);
  // 分割线
  for (let x = 0; x < W; x += 8) {
    out.set(x, oy + big.height + 3, [90, 96, 120, 255]);
  }
  oy += big.height + gap;
}
const file = path.join(ROOT, 'tools', 'tmp', 'sky_preview.png');
writeImage(file, out);
console.log(`wrote ${path.relative(ROOT, file)} ${W}x${H}`);
