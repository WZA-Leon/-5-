'use strict';
// 1) 检查 HEAD 原版两行是否互为镜像（决定 row1 能否由 flipH(row0) 派生）
// 2) 统计静止帧/走路帧腿部的“膝角”与接缝强度（用腿部中轴的左右边界跳变近似）
const path = require('path');
const { readImage } = require(path.join(__dirname, '..', 'lib'));

const CW = 320;
const CH = 460;

function px(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

function mirrorDiffPerCol(img) {
  const res = [];
  for (let col = 0; col < 17; col++) {
    let diff = 0;
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CW; x++) {
        const a = px(img, col * CW + x, y);
        const b = px(img, col * CW + (CW - 1 - x), CH + y);
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[3] !== b[3]) diff += 1;
      }
    }
    res.push(diff);
  }
  return res;
}

const orig = readImage(path.join(__dirname, 'orig_hero.png'));
const cur = readImage(path.join(__dirname, '..', '..', 'assets', 'hero.png'));

console.log('每格 row1 与 mirror(row0) 的差异像素（0=完全镜像）');
console.log('HEAD 原版:', mirrorDiffPerCol(orig).join(' '));
console.log('当前版本 :', mirrorDiffPerCol(cur).join(' '));

// 腿部中轴：在 x∈[60,260], y∈[250,451] 范围内，逐行取不透明像素的左右边界，
// 用「边界随 y 的斜率变化」粗测膝部折点与接缝（斜率突变即接缝）。
function legProfile(img, col, row) {
  const rows = [];
  for (let y = 250; y <= 451; y++) {
    let lo = -1;
    let hi = -1;
    for (let x = 60; x < 260; x++) {
      const a = px(img, col * CW + x, row * CH + y)[3];
      if (a > 128) { if (lo < 0) lo = x; hi = x; }
    }
    rows.push([y, lo, hi]);
  }
  return rows;
}

function seamScore(rows) {
  // 中心线二阶差分绝对值的最大值（接缝处中心线会突然折一下）
  const c = rows.map(([, lo, hi]) => (lo < 0 ? NaN : (lo + hi) / 2));
  let maxD2 = 0;
  let at = null;
  for (let i = 1; i < c.length - 1; i++) {
    if (Number.isNaN(c[i - 1]) || Number.isNaN(c[i]) || Number.isNaN(c[i + 1])) continue;
    const d2 = Math.abs(c[i + 1] - 2 * c[i] + c[i - 1]);
    if (d2 > maxD2) { maxD2 = d2; at = rows[i][0]; }
  }
  return { maxD2: Number(maxD2.toFixed(2)), at };
}

for (const [label, img] of [['HEAD', orig], ['当前', cur]]) {
  for (const row of [0, 1]) {
    const idle = seamScore(legProfile(img, 0, row));
    const walk = seamScore(legProfile(img, 4, row));
    console.log(`${label} r${row}c0(静止) 中心线二阶差分max=${idle.maxD2}@y=${idle.at} | r${row}c4(走路) max=${walk.maxD2}@y=${walk.at}`);
  }
}