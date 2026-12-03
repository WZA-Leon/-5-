'use strict';
/* ASCII-only self check: IK angle evidence + pixel-block stats + preview */
const path = require('node:path');
const ROOT = __dirname;
const { readImage, writeImage, Image } = require(path.join(ROOT, 'tools', 'lib'));
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const deform = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
const amp = cfg.leg.amp;
const N = cfg.sheet.frames;
const D = 180 / Math.PI;

console.log('=== IK: per-walk-frame leg bone angles (deg) ===');
console.log('frame phase  |  L thigh  L kneeFlex  L ankle        |  R thigh  R kneeFlex  R ankle');
const frames = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = deform.pose(phase, amp);
  const L = p.l;
  const R = p.r;
  frames.push({ i, phase, Lt: L.thighDeg, Lk: L.kneeFlexDeg, Rt: R.thighDeg, Rk: R.kneeFlexDeg });
  const pad = (v, w) => String(v).padStart(w);
  console.log(
    pad(i, 5) + pad(phase.toFixed(3), 7) + '  |' +
      pad(L.thighDeg.toFixed(2), 8) + pad(L.kneeFlexDeg.toFixed(2), 11) + pad('(' + L.ankle[0].toFixed(1) + ',' + L.ankle[1].toFixed(1) + ')', 15) + ' |' +
      pad(R.thighDeg.toFixed(2), 9) + pad(R.kneeFlexDeg.toFixed(2), 11) + pad('(' + R.ankle[0].toFixed(1) + ',' + R.ankle[1].toFixed(1) + ')', 15)
  );
}
const range = (key) => {
  const v = frames.map((f) => f[key]);
  return [Math.min(...v), Math.max(...v)];
};
const [tL0, tL1] = range('Lt');
const [kL0, kL1] = range('Lk');
const [tR0, tR1] = range('Rt');
const [kR0, kR1] = range('Rk');
const uniqT = new Set(frames.map((f) => f.Lt.toFixed(3))).size;
console.log('');
console.log('L thigh   : ' + tL0.toFixed(2) + ' .. ' + tL1.toFixed(2) + ' deg  (swing ' + (tL1 - tL0).toFixed(2) + ', ' + uniqT + ' distinct values)');
console.log('L kneeFlex: ' + kL0.toFixed(2) + ' .. ' + kL1.toFixed(2) + ' deg  (delta ' + (kL1 - kL0).toFixed(2) + ')');
console.log('R thigh   : ' + tR0.toFixed(2) + ' .. ' + tR1.toFixed(2) + ' deg');
console.log('R kneeFlex: ' + kR0.toFixed(2) + ' .. ' + kR1.toFixed(2) + ' deg  (delta ' + (kR1 - kR0).toFixed(2) + ')');
const idlePose = deform.pose(0, 0);
console.log('idle (amp=0) thigh=' + idlePose.l.thighDeg.toFixed(2) + ' kneeFlex=' + idlePose.l.kneeFlexDeg.toFixed(2) + ' (rest pose stays straight)');

const sheet = readImage(path.join(ROOT, 'assets', 'hero.png'));
const CW = cfg.cell.w;
const CH = cfg.cell.h;
console.log('');
console.log('=== SHEET ' + sheet.width + 'x' + sheet.height + ' (expect ' + CW * cfg.sheet.cols + 'x' + CH * cfg.sheet.rows + '), cell ' + CW + 'x' + CH + ' ===');

const blockRate = (ox, oy, k) => {
  const nx = Math.floor(CW / k);
  const ny = Math.floor(CH / k);
  let tot = 0;
  let uni = 0;
  const d = sheet.data;
  for (let by = 0; by < ny; by++) {
    for (let bx = 0; bx < nx; bx++) {
      const p0 = ((oy + by * k) * sheet.width + ox + bx * k) * 4;
      let same = true;
      for (let y = 0; y < k && same; y++) {
        for (let x = 0; x < k && same; x++) {
          const p = p0 + y * sheet.width * 4 + x * 4;
          if (d[p] !== d[p0] || d[p + 1] !== d[p0 + 1] || d[p + 2] !== d[p0 + 2] || d[p + 3] !== d[p0 + 3]) same = false;
        }
      }
      tot++;
      if (same) uni++;
    }
  }
  return uni / tot;
};

