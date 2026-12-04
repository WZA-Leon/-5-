'use strict';
/* 搜索满足 H 判据的脚角参数组合 */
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
  const stanceMax = Math.max(...planted.map((x) => Math.abs(x.d)));
  const swingMin = Math.min(...swing.map((x) => Math.abs(x.d)));
  const swingMax = Math.max(...swing.map((x) => Math.abs(x.d)));
  const pos = swing.filter((x) => x.d > 2).length;
  const neg = swing.filter((x) => x.d < -2).length;
  return { stanceMax, swingMin, swingMax, pos, neg, n: swing.length };
};

const results = [];
for (const footAngle of [0, 0.2, 0.35, 0.5]) {
  for (const footRoll of [12, 16, 20]) {
    for (const rollSharp of [3, 4, 6]) {
      const r = evalCfg({ footAngle, footRoll, rollSharp, footClamp: 20 });
      const ok = r.stanceMax < 1e-9 && r.swingMin >= 8 && r.pos >= 2 && r.neg >= 2;
      results.push({ footAngle, footRoll, rollSharp, ...r, ok });
    }
  }
}
results.sort((a, b) => (b.ok ? 1 : 0) - (a.ok ? 1 : 0) || b.swingMin - a.swingMin);
console.log('ok  footAngle footRoll rollSharp  stanceMax  swingMin  swingMax  pos/neg/n');
for (const r of results.slice(0, 14)) {
  console.log(
    String(r.ok).padEnd(5) + String(r.footAngle).padEnd(10) + String(r.footRoll).padEnd(9) + String(r.rollSharp).padEnd(10) +
      r.stanceMax.toFixed(3).padStart(10) + r.swingMin.toFixed(2).padStart(10) + r.swingMax.toFixed(2).padStart(10) +
      ('  ' + r.pos + '/' + r.neg + '/' + r.n)
  );
}
const best = results.find((r) => r.ok);
console.log('\nbest =', best ? JSON.stringify({ footAngle: best.footAngle, footRoll: best.footRoll, rollSharp: best.rollSharp }) : 'none');
