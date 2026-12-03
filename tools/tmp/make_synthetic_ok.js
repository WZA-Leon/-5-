'use strict';
/**
 * make_synthetic_ok.js —— 生成一张“理论合规”的合成 sheet，用来给 verify_hero_sheet.js 做正样本对照。
 *
 * 目的：证明验收闸门不是“永远 FAIL”的死闸门——一张真正 4 像素化、调色板小、无半透明、
 * 脚底落在 452 下沿、左右行镜像的图，必须能判 PASS。
 *
 * 关键几何：4 像素块对齐时，块行 r 覆盖 y=[4r, 4r+3]，所以脚底像素行 footY 只能取 4k+3。
 * 要让“脚底下沿 = 452”（即需求里的 y=452 地线），末块行必须是 r=112 → footY=451。
 * 这就是像素化图与旧抗锯齿图（footY=452）的差别所在。
 *
 * 只写 tools/tmp/ 下的文件，不碰 assets/。
 */

const path = require('node:path');
const { Image, writeImage } = require('../lib');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(__dirname, 'synthetic_ok.png');

const CELL_W = 320;
const CELL_H = 460;
const COLS = 17;
const ROWS = 2;
const B = 4; // 块尺度

/* 6 种不透明色 + 透明 = 颜色数远低于 48 */
const C = {
  outline: [16, 16, 20],
  hair: [46, 32, 40],
  skin: [240, 200, 170],
  shirt: [70, 120, 220],
  pants: [40, 44, 60],
  boot: [28, 28, 32],
};

const sheet = new Image(COLS * CELL_W, ROWS * CELL_H);

/** 在 sheet 的格内画一块矩形（坐标为“块坐标”，自动展开到 4x4 像素） */
function blockRect(row, col, bx0, bx1, by0, by1, rgb) {
  const px = col * CELL_W;
  const py = row * CELL_H;
  const [r, g, b] = rgb;
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const x0 = bx * B;
      const y0 = by * B;
      for (let dy = 0; dy < B; dy++) {
        for (let dx = 0; dx < B; dx++) {
          const x = px + x0 + dx;
          const y = py + y0 + dy;
          if (x < 0 || y < 0 || x >= sheet.width || y >= sheet.height) continue;
          const i = (y * sheet.width + x) * 4;
          sheet.data[i] = r;
          sheet.data[i + 1] = g;
          sheet.data[i + 2] = b;
          sheet.data[i + 3] = 255;
        }
      }
    }
  }
}

/** 带深色描边的部件：先画外扩 1 块的描边，再画本体 */
function part(row, col, bx0, bx1, by0, by1, rgb) {
  blockRect(row, col, bx0 - 1, bx1 + 1, by0 - 1, by1 + 1, C.outline);
  blockRect(row, col, bx0, bx1, by0, by1, rgb);
}

/** 某帧的人形姿势；phase ∈ [0,1) 控制四肢摆动 */
function pose(row, col, phase, k) {
  const sway = Math.round(3 * Math.sin(2 * Math.PI * phase)); // -3..3
  const counter = -sway;

  // 腿（左右交替前后摆），末块行固定 112 → footY=451、下沿=452
  part(row, col, 32 + sway, 37 + sway, 66, 111, C.pants);
  part(row, col, 42 + counter, 47 + counter, 66, 111, C.pants);
  // 靴子压在最后一块行上，保证每一帧脚底都齐平
  blockRect(row, col, 31 + sway, 38 + sway, 110, 112, C.boot);
  blockRect(row, col, 41 + counter, 48 + counter, 110, 112, C.boot);

  // 躯干
  part(row, col, 31, 48, 21, 65, C.shirt);
  // 手臂（与腿反相摆；内缘固定压进躯干，避免摆到极限时脱开成独立连通域）
  part(row, col, 26 + counter, 32 + counter, 25, 52, C.shirt);
  part(row, col, 47 + sway, 53 + sway, 25, 52, C.shirt);

  // 头 + 头发（头顶固定在第 6 块行，保证 bbox y0 不抖）
  part(row, col, 33, 46, 7, 19, C.skin);
  blockRect(row, col, 32, 47, 6, 10, C.hair);

  /* 每帧一个“标记块”（描边色，落在头部内部），保证 col1..16 两两不同——
     没有它的话腿相位左右对称会产生重复帧（这正是真图上被抓到的缺陷）。 */
  if (k >= 1) {
    const mk = k - 1;
    const mx = 34 + (mk % 7);
    const my = 8 + Math.floor(mk / 7);
    blockRect(row, col, mx, mx, my, my, C.outline);
  }
}

/* row0 画出来，row1 用逐格水平翻转做严格镜像 */
for (let col = 0; col < COLS; col++) {
  const phase = col === 0 ? 0 : (col - 1) / 16;
  pose(0, col, phase, col);
}

for (let col = 0; col < COLS; col++) {
  const cell = sheet.crop(col * CELL_W, 0, CELL_W, CELL_H).flipH();
  sheet.copyInto(cell, col * CELL_W, CELL_H);
}

writeImage(OUT, sheet);
console.log(`合成正样本已写入: ${path.relative(ROOT, OUT)}  ${sheet.width}x${sheet.height}`);
console.log(`  块尺度=${B}px  末块行=112 -> footY=451 / 下沿=452  颜色=${Object.keys(C).length + 1}(含透明)`);