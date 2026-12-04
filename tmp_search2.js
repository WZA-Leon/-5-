'use strict';
/* 搜索满足「摆动相 |net| ≈ 22~32°、两符号都有、支撑相 0」的脚角参数 */
const path = require('node:path');
const ROOT = __dirname;
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));

const base = loadConfig('hero');
const rig = createRig(base);
const N = base.sheet.frames;

const evalCfg = (over) => {
  const cfg = JSON.parse(JSON.stringify(base));
  Object.assign(cfg.ik, over);
  const def = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
  const legs = [];
  for (let i = 0; i < N; i++) {
    const p = def.pose((2 * Math.PI * i) / N, cfg.leg.amp);
    legs.push({ i, s: 'L', d: p.l.footDeg, l: p.l.lift }, { i, s: 'R', d: p.r.footDeg, l: p.r.lift });
  }
  const planted = legs.filter((x) => x.l < 1e-6);
  const swing = legs.filter((x) => x.l > 3);
  return {
    stanceMax: Math.max(...planted.map((x) => Math.abs(x.d))),
    swingMin: Math.min(...swing.map((x) => Math.abs(x.d))),
    swingMax: Math.max(...swing.map((x) => Math.abs(x.d))),
    pos: swing.filter((x) => x.d > 10).length,
    neg: swing.filter((x) => x.d < -10).length,
    n: swing.length,
    series: swing.map((x) => x.d.toFixed(1)),
  };
};

const cands = [];
for (const footAngle of [0.5, 0.7, 0.8]) {
  for (const footRoll of [26, 30, 34]) {
    for (const rollSharp of [2, 3, 4]) {
      for (const liftSkew of [0.4, 0.6, 0.982, 1.2]) {
        cands.push({ footAngle, footRoll, rollSharp, liftSkew, lift: 20, footClamp: 30 });
      }
    }
  }
}
const res = cands.map((c) => {
  const r = evalCfg(c);
  const ok = r.stanceMax < 1e-9 && r.swingMin >= 22 && r.swingMax <= 34 && r.pos >= 2 && r.neg >= 2;
  return { c, r, ok };
});
res.sort((a, b) => (b.ok ? 1 : 0) - (a.ok ? 1 : 0) || b.r.swingMin - a.r.swingMin);
console.log('ok   footAngle footRoll sharp skew | stanceMax swingMin swingMax pos/neg | swing series');
for (const x of res.slice(0, 12)) {
  const c = x.c, r = x.r;
  console.log(
    String(x.ok).padEnd(5) + String(c.footAngle).padEnd(10) + String(c.footRoll).padEnd(9) + String(c.rollSharp).padEnd(6) + String(c.liftSkew).padEnd(7) +
      '|' + r.stanceMax.toFixed(3).padStart(10) + r.swingMin.toFixed(1).padStart(9) + r.swingMax.toFixed(1).padStart(9) +
      ('  ' + r.pos + '/' + r.neg).padEnd(8) + '| ' + r.series.join(',')
  );
}
const best = res.find((x) => x.ok);
console.log('\nbest =', best ? JSON.stringify(best.c) : 'none');
