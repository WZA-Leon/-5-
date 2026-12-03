'use strict';
// 只读探针：现有精灵表是否落在 2px 像素网格上（判断「像素图」应如何映射）
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');
const lib = require(path.join(ROOT, 'tools', 'lib'));

const sheet = lib.readImage(path.join(ROOT, 'assets', 'hero.png'));
const W = 320;
const H = 460;
const cell = sheet.crop(0, 0, W, H);
const d = cell.data;
const at = (x, y) => {
  const o = (y * W + x) * 4;
  return d[o] + ',' + d[o + 1] + ',' + d[o + 2] + ',' + d[o + 3];
};

function neighborEq(dx, dy, parity) {
  let eq = 0;
  let tot = 0;
  for (let y = 0; y + Math.abs(dy) < H; y++) {
    for (let x = 0; x + Math.abs(dx) < W; x++) {
      if (parity !== null && (dx ? x % 2 !== parity : y % 2 !== parity)) continue;
      if (at(x, y) === at(x + dx, y + dy)) eq++;
      tot++;
    }
  }
  return { eq, tot, pct: ((100 * eq) / tot).toFixed(1) + '%' };
}

console.log('== 邻像素相等率（判断像素网格） ==');
console.log('right x+1 all     :', JSON.stringify(neighborEq(1, 0, null)));
console.log('right x+1 even x  :', JSON.stringify(neighborEq(1, 0, 0)));
console.log('right x+1 odd x   :', JSON.stringify(neighborEq(1, 0, 1)));
console.log('down  y+1 all     :', JSON.stringify(neighborEq(0, 1, null)));
console.log('down  y+1 even y  :', JSON.stringify(neighborEq(0, 1, 0)));
console.log('down  y+1 odd y   :', JSON.stringify(neighborEq(0, 1, 1)));

// 2x2 块一致性
let uni = 0;
let tot = 0;
for (let y = 0; y + 1 < H; y += 2) {
  for (let x = 0; x + 1 < W; x += 2) {
    const p = at(x, y);
    if (p === at(x + 1, y) && p === at(x, y + 1) && p === at(x + 1, y + 1)) uni++;
    tot++;
  }
}
console.log('2x2 uniform blocks:', ((100 * uni) / tot).toFixed(1) + '%');

// 整张表 & 一个腿部素材的调色板规模
const all = new Map();
for (let i = 0; i < sheet.data.length; i += 4) {
  if (sheet.data[i + 3] === 0) continue;
  const k = (sheet.data[i] << 16) | (sheet.data[i + 1] << 8) | sheet.data[i + 2];
  all.set(k, (all.get(k) || 0) + 1);
}
console.log('\nsheet 非透明独特色:', all.size);
const leg = lib.readImage(path.join(ROOT, 'tools', 'ref', 'rig', 'sheet3', 'p05_x134_y741.png'));
const lc = new Map();
for (let i = 0; i < leg.data.length; i += 4) {
  if (leg.data[i + 3] === 0) continue;
  const k = (leg.data[i] << 16) | (leg.data[i + 1] << 8) | leg.data[i + 2];
  lc.set(k, (lc.get(k) || 0) + 1);
}
console.log('leg 素材 尺寸', leg.width + 'x' + leg.height, '独特色:', lc.size);
const la = new Map();
for (let i = 3; i < leg.data.length; i += 4) la.set(leg.data[i], (la.get(leg.data[i]) || 0) + 1);
console.log('leg alpha 等级:', la.size, JSON.stringify([...la.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)));