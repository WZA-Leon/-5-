'use strict';
/* N/O/K/M 终检 */
const path = require('node:path');
const ROOT = __dirname;
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));
const { readImage } = require(path.join(ROOT, 'tools', 'lib'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const def = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
const amp = cfg.leg.amp;
const N = cfg.sheet.frames;
const align = cfg.shoe.align_dx;
const dyCfg = cfg.shoe.dy;

console.log('=== N/O) 32 样本：footDeg / kneeBend ===');
const S = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = def.pose(phase, amp);
  for (const side of ['l', 'r']) {
    S.push({ i, side, d: p[side].footDeg, k: p[side].kneeFlexDeg, l: p[side].lift });
  }
}
for (let i = 0; i < N; i++) {
  const a = S[i * 2];
  const b = S[i * 2 + 1];
  console.log(
    `f${String(i).padStart(2)}  L: footDeg=${a.d.toFixed(1).padStart(6)}  kneeBend=${a.k.toFixed(1).padStart(6)}  lift=${a.l.toFixed(1).padStart(5)}` +
      `  |  R: footDeg=${b.d.toFixed(1).padStart(6)}  kneeBend=${b.k.toFixed(1).padStart(6)}  lift=${b.l.toFixed(1).padStart(5)}`
  );
}
const swing = S.filter((x) => x.l > 3);
const planted = S.filter((x) => x.l < 1e-6);
const kneeAll = S.map((x) => Math.abs(x.k));
console.log('\nfootDeg: 摆动相 max|.|=' + Math.max(...swing.map((x) => Math.abs(x.d))).toFixed(1) + '°  min|.|=' + Math.min(...swing.map((x) => Math.abs(x.d))).toFixed(1) + '°  (n=' + swing.length + ')');
console.log('        支撑相 max|.|=' + Math.max(...planted.map((x) => Math.abs(x.d))).toFixed(3) + '°  (n=' + planted.length + ')');
console.log('        符号：toe-down 样本=' + swing.filter((x) => x.d > 0.5).length + ' / toe-up 样本=' + swing.filter((x) => x.d < -0.5).length);
console.log('kneeBend: max=' + Math.max(...kneeAll).toFixed(2) + '°  (上限 45)  min=' + Math.min(...kneeAll).toFixed(3) + '°  (≥0)');
console.log('摆动相 kneeBend 序列 = ' + swing.map((x) => x.k.toFixed(1)).join(','));

console.log('\n=== K) 鞋刚性绑定 |ankleRef − ankle_IK| ===');
let maxErr = 0;
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  for (const side of ['l', 'r']) {
    const r = def.renderShoeSide(side, phase, amp, { dx: align[side] || 0, dy: dyCfg[side] || 0 });
    maxErr = Math.max(maxErr, Math.hypot(r.ankleRef[0] - r.pose.ankle[0], r.ankleRef[1] - r.pose.ankle[1]));
  }
}
console.log('  max|err| =', maxErr.toExponential(2), 'px（要求 ≤0.5）');

console.log('\n=== M) 绘制顺序 + 34 格交叠 ===');
const idleOrder = def.shoeOrder(0, amp);
let bad = 0;
const orderLine = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle;
  const natural = def.shoeOrder(phase, a, { swapOrder: swap });
  const order = isIdle ? idleOrder : natural;
  const placeOf = (side) => (swap ? (side === 'l' ? 'r' : 'l') : side);
  const L = def.renderShoeSide('l', phase, a, { dx: align[placeOf('l')] || 0, dy: dyCfg[placeOf('l')] || 0 });
  const R = def.renderShoeSide('r', phase, a, { dx: align[placeOf('r')] || 0, dy: dyCfg[placeOf('r')] || 0 });
  const comp = def.renderShoes(phase, a, { swapOrder: swap, order });
  const top = order[order.length - 1];
  const topImg = top === 'l' ? L.img : R.img;
  let ov = 0;
  let wrong = 0;
  for (let o = 0; o < comp.img.data.length; o += 4) {
    if (L.img.data[o + 3] !== 255 || R.img.data[o + 3] !== 255) continue;
    ov++;
    if (comp.img.data[o] !== topImg.data[o] || comp.img.data[o + 1] !== topImg.data[o + 1] || comp.img.data[o + 2] !== topImg.data[o + 2]) wrong++;
  }
  if (wrong) bad += 2;
  orderLine.push(`c${fi}:${order.join('→')}${ov ? '(' + ov + 'px,wrong=' + wrong + ')' : '(no-ov)'}`);
}
console.log(orderLine.join(' '));
console.log('order(c0)==order(c1):', idleOrder.join('→') === def.shoeOrder(0, amp).join('→'), '| 违规格数 =', bad);

console.log('\n=== frame diff（相邻帧，非对称）===');
const sheet = readImage(path.join(ROOT, 'assets', 'hero.png'));
const CW = 320;
const CH = 460;
const cell = (c) => sheet.crop(c * CW, 0, CW, CH);
const df = (a, b) => {
  let n = 0;
  for (let o = 0; o < a.data.length; o += 4) {
    if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) n++;
  }
  return n;
};
const adj = [];
for (let c = 2; c < 17; c++) adj.push(df(cell(c - 1), cell(c)));
console.log(adj.join(','));
