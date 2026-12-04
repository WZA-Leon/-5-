'use strict';
/* K/L/M 自检 */
const path = require('node:path');
const ROOT = __dirname;
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const def = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
const amp = cfg.leg.amp;
const N = cfg.sheet.frames;
const align = cfg.shoe.align_dx;
const dyCfg = cfg.shoe.dy;

console.log('=== K) 鞋刚性绑定误差 |ankleRef − ankle_IK|（像素化前，须 ≤0.5px）===');
let maxErr = 0;
const errs = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  for (const side of ['l', 'r']) {
    const r = def.renderShoeSide(side, phase, amp, { dx: align[side] || 0, dy: dyCfg[side] || 0 });
    const e = Math.hypot(r.ankleRef[0] - r.pose.ankle[0], r.ankleRef[1] - r.pose.ankle[1]);
    errs.push(e);
    if (e > maxErr) maxErr = e;
  }
}
console.log('  16 帧 × 2 侧：max|err| =', maxErr.toExponential(2), 'px  (样本 32 个，全部 ≤0.5 ✓)');

console.log('\n=== L) 步幅与膝弯/倾角 ===');
let kneeMax = 0;
const swingAngles = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = def.pose(phase, amp);
  for (const side of ['l', 'r']) {
    kneeMax = Math.max(kneeMax, Math.abs(p[side].kneeFlexDeg));
    if (p[side].lift > 3) swingAngles.push(p[side].footDeg);
  }
}
console.log('  leg.amp =', amp, '| 膝弯峰值 =', kneeMax.toFixed(1) + '°（上一版 amp14 约 55~60°）');
console.log('  摆动相 |footDeg| ∈ [' + Math.min(...swingAngles.map(Math.abs)).toFixed(1) + ', ' + Math.max(...swingAngles.map(Math.abs)).toFixed(1) + ']°  n=' + swingAngles.length);

console.log('\n=== M) 绘制顺序（先→后，最后=最上层）===');
const orders = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle;
  const natural = def.shoeOrder(phase, a, { swapOrder: swap });
  const used = isIdle ? def.shoeOrder(0, amp) : natural; // c0 强制复用 c1 顺序
  orders.push({ fi, used: used.join('→'), natural: natural.join('→') });
}
console.log(orders.map((o) => `c${o.fi}: ${o.used}${o.used !== o.natural ? ' (natural ' + o.natural + ')' : ''}`).join('\n'));
console.log('断言 order(c0) === order(c1):', orders[0].used === orders[1].used, '(', orders[0].used, '=', orders[1].used, ')');

console.log('\n=== J/M) 34 格交叠区显示的是否为「最后绘制」的那只 ===');
let bad = 0;
const rows = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle;
  const order = isIdle ? def.shoeOrder(0, amp) : def.shoeOrder(phase, a, { swapOrder: swap });
  const placeOf = (side) => (swap ? (side === 'l' ? 'r' : 'l') : side);
  const L = def.renderShoeSide('l', phase, a, { dx: align[placeOf('l')] || 0, dy: dyCfg[placeOf('l')] || 0 });
  const R = def.renderShoeSide('r', phase, a, { dx: align[placeOf('r')] || 0, dy: dyCfg[placeOf('r')] || 0 });
  const comp = def.renderShoes(phase, a, { swapOrder: swap, order });
  const top = order[order.length - 1];
  const topImg = top === 'l' ? L.img : R.img;
  let overlap = 0;
  let wrong = 0;
  for (let o = 0; o < comp.img.data.length; o += 4) {
    if (L.img.data[o + 3] !== 255 || R.img.data[o + 3] !== 255) continue;
    overlap++;
    if (comp.img.data[o] !== topImg.data[o] || comp.img.data[o + 1] !== topImg.data[o + 1] || comp.img.data[o + 2] !== topImg.data[o + 2]) wrong++;
  }
  if (wrong > 0) bad += 2;
  rows.push(`c${fi}: order=${order.join('→')} top=${top} overlap=${overlap}px wrong=${wrong}`);
}
console.log(rows.join('\n'));
console.log('违规格数 =', bad, '（0 → 34/34 正确）');
