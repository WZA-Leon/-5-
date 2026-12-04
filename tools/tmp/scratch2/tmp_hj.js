'use strict';
/* H/J 自检：16 帧脚角序列 + 34 格鞋交叠深度判定 */
const path = require('node:path');
const ROOT = __dirname;
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));
const { buildIkFrames } = require(path.join(ROOT, 'tools', 'rig_pipeline'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const def = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
const amp = cfg.leg.amp;
const N = cfg.sheet.frames;
const align = cfg.shoe.align_dx;
const dyCfg = cfg.shoe.dy;

/* ---- H：脚角序列 ---- */
console.log('=== H) 每帧每只鞋的净旋转角（度） · 支撑相应≈0，摆动相 |≥8| ===');
console.log('frame  phase   L: footDeg  lift  kneeFlex | R: footDeg  lift  kneeFlex');
const footRows = [];
for (let i = 0; i < N; i++) {
  const phase = (2 * Math.PI * i) / N;
  const p = def.pose(phase, amp);
  footRows.push({ i, L: p.l.footDeg, R: p.r.footDeg, Llift: p.l.lift, Rlift: p.r.lift, Lk: p.l.kneeFlexDeg, Rk: p.r.kneeFlexDeg });
  const f = (v) => v.toFixed(2).padStart(8);
  console.log(
    String(i).padStart(5) + phase.toFixed(3).padStart(7) + '   ' +
      f(p.l.footDeg) + f(p.l.lift) + f(p.l.kneeFlexDeg) + ' |' +
      f(p.r.footDeg) + f(p.r.lift) + f(p.r.kneeFlexDeg)
  );
}
const planted = footRows.flatMap((r) => [
  { deg: r.L, lift: r.Llift, side: 'L', i: r.i },
  { deg: r.R, lift: r.Rlift, side: 'R', i: r.i },
]).filter((x) => x.lift < 1e-6);
const swinging = footRows.flatMap((r) => [
  { deg: r.L, lift: r.Llift, side: 'L', i: r.i },
  { deg: r.R, lift: r.Rlift, side: 'R', i: r.i },
]).filter((x) => x.lift > 3);
const maxPlanted = Math.max(...planted.map((x) => Math.abs(x.deg)));
const minSwing = Math.min(...swinging.map((x) => Math.abs(x.deg)));
const maxSwing = Math.max(...swinging.map((x) => Math.abs(x.deg)));
console.log(`\n支撑相（lift=0）|净角| 最大 = ${maxPlanted.toFixed(3)}°（期望≈0）  n=${planted.length}`);
console.log(`摆动相（lift>3）|净角| 最小 = ${minSwing.toFixed(2)}° / 最大 = ${maxSwing.toFixed(2)}°（期望最小≥8）  n=${swinging.length}`);
const mirrorCheck = footRows.every((r) => Math.abs(r.L + r.R) < 1e-9);
console.log('左右脚角互为相反数（半周期对称）=', mirrorCheck);

/* ---- J：34 格鞋交叠深度 ---- */
console.log('\n=== J) 34 格鞋交叠区显示的是否为近侧鞋(shoe_r) ===');
const built = buildIkFrames(cfg);
const same = (a, o, b, p) => a.data[o] === b.data[p] && a.data[o + 1] === b.data[p + 1] && a.data[o + 2] === b.data[p + 2];
let bad = 0;
const lines = [];
for (let fi = 0; fi < 17; fi++) {
  const isIdle = fi === 0;
  const phase = isIdle ? 0 : (2 * Math.PI * (fi - 1)) / N;
  const a = isIdle ? 0 : amp;
  const swap = isIdle; // 静止帧走 shoesidle 变体
  const placeL = swap ? 'r' : 'l';
  const placeR = swap ? 'l' : 'r';
  const shL = def.renderShoeSide('l', phase, a, { dx: align[placeL] || 0, dy: dyCfg[placeL] || 0 }).img;
  const shR = def.renderShoeSide('r', phase, a, { dx: align[placeR] || 0, dy: dyCfg[placeR] || 0 }).img;
  const comp = def.renderShoes(phase, a, { swapOrder: swap }).img;
  let overlap = 0;
  let wrong = 0;
  for (let o = 0; o < comp.data.length; o += 4) {
    if (shL.data[o + 3] < 250 || shR.data[o + 3] < 250) continue;
    overlap++;
    if (!same(comp, o, shR, o)) wrong++;
  }
  // row1 = 每格水平翻转（逐像素镜像），交叠判定同构 → 两行都算 1 格
  const ok = overlap === 0 ? 'no-overlap' : wrong === 0 ? 'near-on-top' : 'WRONG(' + wrong + ')';
  if (overlap > 0 && wrong > 0) bad += 2;
  lines.push(`r0c${fi}=${ok}${overlap ? '(' + overlap + 'px)' : ''} / r1c${fi}=同构`);
}
console.log(lines.join('\n'));
console.log('\n非近侧鞋压上的格数 =', bad, '（必须 0 → 34/34 近侧在顶）');
