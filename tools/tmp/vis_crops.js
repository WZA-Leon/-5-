'use strict';
/**
 * vis_crops.js —— 目视检查用裁切/放大产物（只写 tools/tmp/vis_*.png，不动 assets）。
 *
 * 全部用 nearest 放大，保证 4x4 像素块的台阶不被插值糊掉。
 * 输出：
 *   vis_r{0,1}c{0,1,4,8,12}.png   单格 3x（960x1380）
 *   vis_row0_cells.png / vis_row1_cells.png  5 格 2x 拼条（用于对照镜像与整体姿态）
 *   vis_knee_r0c4.png   row0c4 膝/小腿 x60..200 y250..452 的 4x（560x812）
 *   vis_shoe_r0c4.png   row0c4 双脚 x100..220 y380..452 的 4x（480x288）
 *   vis_thumb.png       全表 1/4 nearest（1360x230，1 像素 = 1 个 4x4 块）
 *   vis_16frames.png    row0 col1..16 走路帧 0.5x 接触表（8 列 x 2 行，1280x460）
 */

const fs = require('node:fs');
const path = require('node:path');
const { Image, readImage, writeImage, hstack, vstack } = require('../lib');

const ROOT = path.resolve(__dirname, '..', '..');
/* 支持 argv: node vis_crops.js <源png> <文件名前缀>
   默认 assets/hero.png；引冻结交付版用 tools/tmp/pass_hero.png */
const SRC = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'assets', 'hero.png');
const PREFIX = process.argv[3] || 'vis_';
const OUT_DIR = __dirname;

const CW = 320;
const CH = 460;
const COLS = 17;
const ROWS = 2;

const sheet = readImage(SRC);

/** 取格 */
function cell(row, col) {
  return sheet.crop(col * CW, row * CH, CW, CH);
}

/** 最近邻放大 */
function zoom(img, k) {
  return img.resize(Math.round(img.width * k), Math.round(img.height * k), 'nearest');
}

function save(name, img) {
  const p = path.join(OUT_DIR, PREFIX + name);
  writeImage(p, img);
  console.log(`${PREFIX}${name}  ${img.width}x${img.height}  ${fs.statSync(p).size}B`);
  return p;
}

/* a/b) 单格 3x —— row0 与 row1 同列各一张 */
const pickCols = [0, 1, 4, 8, 12];
for (const row of [0, 1]) {
  for (const col of pickCols) {
    save(`vis_r${row}c${String(col).padStart(2, '0')}.png`, zoom(cell(row, col), 3));
  }
}

/* 5 格拼条 2x：row0 与 row1 并排看镜像 */
for (const row of [0, 1]) {
  const parts = pickCols.map((col) => zoom(cell(row, col), 2));
  save(`vis_row${row}_cells.png`, hstack(parts));
}

/* c) 膝/小腿区域 4x：row0 col4 */
{
  const base = cell(0, 4);
  const region = base.crop(60, 250, 200 - 60, 452 - 250);
  save('vis_knee_r0c4.png', zoom(region, 4));
}

/* 双脚区域 4x：看鞋是否脱开/穿模 */
{
  const base = cell(0, 4);
  const region = base.crop(100, 380, 220 - 100, 452 - 380);
  save('vis_shoe_r0c4.png', zoom(region, 4));
}

/* d) 全表缩略图：5440/4=1360、920/4=230，正好 1 像素 = 1 个 4x4 块 */
save('vis_thumb.png', sheet.resize(1360, 230, 'nearest'));

/* 走路 16 帧接触表：row0 col1..16，0.5x，8 列 2 行 */
{
  const halves = [1, 9].map((start) => {
    const parts = [];
    for (let i = 0; i < 8; i++) parts.push(zoom(cell(0, start + i), 0.5));
    return hstack(parts);
  });
  save('vis_16frames.png', vstack(halves));
}

console.log(`\n源: ${path.relative(ROOT, SRC)} ${sheet.width}x${sheet.height}`);
