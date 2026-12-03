'use strict';
/**
 * fin_qa_crops.js —— 终验用独立裁图（QA 自己裁，不复用他人产物）。
 * 只写 tools/tmp/fin_qa_*.png，不碰 assets。
 *
 * 输出：
 *   fin_qa_r0c3.png … fin_qa_r0c7.png   row0 摆动帧单格 4x（1280x1840）
 *   fin_qa_r1c3.png … fin_qa_r1c7.png   row1 同上（核对镜像）
 *   fin_qa_row0_all17.png               row0 全 17 格 1/3 缩略（1813x307）
 */

const fs = require('node:fs');
const path = require('node:path');
const { readImage, writeImage, hstack } = require('../lib');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'assets', 'hero.png');
const OUT = __dirname;

const CW = 320;
const CH = 460;

const sheet = readImage(SRC);

function save(name, img) {
  const p = path.join(OUT, name);
  writeImage(p, img);
  console.log(`${name}  ${img.width}x${img.height}  ${fs.statSync(p).size}B`);
}

/* 1) 摆动帧单格 4x —— r0c3..c7 与 r1c3..c7 */
for (const row of [0, 1]) {
  for (let col = 3; col <= 7; col++) {
    const cell = sheet.crop(col * CW, row * CH, CW, CH);
    save(`fin_qa_r${row}c${col}.png`, cell.resize(CW * 4, CH * 4, 'nearest'));
  }
}

/* 2) row0 全 17 格 1/3 缩略（整行节奏） */
{
  const strip = sheet.crop(0, 0, sheet.width, CH);
  const w = Math.round(strip.width / 3);
  const h = Math.round(CH / 3);
  save('fin_qa_row0_all17.png', strip.resize(w, h, 'nearest'));
}

console.log(`\n源: ${path.relative(ROOT, SRC)} ${sheet.width}x${sheet.height}  ${fs.statSync(SRC).size}B`);
