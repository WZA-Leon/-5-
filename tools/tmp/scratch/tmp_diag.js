'use strict';
/* 诊断：部件是否单腿 + legdeform 各通道单独渲染 */
const path = require('node:path');
const ROOT = __dirname;
const { readImage, writeImage, Image } = require(path.join(ROOT, 'tools', 'lib'));
const { loadConfig, createRig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { createLegDeform } = require(path.join(ROOT, 'tools', 'lib', 'legdeform'));

const cfg = loadConfig('hero');
const rig = createRig(cfg);
const deform = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });

/* --- 1) 原始部件（缩放后）+ 锚点标记 --- */
const mark = (img, pts) => {
  const out = img.clone();
  for (const [x, y, col] of pts) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const px = Math.round(x) + dx;
        const py = Math.round(y) + dy;
        if (px < 0 || py < 0 || px >= out.width || py >= out.height) continue;
        const o = (py * out.width + px) * 4;
        out.data[o] = col[0];
        out.data[o + 1] = col[1];
        out.data[o + 2] = col[2];
        out.data[o + 3] = 255;
      }
    }
  }
  return out;
};

const stats = [];
for (const side of ['l', 'r']) {
  const layer = rig.layers[`leg_${side}`];
  const im = layer.img;
  stats.push({ side, w: im.width, h: im.height, pivot: layer.pivot, bbox: im.bbox(0) });
}

const Z = 3;
const panels = [
  { name: 'leg_l', img: mark(rig.layers.leg_l.img, [[rig.layers.leg_l.pivot[0], rig.layers.leg_l.pivot[1], [255, 0, 0]]]) },
  { name: 'leg_r', img: mark(rig.layers.leg_r.img, [[rig.layers.leg_r.pivot[0], rig.layers.leg_r.pivot[1], [255, 0, 0]]]) },
];
const maxH = Math.max(...panels.map((p) => p.img.height)) * Z;
const pad = 6;
const partsW = panels.reduce((s, p) => s + p.img.width * Z + pad, pad);
const parts = new Image(partsW, maxH + pad * 2);
parts.fill([240, 244, 248, 255]);
let px = pad;
for (const p of panels) {
  parts.copyInto(p.img.resize(p.img.width * Z, p.img.height * Z, 'nearest'), px, pad);
  px += p.img.width * Z + pad;
}
writeImage(path.join(ROOT, 'tools', 'tmp', 'vis_diag_parts.png'), parts);
console.log('parts:', JSON.stringify(stats));
console.log('wrote tools/tmp/vis_diag_parts.png', parts.width + 'x' + parts.height);

/* --- 2) 单独渲染：leg_l / leg_r / shoes / 合成（phase = col4 对应） --- */
const COLS = [4, 8];
const phases = COLS.map((c) => (2 * Math.PI * (c - 1)) / cfg.sheet.frames);
for (const [i, phase] of phases.entries()) {
  const legs = deform.renderLegs(phase, cfg.leg.amp);
  const shoes = deform.renderShoes(phase, cfg.leg.amp);
  const p = legs.poses;
  console.log(
    `col${COLS[i]} phase=${phase.toFixed(3)} ` +
      `L(thigh=${p.l.thighDeg.toFixed(1)} knee=${p.l.kneeFlexDeg.toFixed(1)} ankle=${p.l.ankle.map((v) => v.toFixed(1))}) ` +
      `R(thigh=${p.r.thighDeg.toFixed(1)} knee=${p.r.kneeFlexDeg.toFixed(1)} ankle=${p.r.ankle.map((v) => v.toFixed(1))})`
  );
  // 只渲染单侧（临时用 warp/blend 手动构造）
  const W = cfg.stage.w;
  const H = cfg.stage.h;
  const crop = [110, 200, 180, 300]; // x0,y0,w,h 覆盖腿脚区
  const cells = [
    { name: 'legs', img: legs.img },
    { name: 'shoes', img: shoes.img },
    { name: 'both', img: legs.img.over(shoes.img) },
  ];
  const z = 2;
  const pad2 = 6;
  const cw = crop[2] * z;
  const ch = crop[3] * z;
  const out = new Image(cells.length * cw + (cells.length + 1) * pad2, ch + pad2 * 2);
  out.fill([255, 255, 255, 255]);
  cells.forEach((c, k) => {
    const sub = c.img.crop(crop[0], crop[1], crop[2], crop[3]).resize(cw, ch, 'nearest');
    out.copyInto(sub, pad2 + k * (cw + pad2), pad2);
  });
  writeImage(path.join(ROOT, 'tools', 'tmp', `vis_diag_col${COLS[i]}.png`), out);
  console.log(`  wrote tools/tmp/vis_diag_col${COLS[i]}.png (legs | shoes | both)`, out.width + 'x' + out.height);
}