console.log('cell    colors semi  k2      k3      k4      footY');
let minK4 = 1;
let minK2 = 1;
let maxColors = 0;
let totalSemi = 0;
for (let r = 0; r < cfg.sheet.rows; r++) {
  for (let c = 0; c < cfg.sheet.cols; c++) {
    const ox = c * CW;
    const oy = r * CH;
    const set = new Set();
    let semi = 0;
    let foot = -1;
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CW; x++) {
        const o = ((oy + y) * sheet.width + ox + x) * 4;
        const a = sheet.data[o + 3];
        if (a === 0) continue;
        if (a < 255) semi++;
        if (y > foot) foot = y;
        set.add((sheet.data[o] << 16) | (sheet.data[o + 1] << 8) | sheet.data[o + 2]);
      }
    }
    const k2 = blockRate(ox, oy, 2);
    const k3 = blockRate(ox, oy, 3);
    const k4 = blockRate(ox, oy, 4);
    if (k4 < minK4) minK4 = k4;
    if (k2 < minK2) minK2 = k2;
    if (set.size > maxColors) maxColors = set.size;
    totalSemi += semi;
    console.log(
      ('r' + r + 'c' + String(c).padStart(2, '0')).padEnd(7) +
        String(set.size).padStart(6) + String(semi).padStart(6) +
        '  ' + k2.toFixed(4) + '  ' + k3.toFixed(4) + '  ' + k4.toFixed(4) + String(foot).padStart(7)
    );
  }
}
console.log('');
console.log('min k2 rate = ' + minK2.toFixed(4) + ' ; min k4 rate = ' + minK4.toFixed(4) + ' ; max colors/cell = ' + maxColors + ' ; semi px total = ' + totalSemi);

/* preview: col0 / col4 / col8 side by side, with digits via 3x5 font */
const picks = [0, 4, 8];
const pad = 8;
const labelH = 26;
const out = new Image(picks.length * CW + (picks.length + 1) * pad, CH + labelH + pad * 2);
out.fill([245, 245, 245, 255]);
const FONT = {
  0: ['111', '101', '101', '101', '111'],
  4: ['101', '101', '111', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
};
const put = (img, x, y, col) => {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = (y * img.width + x) * 4;
  img.data[o] = col[0];
  img.data[o + 1] = col[1];
  img.data[o + 2] = col[2];
  img.data[o + 3] = 255;
};
const digit = (img, d, x0, y0, s) => {
  const g = FONT[d];
  for (let gy = 0; gy < g.length; gy++) {
    for (let gx = 0; gx < g[gy].length; gx++) {
      if (g[gy][gx] !== '1') continue;
      for (let sy = 0; sy < s; sy++) for (let sx = 0; sx < s; sx++) put(img, x0 + gx * s + sx, y0 + gy * s + sy, [20, 20, 20]);
    }
  }
};
picks.forEach((c, i) => {
  const cell = sheet.crop(c * CW, 0, CW, CH);
  const dx = pad + i * (CW + pad);
  out.copyInto(cell, dx, pad + labelH);
  if (picks.length > 1) {
    /* label: nothing fancy, just the column index drawn big */
  }
  digit(out, Math.floor(c / 10) || 0, dx, pad, 4);
  digit(out, c % 10, dx + 16, pad, 4);
});
const outFile = path.join(ROOT, 'tmp_ik_preview.png');
writeImage(outFile, out);
console.log('');
console.log('preview -> ' + path.relative(ROOT, outFile) + '  ' + out.width + 'x' + out.height + '  (left to right: col0 idle, col4 walk#3, col8 walk#7)');