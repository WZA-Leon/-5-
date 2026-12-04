'use strict';
/* 终检：H 脚角序列 + J 屏幕侧深度（row0 屏幕左侧鞋在上） */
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

console.log('=== H) 16 帧每只鞋净旋转角（度）· 支撑相必须 0 ===');
console.log('frame phase    L: deg   lift | R: deg   lift');
const legs = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = def.pose(phase, amp);
  legs.push({ i, s: 'L', d: p.l.footDeg, l: p.l.lift }, { i, s: 'R', d: p.r.footDeg, l: p.r.lift });
  console.log(
    String(i).padStart(5) + phase.toFixed(3).padStart(7) + '  ' +
      p.l.footDeg.toFixed(1).padStart(8) + p.l.lift.toFixed(1).padStart(7) + ' |' +
      p.r.footDeg.toFixed(1).padStart(8) + p.r.lift.toFixed(1).padStart(7)
  );
}
const planted = legs.filter((x) => x.l < 1e-6);
const swing = legs.filter((x) => x.l > 3);
console.log('\n支撑相(lift=0) |net|max =', Math.max(...planted.map((x) => Math.abs(x.d))).toFixed(3) + '°  (n=' + planted.length + ')');
console.log('摆动相(lift>3) |net| ∈ [' + Math.min(...swing.map((x) => Math.abs(x.d))).toFixed(1) + ', ' + Math.max(...swing.map((x) => Math.abs(x.d))).toFixed(1) + ']°  (n=' + swing.length + ')');
console.log('toe-down(>0) 帧:', swing.filter((x) => x.d > 0).map((x) => x.i + x.s).join(','), '| toe-up(<0) 帧:', swing.filter((x) => x.d < 0).map((x) => x.i + x.s).join(','));

console.log('\n=== J) 34 格鞋交叠深度（row0 屏幕左侧鞋必须在上；row1=镜像同构）===');
let bad = 0;
const rows = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle;
  const placeL = swap ? 'r' : 'l';
  const placeR = swap ? 'l' : 'r';
  const L = def.renderShoeSide('l', phase, a, { dx: align[placeL] || 0, dy: dyCfg[placeL] || 0 });
  const R = def.renderShoeSide('r', phase, a, { dx: align[placeR] || 0, dy: dyCfg[placeR] || 0 });
  const comp = def.renderShoes(phase, a, { swapOrder: swap });
  // canonical x 越大 → row0 翻转后屏幕 x 越小 → 应在上层
  const xL = L.pose.ankle[0] + (align[placeL] || 0);
  const xR = R.pose.ankle[0] + (align[placeR] || 0);
  const topSide = xL > xR ? 'l' : 'r'; // 应显示在上的那只（canonical x 大 = 屏幕左）
  const topImg = topSide === 'l' ? L.img : R.img;
  let overlap = 0;
  let wrong = 0;
  for (let o = 0; o < comp.img.data.length; o += 4) {
    if (L.img.data[o + 3] !== 255 || R.img.data[o + 3] !== 255) continue;
    overlap++;
    if (comp.img.data[o] !== topImg.data[o] || comp.img.data[o + 1] !== topImg.data[o + 1] || comp.img.data[o + 2] !== topImg.data[o + 2]) wrong++;
  }
  if (wrong > 0) bad += 2;
  rows.push(`c${fi}: top=${topSide}(屏幕左) overlap=${overlap}px wrong=${wrong} | 绘制顺序=${comp.order.map((o) => o.side).join('→')} (最后=最上)`);
}
console.log(rows.join('\n'));
console.log('\n违规格数 =', bad, '（0 → 34/34 遵循屏幕侧规则）');
