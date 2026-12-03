'use strict';
/* 自检：腿�?IK 角度证据 + 像素块一致�?+ 每帧色数 + 预览�?*/
const path = require('node:path');
const ROOT = __dirname;
const { readImage, writeImage, Image } = require(path.join(ROOT, 'tools', 'lib'));
const { loadConfig, createRig, composeCell } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const deform = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
const amp = cfg.leg.amp;
const N = cfg.sheet.frames;
const D = 180 / Math.PI;

// ---- 1) IK 角度证据 ----
console.log('=== 1) 腿部 IK 角度（度；thigh=大腿绝对角，shin=小腿相对角，bend=膝弯角）===');
console.log('frame  phase   leg_L(thigh/shin/bend)   leg_R(thigh/shin/bend)   ankleL(x,y)      ankleR(x,y)');
const rows = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = deform.pose(phase, amp);
  const L = p.l;
  const R = p.r;
  const bendL = Math.abs(L.kneeFlexDeg);
  const bendR = Math.abs(R.kneeFlexDeg);
  rows.push({ i, thighL: L.thighDeg, thighR: R.thighDeg, bendL, bendR });
  console.log(
    `${String(i).padStart(5)}  ${phase.toFixed(3)}  ` +
      `${L.thighDeg.toFixed(2).padStart(8)}/${L.shinDeg.toFixed(2).padStart(8)}/${bendL.toFixed(2).padStart(6)}  ` +
      `${R.thighDeg.toFixed(2).padStart(8)}/${R.shinDeg.toFixed(2).padStart(8)}/${bendR.toFixed(2).padStart(6)}  ` +
      `(${L.ankle[0].toFixed(1)},${L.ankle[1].toFixed(1)})`.padEnd(18) +
      `(${R.ankle[0].toFixed(1)},${R.ankle[1].toFixed(1)})`
  );
}
const thighRange = (k) => {
  const v = rows.map((r) => r[k]);
  return [Math.min(...v), Math.max(...v)];
};
const [tmin, tmax] = thighRange('thighL');
const [bmin, bmax] = [Math.min(...rows.map((r) => r.bendL)), Math.max(...rows.map((r) => r.bendL))];
const uniqThigh = new Set(rows.map((r) => r.thighL.toFixed(3))).size;
console.log(
  `\n  大腿角范�?${tmin.toFixed(2)}° .. ${tmax.toFixed(2)}°�?{(tmax - tmin).toFixed(2)}° 摆幅�?{uniqThigh} 个互不相同值）`
);
console.log(`  膝弯角范�?${bmin.toFixed(2)}° .. ${bmax.toFixed(2)}°�?{(bmax - bmin).toFixed(2)}° 变化 �?IK 确实在弯）`);

// ---- 2) 像素块一致�?/ 每帧色数 / 尺寸 ----
const sheet = readImage(path.join(ROOT, 'assets', 'hero.png'));
const CW = cfg.cell.w;
const CH = cfg.cell.h;
console.log(`\n=== 2) 精灵�?${sheet.width}x${sheet.height}（期�?${CW * cfg.sheet.cols}x${CH * cfg.sheet.rows}），单格 ${CW}x${CH} ===`);

const blockRate = (ox, oy, k) => {
  const nx = Math.floor(CW / k);
  const ny = Math.floor(CH / k);
  let tot = 0;
  let uni = 0;
  for (let by = 0; by < ny; by++) {
    for (let bx = 0; bx < nx; bx++) {
      const x0 = ox + bx * k;
      const y0 = oy + by * k;
      const p0 = (y0 * sheet.width + x0) * 4;
      const d = sheet.data;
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
let minK4 = 1;
console.log('\ncell   色数  k2-unif  k3-unif  k4-unif');
for (let r = 0; r < cfg.sheet.rows; r++) {
  for (let c = 0; c < cfg.sheet.cols; c++) {
    const ox = c * CW;
    const oy = r * CH;
    const set = new Set();
    let semi = 0;
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CW; x++) {
        const o = ((oy + y) * sheet.width + ox + x) * 4;
        const a = sheet.data[o + 3];
        if (a === 0) continue;
        if (a < 255) semi++;
        set.add((sheet.data[o] << 16) | (sheet.data[o + 1] << 8) | sheet.data[o + 2]);
      }
    }
    const k2 = blockRate(ox, oy, 2);
    const k3 = blockRate(ox, oy, 3);
    const k4 = blockRate(ox, oy, 4);
    if (k4 < minK4) minK4 = k4;
    if (r === 0) console.log(`r${r}c${String(c).padStart(2, '0')}  ${String(set.size).padStart(4)}  ${k2.toFixed(4)}  ${k3.toFixed(4)}  ${k4.toFixed(4)}  semi=${semi}`);
  }
}
console.log(`\n  4x4 块一致率最�?= ${minK4.toFixed(4)}�?1.0000 表示完全像素化）`);

// ---- 3) 预览图：col0 / col4 / col8 并排 ----
const picks = [0, 4, 8];
const pad = 8;
const labelH = 26;
const out = new Image(picks.length * CW + (picks.length + 1) * pad, CH + labelH + pad * 2);
out.fill([245, 245, 245, 255]);
const FONT = {
  0: ['111', '101', '101', '101', '111'],
  4: ['101', '101', '111', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
  c: ['011', '100', '100', '100', '011'],
  o: ['111', '101', '101', '101', '111'],
  l: ['100', '100', '100', '100', '111'],
};
const put = (img, x, y, col) => {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = (y * img.width + x) * 4;
  img.data[o] = col[0];
  img.data[o + 1] = col[1];
  img.data[o + 2] = col[2];
  img.data[o + 3] = 255;
};
const text = (img, str, x0, y0, s, col) => {
  let x = x0;
  for (const ch of str) {
    const g = FONT[ch];
    if (!g) {
      x += s * 2;
      continue;
    }
    for (let gy = 0; gy < g.length; gy++) {
      for (let gx = 0; gx < g[gy].length; gx++) {
        if (g[gy][gx] !== '1') continue;
        for (let sy = 0; sy < s; sy++) for (let sx = 0; sx < s; sx++) put(img, x + gx * s + sx, y0 + gy * s + sy, col);
      }
    }
    x += (g[0].length + 1) * s;
  }
};
picks.forEach((c, i) => {
  const cell = sheet.crop(c * CW, 0, CW, CH);
  const dx = pad + i * (CW + pad);
  out.copyInto(cell, dx, pad + labelH);
  text(out, `col${c}`, dx, pad, 4, [20, 20, 20]);
  // 块网格参考线（每 4px 一条淡线）
  for (let x = 0; x < CW; x += 4) {
    for (let y = 0; y < CH; y += 4) {
      put(out, dx + x, pad + labelH + y, [225, 232, 240]);
    }
  }
});
const outFile = path.join(ROOT, 'tmp_ik_preview.png');
writeImage(outFile, out);
console.log(`\n预览已写�?${outFile}  ${out.width}x${out.height}（左→右：col0 静止 / col4 / col8；每格左上角 4px 网格点）`);
