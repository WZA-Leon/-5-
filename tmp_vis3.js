'use strict';
/* 目视自证：16 帧缩略条 + 脚部 8x 对比（HEAD vs 新） */
const path = require('node:path');
const ROOT = __dirname;
const { readImage, writeImage, Image } = require(path.join(ROOT, 'tools', 'lib'));

const CW = 320, CH = 460;
const cur = readImage(path.join(ROOT, 'assets', 'hero.png'));
const head = readImage(path.join(ROOT, 'tools', 'tmp', 'orig_hero.png'));

const cropCell = (img, row, col, x0, y0, x1, y1) => {
  const w = x1 - x0, h = y1 - y0;
  const out = new Image(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const si = ((row * CH + y0 + y) * img.width + (col * CW + x0 + x)) * 4;
    const di = (y * w + x) * 4;
    out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1];
    out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = img.data[si + 3];
  }
  return out;
};

/* 1) 16 帧缩略条：row0 全 17 格（人物区） */
const T0 = 60, T1 = 456, X0 = 70, X1 = 260;
const cellW = X1 - X0, cellH = T1 - T0;
const strip = new Image(cellW * 17, cellH);
strip.fill([246, 246, 248, 255]);
for (let c = 0; c < 17; c++) strip.copyInto(cropCell(cur, 0, c, X0, T0, X1, T1), c * cellW, 0);
writeImage(path.join(ROOT, 'tools', 'tmp', 'hj_strip17.png'), strip);
console.log('wrote tools/tmp/hj_strip17.png', strip.width + 'x' + strip.height);

/* 2) 脚部 8x：r0c0 / r0c4 / r0c8 / r0c12 / r1c4，每格 HEAD | NEW */
const Z = 8, FX0 = 90, FX1 = 250, FY0 = 380, FY1 = 460;
const panels = [];
for (const [r, c] of [[0, 0], [0, 4], [0, 8], [0, 12], [1, 4]]) {
  panels.push({ tag: `r${r}c${c}`, head: cropCell(head, r, c, FX0, FY0, FX1, FY1), cur: cropCell(cur, r, c, FX0, FY0, FX1, FY1) });
}
const pw = (FX1 - FX0) * Z, ph = (FY1 - FY0) * Z;
const gap = 10;
const out = new Image(pw * 2 * panels.length + gap * (panels.length + 1), ph + gap * 2);
out.fill([240, 240, 244, 255]);
panels.forEach((p, i) => {
  const x = gap + i * (pw * 2 + gap);
  out.copyInto(p.head.resize(pw, ph, 'nearest'), x, gap);
  out.copyInto(p.cur.resize(pw, ph, 'nearest'), x + pw, gap);
});
writeImage(path.join(ROOT, 'tools', 'tmp', 'hj_feet_8x.png'), out);
console.log('wrote tools/tmp/hj_feet_8x.png', out.width + 'x' + out.height, '(每组 左=HEAD 右=NEW；组序 r0c0,r0c4,r0c8,r0c12,r1c4)');
