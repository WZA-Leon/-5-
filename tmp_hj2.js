'use strict';
/* H/J 自检 v2：脚角序列 + 鞋交叠深度（只统计两鞋都不透明的交叠像素） */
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

console.log('=== H) 每帧每只鞋净旋转角（度） ===');
console.log('frame  phase   L: footDeg  lift | R: footDeg  lift');
const rows = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = def.pose(phase, amp);
  rows.push({ i, Ld: p.l.footDeg, Ll: p.l.lift, Rd: p.r.footDeg, Rl: p.r.lift });
  console.log(
    String(i).padStart(5) + phase.toFixed(3).padStart(7) + '   ' +
      p.l.footDeg.toFixed(2).padStart(8) + p.l.lift.toFixed(2).padStart(7) + ' |' +
      p.r.footDeg.toFixed(2).padStart(8) + p.r.lift.toFixed(2).padStart(7)
  );
}
const legs = rows.flatMap((r) => [
  { d: r.Ld, l: r.Ll, i: r.i, s: 'L' },
  { d: r.Rd, l: r.Rl, i: r.i, s: 'R' },
]);
const planted = legs.filter((x) => x.l < 1e-6);
const swing = legs.filter((x) => x.l > 3);
console.log('\n支撑相(lift=0) |net|max =', Math.max(...planted.map((x) => Math.abs(x.d))).toFixed(3) + '° (n=' + planted.length + ')');
const swAbs = swing.map((x) => Math.abs(x.d));
console.log('摆动相(lift>3) |net| ∈ [' + Math.min(...swAbs).toFixed(2) + ', ' + Math.max(...swAbs).toFixed(2) + ']° (n=' + swing.length + ')');
console.log('摆动相符号: 正(toe-down)帧=', swing.filter((x) => x.d > 0).map((x) => x.i + x.s).join(','), ' 负(toe-up)帧=', swing.filter((x) => x.d < 0).map((x) => x.i + x.s).join(','));

console.log('\n=== J) 34 格鞋交叠深度（近侧 shoe_r 必须在上）===');
let bad = 0;
const out = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle;
  const placeL = swap ? 'r' : 'l';
  const placeR = swap ? 'l' : 'r';
  const shL = def.renderShoeSide('l', phase, a, { dx: align[placeL] || 0, dy: dyCfg[placeL] || 0 }).img;
  const shR = def.renderShoeSide('r', phase, a, { dx: align[placeR] || 0, dy: dyCfg[placeR] || 0 }).img;
  const comp = def.renderShoes(phase, a, { swapOrder: swap }).img;
  let opaqueOverlap = 0;
  let wrong = 0;
  let semiOverlap = 0;
  for (let o = 0; o < comp.data.length; o += 4) {
    const aL = shL.data[o + 3];
    const aR = shR.data[o + 3];
    if (!aL || !aR) continue;
    if (aR === 255) {
      opaqueOverlap++;
      if (comp.data[o] !== shR.data[o] || comp.data[o + 1] !== shR.data[o + 1] || comp.data[o + 2] !== shR.data[o + 2]) wrong++;
    } else if (aR > 0) semiOverlap++;
  }
  if (wrong > 0) bad += 2;
  out.push(`c${fi}: overlap=${opaqueOverlap}px wrong=${wrong} (semi-edge ${semiOverlap}px)`);
}
console.log(out.join('\n'));
console.log('\n非近侧鞋压上的格数 =', bad, '（0 → 34/34 近侧在顶；r1 为逐像素镜像，同构）');
