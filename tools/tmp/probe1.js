'use strict';
// 只读探针：确认图像库 API、骨架几何、现有精灵表风格统计
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');
const lib = require(path.join(ROOT, 'tools', 'lib'));
const rig = require(path.join(ROOT, 'tools', 'lib', 'rig'));

console.log('=== lib exports ===');
console.log(Object.keys(lib).sort().join(', '));
console.log('=== Image proto ===');
console.log(Object.getOwnPropertyNames(lib.Image.prototype).sort().join(', '));

const cfg = rig.loadConfig('hero');
const r = rig.createRig(cfg);
const A = r.anchors;
const L = r.layers;
console.log('\n=== anchors (stage px) ===');
for (const k of ['origin', 'head', 'arm_l', 'arm_r', 'hip_l', 'hip_r', 'ankle_dy']) console.log(' ', k, A[k]);
console.log('\n=== leg layers ===');
for (const k of ['leg_l', 'leg_r', 'shoe_l', 'shoe_r']) {
  const l = L[k];
  console.log(' ', k, 'size', l.img.width + 'x' + l.img.height, 'pivot', l.pivot.map((v) => +v.toFixed(2)));
}
console.log('leg amp', cfg.leg.amp, 'scale', JSON.stringify(cfg.scale), 'bob', cfg.bob);

const idle = r.idleMetrics();
const b = idle.metrics;
console.log('\n=== idle body bbox (stage) ===', b, 'h=', b.y1 - b.y0 + 1);
const s = cfg.cell.body_h / (b.y1 - b.y0 + 1);
console.log('toFinal scale s =', s.toFixed(4));

// 现有精灵表风格统计
const sheet = lib.readImage(path.join(ROOT, 'assets', 'hero.png'));
console.log('\nsheet', sheet.width + 'x' + sheet.height);
const cell = sheet.crop(0, 0, cfg.cell.w, cfg.cell.h);
const { data } = cell;
const colors = new Map();
const alphas = new Map();
for (let o = 0; o < data.length; o += 4) {
  const a = data[o + 3];
  alphas.set(a, (alphas.get(a) || 0) + 1);
  if (a === 0) continue;
  const key = (data[o] << 16) | (data[o + 1] << 8) | data[o + 2];
  colors.set(key, (colors.get(key) || 0) + 1);
}
const alphaVals = [...alphas.entries()].sort((a, b2) => b2[1] - a[1]);
console.log('unique RGB colors (cell0):', colors.size);
console.log('distinct alpha levels:', alphaVals.length, 'top:', JSON.stringify(alphaVals.slice(0, 6)));
const semi = alphaVals.filter(([a]) => a > 0 && a < 255).reduce((n, e) => n + e[1], 0);
console.log('semi-transparent px:', semi, '/', cfg.cell.w * cfg.cell.h);
console.log('top colors:', JSON.stringify([...colors.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 12).map(([k, n]) => '#' + k.toString(16).padStart(6, '0') + ':' + n)));