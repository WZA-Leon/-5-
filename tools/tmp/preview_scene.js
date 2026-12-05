'use strict';
/* 临时场景预览：按 map-game 的消费方式（base 层 1:1 平铺 + 装饰层透明叠加）
   拼出「走廊」与「操场」两张 480×272 逻辑画面，再整数倍放大检查可读性。
   用法: node tools/tmp/preview_scene.js [scale] */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readImage, writeImage, Image } = require('../lib');

const scale = Number(process.argv[2] || 2);
const TILE = 16;
const atlas = readImage(path.join(ROOT, 'assets', 'tiles', 'atlas.png'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'tiles', 'atlas.json'), 'utf8'));

/** 取单个瓦片 */
function tile(name) {
  const pos = meta.tiles[name];
  if (!pos) throw new Error(`no tile ${name}`);
  return atlas.crop(pos[0] * TILE, pos[1] * TILE, TILE, TILE);
}

const cache = new Map();
function get(name) {
  if (!cache.has(name)) cache.set(name, tile(name));
  return cache.get(name);
}

/** base 层：不透明 1:1 平铺 */
function base(img, name, col, row) {
  img.copyInto(get(name), col * TILE, row * TILE);
}

/** 装饰层：只画 alpha>0 的像素 */
function decor(img, name, col, row) {
  const src = get(name);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      if (src.data[(y * TILE + x) * 4 + 3] === 0) continue;
      const tx = col * TILE + x;
      const ty = row * TILE + y;
      if (tx < 0 || ty < 0 || tx >= img.width || ty >= img.height) continue;
      const d = (ty * img.width + tx) * 4;
      const s = (y * TILE + x) * 4;
      img.data[d] = src.data[s];
      img.data[d + 1] = src.data[s + 1];
      img.data[d + 2] = src.data[s + 2];
      img.data[d + 3] = 255;
    }
  }
}

function zoom(img, s) {
  return img.resize(img.width * s, img.height * s, 'nearest');
}

function out(name, img) {
  const file = path.join(ROOT, 'tools', 'tmp', name);
  writeImage(file, img);
  console.log(`wrote ${path.relative(ROOT, file)} ${img.width}x${img.height}`);
}

/* ------------------------------------------------------------- 走廊场景 --- */
const W = 30;
const H = 17;
const corridor = new Image(W * TILE, H * TILE);
for (let c = 0; c < W; c++) {
  base(corridor, 'ceiling', c, 0);
  base(corridor, 'wall_top', c, 1);
  for (let r = 2; r <= 12; r++) base(corridor, 'wall', c, r);
  for (let r = 13; r <= 16; r++) base(corridor, r === 13 && c === 12 ? 'floor_seam' : 'floor_a', c, r);
}
// 窗（连续 3 格形成宽窗；窗洞后先画天空，模拟渲染层的透明窗洞用法）
for (const c of [2, 3, 4]) {
  base(corridor, 'sky', c, 4);
  decor(corridor, 'window', c, 4);
}
// 黑板 / 公告栏 / 挂钟
decor(corridor, 'blackboard', 7, 4);
decor(corridor, 'bulletin', 10, 4);
decor(corridor, 'clock', 12, 3);
// 储物柜（2×2）
for (const c of [14, 15]) for (const r of [3, 4]) decor(corridor, 'locker', c, r);
// 开关 / 消防栓
decor(corridor, 'switch_on', 9, 6);
decor(corridor, 'switch_off', 9, 7);
decor(corridor, 'hydrant', 12, 6);
// 门（教室）
decor(corridor, 'door_closed', 17, 12);
decor(corridor, 'door_open', 18, 12);
// 课桌 / 椅子 / 盆栽
decor(corridor, 'desk', 20, 12);
decor(corridor, 'chair', 21, 12);
decor(corridor, 'desk', 22, 12);
decor(corridor, 'chair', 23, 12);
decor(corridor, 'plant', 24, 12);
// 楼梯 / 走廊尽头
decor(corridor, 'stair_up', 26, 12);
decor(corridor, 'corridor_end', 28, 12);

/* ------------------------------------------------------------- 操场场景 --- */
const yard = new Image(W * TILE, H * TILE);
for (let c = 0; c < W; c++) {
  for (let r = 0; r <= 8; r++) base(yard, 'sky', c, r);
  for (let r = 9; r <= 12; r++) base(yard, 'grass', c, r);
  for (let r = 13; r <= 16; r++) base(yard, 'track_lane', c, r);
  base(yard, 'track_line_h', c, 15);
  base(yard, 'track_line_v', 8, 13);
  base(yard, 'track_line_v', 8, 14);
}
// 太阳
decor(yard, 'sun', 25, 2);
// 围墙（横贯地平线，tile 水平 1:1 平铺）
for (let c = 0; c < W; c++) decor(yard, 'fence', c, 8);
// 看台（横向 + 纵向平铺）
for (let c = 1; c <= 5; c++) decor(yard, 'bleacher', c, 7);
for (let c = 1; c <= 5; c++) decor(yard, 'bleacher', c, 8);
// 篮球架：篮板 + 篮圈 + 立柱叠放
decor(yard, 'hoop_backboard', 21, 2);
decor(yard, 'hoop_rim', 21, 3);
for (let r = 4; r <= 8; r++) decor(yard, 'hoop_pole', 21, r);
// 单杠：两根支架 + 横杆
for (let r = 5; r <= 8; r++) {
  decor(yard, 'bar_frame', 24, r);
  decor(yard, 'bar_frame', 27, r);
}
for (let c = 25; c <= 26; c++) decor(yard, 'bar_horizontal', c, 5);
// 器材室门
decor(yard, 'equip_door', 11, 8);

/* ------------------------------------------------------------- 输出 --- */
out(`scene_corridor_${scale}x.png`, zoom(corridor, scale));
out(`scene_yard_${scale}x.png`, zoom(yard, scale));
out(`scene_corridor_${scale}x_crop.png`, zoom(corridor.crop(0, 32, 20 * TILE, 12 * TILE), scale * 2));
out(`scene_yard_${scale}x_crop.png`, zoom(yard.crop(0, 16, 20 * TILE, 12 * TILE), scale * 2));
