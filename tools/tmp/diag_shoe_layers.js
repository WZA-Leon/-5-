'use strict';
/* 只读调试渲染：把 legsonly / shoes / 两种顺序 分别出 8x 图（不参与产品路径） */
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');
const { loadConfig } = require(path.join(ROOT, 'tools', 'lib', 'rig'));
const { buildIkFrames } = require(path.join(ROOT, 'tools', 'rig_pipeline'));
const { writeImage, Image } = require(path.join(ROOT, 'tools', 'lib'));

const cfg = loadConfig('hero');
const built = buildIkFrames(cfg);
const F = built.frames;
const Z = 8;
const X0 = 60, X1 = 260, Y0 = 380, Y1 = 460; // 脚部区域（cell 坐标）

const cut = (im) => {
  const w = X1 - X0, h = Y1 - Y0;
  const o = new Image(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((Y0 + y) * im.width + (X0 + x)) * 4;
    const d = (y * w + x) * 4;
    o.data[d] = im.data[s]; o.data[d + 1] = im.data[s + 1];
    o.data[d + 2] = im.data[s + 2]; o.data[d + 3] = im.data[s + 3];
  }
  return o.resize(w * Z, h * Z, 'nearest');
};

const label = (img, text, x0, y0) => {
  const FONT = { L: ['100', '100', '100', '100', '111'], S: ['011', '100', '010', '001', '110'], ':': ['000', '010', '000', '010', '000'], '1': ['010', '110', '010', '010', '111'], '2': ['111', '001', '111', '100', '111'], '3': ['111', '001', '111', '001', '111'], '4': ['101', '101', '111', '001', '001'] };
  let x = x0;
  for (const ch of text) {
    const g = FONT[ch];
    if (!g) { x += 8; continue; }
    for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) {
      if (g[gy][gx] !== '1') continue;
      for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
        const px = x + gx * 3 + sx, py = y0 + gy * 3 + sy;
        if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
        const o = (py * img.width + px) * 4;
        img.data[o] = 255; img.data[o + 1] = 0; img.data[o + 2] = 255; img.data[o + 3] = 255;
      }
    }
    x += 12;
  }
};

const pack = (panels, file) => {
  const gap = 12;
  const w = panels.reduce((s, p) => s + p.img.width, 0) + gap * (panels.length + 1);
  const h = panels[0].img.height + gap * 2 + 18;
  const out = new Image(w, h);
  out.fill([240, 240, 244, 255]);
  let x = gap;
  for (const p of panels) {
    out.copyInto(p.img, x, gap + 18);
    label(out, p.name, x, gap);
    x += p.img.width + gap;
  }
  writeImage(file, out);
  console.log('wrote', path.relative(ROOT, file), out.width + 'x' + out.height);
};

for (const [frameIdx, tag] of [[0, 'idle'], [4, 'r0c4']]) {
  const L = F[frameIdx];
  const legsOnly = cut(L.legsonly);
  const shoesOnly = cut(L.shoes);
  const legsOverShoes = cut(L.legsonly.over(L.shoes)); // shoes 在上
  const shoesOverLegs = cut(L.shoes.over(L.legsonly)); // legs 在上
  pack(
    [
      { name: 'L', img: legsOnly },
      { name: 'S', img: shoesOnly },
      { name: 'LS', img: legsOverShoes },
      { name: 'SL', img: shoesOverLegs },
    ],
    path.join(ROOT, 'tools', 'tmp', `diag_shoe_${tag}_8x.png`)
  );
}

/* 附：原始鞋部件（缩放后）与锚点，8x */
const slab = built.rig.layers;
const raw = (layer, zoom) => {
  const im = layer.img;
  return im.resize(im.width * zoom, im.height * zoom, 'nearest');
};
const shoePanels = ['l', 'r'].map((side) => ({ name: 'S', img: raw(slab[`shoe_${side}`], 6) }));
pack(shoePanels, path.join(ROOT, 'tools', 'tmp', 'diag_shoe_parts_6x.png'));
console.log('shoe pivots:', 'l=' + JSON.stringify(slab.shoe_l.pivot), 'r=' + JSON.stringify(slab.shoe_r.pivot));
console.log('shoe sizes:', 'l=' + slab.shoe_l.img.width + 'x' + slab.shoe_l.img.height, 'r=' + slab.shoe_r.img.width + 'x' + slab.shoe_r.img.height);
console.log('ankle_dy =', built.rig.anchors.ankle_dy.toFixed(3), '| cell ground_y =', cfg.cell.ground_y, '| crop =', JSON.stringify(cfg.cell.crop));
