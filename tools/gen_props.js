'use strict';
/* ==========================================================================
   生成固定尺寸场景道具精灵图集（零依赖，纯 Node + tools/lib）

   产物：
     assets/props/atlas.png   无间距排布的透明背景精灵
     assets/props/atlas.json  { "sprites": { "<name>": [x,y,w,h] } }

   风格：与场景瓦片一致——4px 块、1px ink 描边、低饱和校园色；硬 alpha。
   确定性：无 Math.random / Date，全部手工像素；同一 Node 版本连跑两次字节级一致。

   用法:
     node tools/gen_props.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { Image } = require('./lib/image');
const { writeImage } = require('./lib/io');
const { ROOT } = require('./lib/paths');

const OUT_DIR = path.join(ROOT, 'assets', 'props');

/* --------------------------------------------------------------- 调色板 --- */
/* 与 assets/tiles/atlas.png 同一套校园低饱和色；≤48 色，生成时断言 */
const PALETTE = [
  ['ink', '#151a24'],
  ['ink_soft', '#2b3240'],
  ['cream_l', '#f1e9d4'],
  ['cream', '#e6dcc0'],
  ['cream_d', '#d3c5a3'],
  ['cream_dd', '#b6a681'],
  ['wood_hi', '#e9c68d'],
  ['wood_l', '#d6a568'],
  ['wood', '#bd874c'],
  ['wood_m', '#a3713a'],
  ['wood_d', '#86582c'],
  ['wood_dd', '#67411f'],
  ['metal_l', '#c6ccd5'],
  ['metal', '#9aa3b0'],
  ['metal_d', '#717a89'],
  ['steel_d', '#4e5664'],
  ['locker_l', '#92a6c0'],
  ['locker', '#7890ad'],
  ['locker_d', '#5a708c'],
  ['board_l', '#33506a'],
  ['board', '#22374a'],
  ['board_d', '#17293a'],
  ['chalk', '#e9e5d4'],
  ['chalk_d', '#b9b49f'],
  ['red', '#b34a44'],
  ['red_d', '#8a3533'],
  ['yellow', '#e8c05c'],
  ['orange', '#e08a3c'],
  ['orange_d', '#b96a26'],
  ['grass_l', '#8fc461'],
  ['grass', '#6da44c'],
  ['grass_d', '#4f7f37'],
  ['grass_dd', '#3a5f2a'],
  ['track_l', '#c26b53'],
  ['track', '#b05a44'],
  ['track_d', '#8e4331'],
  ['tile_l', '#d2d6d9'],
  ['tile', '#b8bec3'],
  ['tile_d', '#979ea5'],
  ['grn_l', '#3f6150'],
  ['grn', '#2f4a3c'],
  ['grn_d', '#22372c'],
];

const C = new Proxy(Object.create(null), {
  get(target, key) {
    if (!(key in target)) throw new Error(`未知道具调色板颜色：${String(key)}`);
    return target[key];
  },
});
PALETTE.forEach(([name], i) => {
  C[name] = i;
});
if (PALETTE.length > 48) throw new Error(`调色板超限：${PALETTE.length} > 48`);
const PALETTE_HEX = PALETTE.map(([, hex]) => hex.toLowerCase());
const PALETTE_RGB = PALETTE_HEX.map((hex) => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]);

const EMPTY = -1;

/* ------------------------------------------------------------ 绘制工具 --- */
class Surface {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Int16Array(w * h).fill(EMPTY);
  }
  set(x, y, c) {
    x |= 0;
    y |= 0;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.px[y * this.w + x] = c;
  }
  get(x, y) {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? EMPTY : this.px[y * this.w + x];
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  hline(x0, x1, y, c) {
    for (let x = x0; x <= x1; x++) this.set(x, y, c);
  }
  vline(x, y0, y1, c) {
    for (let y = y0; y <= y1; y++) this.set(x, y, c);
  }
  box(x, y, w, h, c) {
    this.hline(x, x + w - 1, y, c);
    this.hline(x, x + w - 1, y + h - 1, c);
    this.vline(x, y, y + h - 1, c);
    this.vline(x + w - 1, y, y + h - 1, c);
  }
  clear(x, y, w, h) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, EMPTY);
  }
}

function ring(s, x, y, w, h, t, c) {
  for (let k = 0; k < t; k++) {
    s.hline(x + k, x + w - 1 - k, y + k, c);
    s.hline(x + k, x + w - 1 - k, y + h - 1 - k, c);
    s.vline(x + k, y + k, y + h - 1 - k, c);
    s.vline(x + w - 1 - k, y + k, y + h - 1 - k, c);
  }
}

/** 给透明像素描 1px ink 边（精灵外轮廓） */
function addOutline(s, c = C.ink) {
  const src = s.px.slice();
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const i = y * s.w + x;
      if (src[i] !== EMPTY) continue;
      const near =
        (x > 0 && src[i - 1] >= 0) ||
        (x < s.w - 1 && src[i + 1] >= 0) ||
        (y > 0 && src[i - s.w] >= 0) ||
        (y < s.h - 1 && src[i + s.w] >= 0);
      if (near) s.px[i] = c;
    }
  }
}

/** 在矩形洞外圈画 1px ink 框，再把洞内清空（窗格用） */
function punchHole(s, x, y, w, h) {
  s.box(x - 1, y - 1, w + 2, h + 2, C.ink);
  s.clear(x, y, w, h);
}

/** 粗线段（指针等）：按到线段距离填充 */
function thickLine(s, x0, y0, x1, y1, c, r = 1) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const len2 = vx * vx + vy * vy || 1;
  const rr = r * r;
  for (let y = Math.min(y0, y1) - r; y <= Math.max(y0, y1) + r; y++) {
    for (let x = Math.min(x0, x1) - r; x <= Math.max(x0, x1) + r; x++) {
      let t = ((x - x0) * vx + (y - y0) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const dx = x - (x0 + t * vx);
      const dy = y - (y0 + t * vy);
      if (dx * dx + dy * dy <= rr + 0.4) s.set(x, y, c);
    }
  }
}

/* ---------------------------------------------------------- 精灵绘制 --- */

/** 教室门（关）：木门框 + 上部玻璃 + 空白门牌 + 金属把手 + 踢脚板 */
function paintDoorClosed(s) {
  // 门框（米黄墙内衬）
  s.rect(2, 0, 44, 72, C.cream_dd);
  s.vline(2, 0, 71, C.cream_d);
  // 门板
  s.rect(6, 4, 36, 68, C.wood_m);
  s.rect(6, 4, 4, 68, C.wood_l);
  s.rect(38, 4, 4, 68, C.wood_d);
  s.hline(6, 41, 4, C.wood_hi);
  // 上部玻璃（暗色室内）
  s.rect(10, 12, 28, 24, C.wood_d);
  s.rect(12, 14, 24, 20, C.board_d);
  s.hline(12, 35, 14, C.board_l);
  s.hline(12, 35, 15, C.board);
  s.set(14, 16, C.chalk_d);
  s.set(15, 16, C.chalk_d);
  // 门牌（空白，运行时叠加文字）
  s.rect(12, 40, 16, 8, C.chalk);
  s.hline(12, 27, 40, C.chalk_d);
  // 中/下门板凹槽
  s.rect(10, 52, 14, 20, C.wood_d);
  s.rect(11, 53, 12, 18, C.wood_m);
  s.rect(24, 52, 14, 20, C.wood_d);
  s.rect(25, 53, 12, 18, C.wood_m);
  // 金属把手
  s.rect(33, 38, 6, 4, C.metal_l);
  s.rect(33, 42, 6, 4, C.metal_d);
  s.set(34, 38, C.metal);
  // 踢脚板
  s.rect(8, 62, 32, 8, C.metal_d);
  s.hline(8, 39, 62, C.metal_l);
  s.hline(8, 39, 69, C.metal);
  addOutline(s);
}

/** 教室门（开）：门框 + 深色室内 + 打开的木门扇 */
function paintDoorOpen(s) {
  s.rect(2, 0, 44, 72, C.cream_dd);
  s.vline(2, 0, 71, C.cream_d);
  // 门洞内部（深色室内，越往里越暗）
  s.rect(14, 4, 28, 68, C.ink_soft);
  s.rect(14, 8, 28, 22, C.board_d);
  s.rect(14, 34, 28, 16, C.ink_soft);
  s.rect(36, 8, 6, 50, C.board_d);
  // 门洞里透出的木地板 + 门槛
  s.rect(14, 58, 28, 10, C.wood_d);
  s.hline(14, 41, 58, C.wood_m);
  s.hline(14, 41, 60, C.wood);
  s.rect(6, 68, 36, 4, C.metal_d);
  s.hline(6, 41, 68, C.metal);
  // 打开的木门扇（侧立，可见厚度）
  s.rect(6, 4, 8, 68, C.wood_m);
  s.vline(6, 4, 71, C.wood_l);
  s.vline(13, 4, 71, C.wood_d);
  s.vline(14, 4, 71, C.ink); // 门扇与室内的分界
  s.hline(6, 13, 24, C.wood_d);
  s.hline(6, 13, 48, C.wood_d);
  // 门扇上的把手
  s.rect(9, 37, 4, 4, C.metal_l);
  s.set(9, 37, C.metal);
  // 门框内侧阴影
  s.vline(41, 4, 71, C.cream_dd);
  s.hline(6, 41, 4, C.cream_dd);
  addOutline(s);
}

/** 宽窗：木框 + 4 块透明窗格（后面透出天空） */
function paintWindowWide(s) {
  // 外墙内衬 + 窗台
  s.rect(0, 0, 64, 48, C.cream_dd);
  ring(s, 0, 0, 64, 48, 1, C.ink);
  s.rect(1, 1, 62, 46, C.cream_l);
  s.hline(1, 62, 2, C.cream);
  // 木框
  s.rect(4, 4, 56, 40, C.wood_m);
  s.hline(4, 59, 4, C.wood_l);
  s.vline(4, 4, 43, C.wood_l);
  s.hline(4, 59, 43, C.wood_d);
  s.vline(59, 4, 43, C.wood_d);
  // 竖中挺（6px：ink+4 木+ink）与横中挺
  s.rect(28, 4, 8, 40, C.wood_m);
  s.hline(28, 35, 4, C.wood_l);
  s.vline(28, 4, 43, C.wood_l);
  s.vline(35, 4, 43, C.wood_d);
  s.rect(4, 20, 56, 8, C.wood_m);
  s.hline(4, 59, 20, C.wood_l);
  s.hline(4, 59, 27, C.wood_d);
  // 窗格：透明洞 + 外圈 ink
  const panes = [
    [8, 8, 20, 12],
    [36, 8, 20, 12],
    [8, 28, 20, 12],
    [36, 28, 20, 12],
  ];
  for (const [x, y, w, h] of panes) punchHole(s, x, y, w, h);
  // 窗台阴影 + 高光
  s.hline(0, 63, 46, C.cream_d);
  s.hline(0, 63, 47, C.cream_dd);
  addOutline(s);
}

/** 走廊尽头：双开防火门 + EXIT 标识（透明背景，叠在墙上） */
function paintCorridorEnd(s) {
  // EXIT 绿色标牌
  s.rect(22, 0, 20, 8, C.grn);
  s.box(22, 0, 20, 8, C.ink);
  s.rect(23, 1, 18, 6, C.grn);
  s.hline(23, 40, 1, C.grn_l);
  // 标牌上的门形+箭头（粉笔）
  s.rect(27, 2, 4, 4, C.chalk);
  s.set(31, 3, C.chalk);
  s.set(32, 4, C.chalk);
  s.set(31, 5, C.chalk);
  s.rect(35, 3, 3, 1, C.chalk);
  // 门框
  s.rect(4, 8, 56, 40, C.metal_d);
  s.box(4, 8, 56, 40, C.ink);
  // 双门板
  s.rect(6, 10, 25, 38, C.steel_d);
  s.rect(33, 10, 25, 38, C.steel_d);
  s.vline(31, 8, 47, C.ink);
  // 门板竖向明暗
  s.vline(6, 10, 47, C.metal);
  s.vline(30, 10, 47, C.metal_d);
  s.vline(34, 10, 47, C.metal_d);
  s.vline(57, 10, 47, C.metal);
  // 观察窗
  s.rect(10, 14, 10, 10, C.chalk);
  s.box(10, 14, 10, 10, C.ink);
  s.hline(10, 19, 14, C.chalk_d);
  s.rect(44, 14, 10, 10, C.chalk);
  s.box(44, 14, 10, 10, C.ink);
  s.hline(44, 53, 14, C.chalk_d);
  // 推杆
  s.rect(9, 30, 19, 4, C.metal_l);
  s.rect(36, 30, 19, 4, C.metal_l);
  // 底部踢脚 / 门槛
  s.rect(6, 42, 25, 4, C.metal_d);
  s.rect(33, 42, 25, 4, C.metal_d);
  s.hline(4, 59, 47, C.ink);
  addOutline(s);
}

/** 楼梯（上行；台阶本体，文字/箭头由 Unifont 叠加） */
function paintStair(s, dir) {
  // 4 级台阶：rise 16、run 12；向右上行（dir=1）
  const steps = 4;
  const run = 12;
  const rise = 16;
  for (let i = 0; i < steps; i++) {
    const x0 = dir > 0 ? i * run : (steps - 1 - i) * run;
    const top = 64 - rise * (i + 1);
    // 台阶实体
    s.rect(x0, top, run, 64 - top, C.wood_m);
    // 踏面（4px）
    s.hline(x0, x0 + run - 1, top, C.wood_l);
    s.hline(x0, x0 + run - 1, top + 1, C.wood_hi);
    s.hline(x0, x0 + run - 1, top + 2, C.wood);
    s.hline(x0, x0 + run - 1, top + 3, C.wood_d);
    // 踢面（竖板）
    const rx = dir > 0 ? x0 : x0 + run - 1;
    s.vline(rx, top + 1, 63, C.wood_d);
    s.vline(rx + (dir > 0 ? 1 : -1), top + 1, 63, C.wood);
    // 防滑条（踏面前缘，4px 黄）
    s.rect(dir > 0 ? x0 : x0 + run - 4, top, 4, 4, C.yellow);
  }
  addOutline(s);
}

/** 篮球架整体：篮板 + 篮筐 + 立柱 + 底座 */
function paintHoop(s) {
  // 立柱 + 底座（先画，篮板/篮筐叠在前面）
  s.rect(21, 26, 6, 50, C.metal);
  s.vline(21, 26, 75, C.metal_l);
  s.vline(26, 26, 75, C.metal_d);
  s.rect(10, 72, 28, 8, C.metal_d);
  s.hline(10, 37, 72, C.metal_l);
  s.hline(10, 37, 79, C.ink);
  s.set(14, 74, C.metal);
  s.set(33, 74, C.metal);
  // 篮板
  s.rect(2, 2, 44, 26, C.chalk);
  s.hline(2, 45, 26, C.chalk_d);
  s.vline(45, 2, 26, C.chalk_d);
  s.box(2, 2, 44, 26, C.ink);
  // 红色瞄准框
  s.box(16, 8, 16, 14, C.red);
  s.box(17, 9, 14, 12, C.chalk);
  s.box(16, 8, 16, 14, C.red);
  // 篮板下沿支架
  s.rect(18, 28, 12, 4, C.metal_d);
  // 篮圈（橙）
  s.rect(12, 30, 24, 6, C.orange);
  s.hline(12, 35, 30, C.orange_d);
  s.hline(12, 35, 35, C.ink);
  s.vline(12, 30, 35, C.ink);
  s.vline(35, 30, 35, C.ink);
  // 网（粉笔线）
  for (const [x0, y0, x1, y1] of [
    [15, 36, 18, 46],
    [20, 36, 20, 46],
    [24, 36, 22, 46],
    [29, 36, 26, 46],
    [33, 36, 30, 46],
  ]) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const n = Math.max(Math.abs(dx), Math.abs(dy));
    for (let k = 0; k <= n; k++) {
      s.set(Math.round(x0 + (dx * k) / n), Math.round(y0 + (dy * k) / n), C.chalk_d);
    }
  }
  s.hline(18, 30, 46, C.chalk_d);
  addOutline(s);
}

/** 单杠整体：两根立柱 + 横杠 + 底脚 */
function paintBars(s) {
  // 立柱
  s.rect(4, 6, 6, 38, C.metal_d);
  s.vline(4, 6, 43, C.metal_l);
  s.vline(8, 6, 43, C.metal);
  s.rect(38, 6, 6, 38, C.metal_d);
  s.vline(38, 6, 43, C.metal_l);
  s.vline(42, 6, 43, C.metal);
  // 横杠
  s.rect(4, 6, 40, 6, C.metal);
  s.hline(4, 43, 6, C.metal_l);
  s.hline(4, 43, 7, C.metal_l);
  s.hline(4, 43, 11, C.metal_d);
  // 底脚
  s.rect(2, 42, 14, 6, C.metal_d);
  s.hline(2, 15, 42, C.metal_l);
  s.rect(32, 42, 14, 6, C.metal_d);
  s.hline(32, 45, 42, C.metal_l);
  s.hline(2, 45, 47, C.ink);
  // 立柱描边
  s.vline(3, 6, 43, C.ink);
  s.vline(10, 6, 43, C.ink);
  s.vline(37, 6, 43, C.ink);
  s.vline(44, 6, 43, C.ink);
  addOutline(s);
}

/** 器材室门：混凝土框 + 金属门 + 观察窗 + 警示条 */
function paintEquipDoor(s) {
  // 混凝土框
  s.rect(2, 2, 44, 70, C.tile_d);
  s.rect(4, 2, 40, 68, C.tile);
  // 金属门
  s.rect(6, 6, 36, 66, C.steel_d);
  s.box(6, 6, 36, 66, C.ink);
  s.vline(7, 7, 71, C.metal_d);
  s.vline(40, 7, 71, C.metal_d);
  s.vline(9, 8, 71, C.metal);
  // 观察窗
  s.rect(12, 12, 24, 14, C.chalk);
  s.box(12, 12, 24, 14, C.ink);
  s.hline(12, 35, 12, C.chalk_d);
  s.hline(12, 35, 13, C.chalk_d);
  s.rect(14, 14, 4, 2, C.chalk);
  // 空白门牌
  s.rect(12, 32, 14, 8, C.chalk);
  s.box(12, 32, 14, 8, C.chalk_d);
  // 把手
  s.rect(35, 42, 4, 12, C.metal_l);
  s.vline(35, 42, 53, C.metal);
  s.set(35, 42, C.metal_d);
  // 警示条（黄黑）
  s.rect(8, 58, 32, 8, C.yellow);
  for (let x = 8; x < 40; x += 8) {
    s.rect(x, 58, 4, 8, C.ink);
  }
  addOutline(s);
}

/** 盆栽：花盆 + 绿植 */
function paintPlanter(s) {
  // 花盆（陶土）
  s.rect(4, 22, 16, 10, C.track_l);
  s.vline(4, 22, 31, C.track);
  s.hline(4, 19, 31, C.track_d);
  s.rect(3, 20, 18, 4, C.track_d);
  s.hline(3, 20, 20, C.track_l);
  // 枝叶（4px 块）
  s.vline(11, 10, 21, C.grass_d);
  s.rect(5, 10, 6, 6, C.grass);
  s.rect(13, 8, 6, 6, C.grass_d);
  s.rect(8, 4, 8, 6, C.grass_l);
  s.rect(4, 14, 6, 4, C.grass_d);
  s.rect(14, 14, 6, 4, C.grass);
  s.rect(9, 2, 6, 4, C.grass_l);
  s.rect(5, 6, 4, 4, C.grass);
  s.set(4, 12, C.grass_dd);
  addOutline(s);
}

/** 储物柜：灰蓝单门 + 通风槽 + 把手 */
function paintLocker(s) {
  s.rect(1, 1, 22, 39, C.locker);
  s.box(1, 1, 22, 39, C.ink);
  s.vline(2, 2, 38, C.locker_l);
  s.hline(2, 21, 2, C.locker_l);
  s.vline(21, 2, 38, C.locker_d);
  s.hline(2, 21, 38, C.locker_d);
  // 通风槽
  for (let i = 0; i < 3; i++) {
    s.hline(5, 17, 5 + i * 3, C.locker_d);
    s.hline(5, 17, 6 + i * 3, C.locker_l);
  }
  // 号码牌（空白）
  s.rect(5, 16, 7, 5, C.chalk);
  s.box(5, 16, 7, 5, C.chalk_d);
  // 把手 + 锁孔
  s.rect(17, 24, 3, 6, C.metal_l);
  s.vline(17, 24, 29, C.metal);
  s.set(18, 26, C.ink_soft);
  // 铰链
  s.rect(2, 8, 2, 2, C.metal_d);
  s.rect(2, 20, 2, 2, C.metal_d);
  s.rect(2, 32, 2, 2, C.metal_d);
  addOutline(s);
}

/** 挂钟表盘（固定指针 10:10） */
function paintClockFace(s) {
  const cx = 11;
  const cy = 11;
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > 121) continue; // r≈11
      if (d2 > 100) s.set(x, y, C.ink); // 外描边
      else if (d2 > 72) s.set(x, y, C.metal_d); // 金属圈
      else if (d2 > 60) s.set(x, y, C.metal_l); // 圈内高光
      else s.set(x, y, C.chalk); // 表盘
    }
  }
  // 12/3/6/9 刻度（2px，落在表盘内）
  for (const [x, y] of [
    [10, 4],
    [11, 4],
    [18, 10],
    [18, 11],
    [10, 18],
    [11, 18],
    [4, 10],
    [4, 11],
  ]) {
    s.set(x, y, C.metal_d);
  }
  // 指针（2px 粗，10:10）
  thickLine(s, cx, cy, 6, 6, C.ink_soft, 0.6);
  thickLine(s, cx, cy, 17, 6, C.ink_soft, 0.6);
  s.rect(9, 9, 5, 5, C.red);
  s.set(10, 10, C.red_d);
  addOutline(s);
}

/** 灯开关面板（on/off） */
function paintSwitchPlate(s, on) {
  s.rect(2, 2, 12, 20, C.cream_l);
  s.box(2, 2, 12, 20, C.cream_dd);
  s.hline(3, 12, 3, C.cream_l);
  // 指示灯
  s.rect(4, 5, 3, 3, on ? C.yellow : C.metal_d);
  if (on) s.set(4, 5, C.wood_hi);
  // 拨杆槽
  s.rect(7, 8, 4, 10, C.ink_soft);
  if (on) s.rect(7, 8, 4, 4, C.metal_l);
  else s.rect(7, 14, 4, 4, C.metal_l);
  addOutline(s);
}

/** 消防栓柜（红色挂墙柜） */
function paintHydrant(s) {
  // 顶部黄色标识
  s.rect(4, 0, 8, 4, C.yellow);
  s.hline(4, 11, 3, C.red_d);
  s.set(5, 0, C.red);
  // 柜体
  s.rect(2, 4, 12, 19, C.red);
  s.box(2, 4, 12, 19, C.ink);
  s.vline(2, 4, 22, C.red_d);
  s.hline(2, 13, 22, C.red_d);
  // 玻璃
  s.rect(4, 7, 8, 8, C.chalk);
  s.box(4, 7, 8, 8, C.red_d);
  s.hline(5, 10, 10, C.red);
  s.set(10, 8, C.red);
  s.set(5, 9, C.red_d);
  // 拉手
  s.rect(9, 17, 3, 4, C.metal_l);
  s.set(9, 17, C.metal);
  addOutline(s);
}

/** 楼层牌底板（空白，文字运行时叠加） */
function paintSignBoard(s) {
  s.rect(1, 1, 62, 38, C.wood_d);
  s.box(1, 1, 62, 38, C.ink);
  s.rect(4, 4, 56, 32, C.wood_m);
  s.hline(4, 59, 4, C.wood_l);
  s.vline(4, 4, 35, C.wood_l);
  s.hline(4, 59, 35, C.wood_d);
  s.vline(59, 4, 35, C.wood_d);
  // 空白纸面
  s.rect(8, 8, 48, 24, C.chalk);
  s.box(8, 8, 48, 24, C.chalk_d);
  s.hline(9, 54, 9, C.cream_l);
  // 四角铆钉
  for (const [x, y] of [
    [5, 5],
    [58, 5],
    [5, 34],
    [58, 34],
  ]) {
    s.set(x, y, C.yellow);
  }
  addOutline(s);
}

/** 黑板：木框 + 深绿板面 + 固定粉笔画 + 粉笔槽 */
function paintChalkboard(s) {
  // 外框
  s.rect(2, 2, 92, 60, C.wood_d);
  s.box(2, 2, 92, 60, C.ink);
  s.rect(4, 4, 88, 56, C.wood_m);
  s.hline(4, 91, 4, C.wood_l);
  s.vline(4, 4, 59, C.wood_l);
  s.hline(4, 91, 59, C.wood_dd);
  // 深绿板面
  s.rect(8, 8, 80, 44, C.grn);
  s.hline(8, 87, 8, C.grn_l);
  s.vline(8, 8, 51, C.grn_l);
  s.rect(82, 8, 6, 44, C.grn_d);
  s.rect(8, 46, 80, 6, C.grn_d);
  // 固定粉笔画：太阳 + 山 + 波浪线 + 星星
  // 太阳
  for (let y = 14; y <= 28; y++) {
    for (let x = 14; x <= 30; x++) {
      const dx = x - 22;
      const dy = y - 21;
      if (dx * dx + dy * dy <= 30) s.set(x, y, C.chalk);
    }
  }
  s.set(20, 19, C.grn);
  s.set(21, 18, C.grn);
  // 山
  for (let i = 0; i < 18; i++) {
    const x = 40 + i;
    const h = Math.floor(i / 2);
    s.vline(x, 42 - h, 42, C.chalk);
  }
  for (let i = 0; i < 14; i++) {
    const x = 56 + i;
    const h = Math.floor(i / 2);
    s.vline(x, 42 - h, 42, C.chalk);
  }
  // 波浪线
  for (let i = 0; i < 22; i++) {
    s.set(14 + i, 48 + (i % 4 < 2 ? 0 : 1), C.chalk_d);
  }
  // 星星
  s.set(74, 14, C.chalk);
  s.set(73, 15, C.chalk);
  s.set(75, 15, C.chalk);
  s.set(74, 16, C.chalk);
  // 粉笔槽
  s.hline(4, 91, 56, C.wood_l);
  s.hline(4, 91, 57, C.wood_m);
  s.rect(10, 55, 8, 4, C.chalk);
  s.rect(22, 56, 6, 3, C.yellow);
  addOutline(s);
}

/** 天花板吊灯：吊杆 + 灯罩 + 暖白灯管（32×20，透明背景） */
function paintLamp(s) {
  // 吊顶安装板（贴住顶部，看得出挂在天花板上）
  s.rect(13, 0, 6, 2, C.metal_d);
  s.hline(13, 18, 0, C.metal_l);
  // 2px 金属吊杆（约 6px 高）
  s.rect(15, 2, 2, 5, C.metal);
  s.vline(15, 2, 6, C.metal_l);
  s.vline(16, 2, 6, C.metal_d);
  // 灯罩（梯形：顶窄底宽，高 8，底宽 28）
  const shade = [
    [8, 23, C.metal_l],
    [7, 24, C.metal_l],
    [6, 25, C.metal],
    [5, 26, C.metal],
    [4, 27, C.metal],
    [3, 28, C.metal],
    [2, 29, C.metal],
    [2, 29, C.metal_d], // 下沿阴影
  ];
  for (let i = 0; i < shade.length; i++) {
    const [x0, x1, color] = shade[i];
    s.hline(x0, x1, 6 + i, color);
  }
  // 暖白灯管（24×4）
  s.rect(4, 14, 24, 4, C.yellow);
  s.hline(4, 27, 14, C.cream_l);
  s.hline(4, 27, 15, C.wood_hi);
  s.hline(4, 27, 17, C.wood_hi);
  // 灯管两端卡扣
  s.rect(4, 14, 2, 4, C.metal_d);
  s.rect(26, 14, 2, 4, C.metal_d);
  addOutline(s);
}

/* ------------------------------------------------------------ 定义/布局 --- */
const SPRITE_DEFS = [
  ['door_closed', 48, 72, paintDoorClosed],
  ['door_open', 48, 72, paintDoorOpen],
  ['window_wide', 64, 48, paintWindowWide],
  ['corridor_end', 64, 48, paintCorridorEnd],
  ['stair_up', 48, 64, (s) => paintStair(s, 1)],
  ['stair_down', 48, 64, (s) => paintStair(s, -1)],
  ['hoop', 48, 80, paintHoop],
  ['bars', 48, 48, paintBars],
  ['equip_door', 48, 72, paintEquipDoor],
  ['planter', 24, 32, paintPlanter],
  ['locker', 24, 40, paintLocker],
  ['clock_face', 24, 24, paintClockFace],
  ['switch_plate_on', 16, 24, (s) => paintSwitchPlate(s, true)],
  ['switch_plate_off', 16, 24, (s) => paintSwitchPlate(s, false)],
  ['hydrant', 16, 24, paintHydrant],
  ['sign_board', 64, 40, paintSignBoard],
  ['chalkboard', 96, 64, paintChalkboard],
  ['lamp', 32, 20, paintLamp],
];

/** 显式行布局：行内紧凑无间距，行高取最大高度 */
const LAYOUT = [
  ['hoop', 'door_closed', 'door_open', 'equip_door'],
  ['chalkboard', 'stair_up', 'stair_down'],
  ['window_wide', 'corridor_end', 'bars'],
  ['sign_board', 'locker', 'planter', 'lamp'],
  ['clock_face', 'switch_plate_on', 'switch_plate_off', 'hydrant'],
];

const REQUIRED_SPRITES = SPRITE_DEFS.map(([name]) => name);

/* ------------------------------------------------------------ 构建 --- */
function buildAtlas() {
  const defs = new Map();
  for (const [name, w, h, paint] of SPRITE_DEFS) defs.set(name, { w, h, paint });

  const rects = new Map();
  let y = 0;
  let atlasW = 0;
  for (const row of LAYOUT) {
    let x = 0;
    let rowH = 0;
    for (const name of row) {
      const d = defs.get(name);
      if (!d) throw new Error(`LAYOUT 引用未定义精灵：${name}`);
      if (rects.has(name)) throw new Error(`精灵重复布局：${name}`);
      rects.set(name, [x, y, d.w, d.h]);
      x += d.w;
      rowH = Math.max(rowH, d.h);
    }
    atlasW = Math.max(atlasW, x);
    y += rowH;
  }
  for (const name of defs.keys()) if (!rects.has(name)) throw new Error(`精灵未布局：${name}`);
  const atlasH = y;

  const atlas = new Image(atlasW, atlasH);
  const used = new Set();
  const spritesJson = {};
  let transparentSprites = 0;

  for (const [name, d] of defs) {
    const [rx, ry] = rects.get(name);
    const s = new Surface(d.w, d.h);
    d.paint(s);
    // 硬 alpha 检查 + 写图
    let transparent = 0;
    for (let j = 0; j < d.h; j++) {
      for (let i = 0; i < d.w; i++) {
        const idx = s.px[j * d.w + i];
        if (idx === EMPTY) {
          transparent++;
          continue;
        }
        if (idx < 0 || idx >= PALETTE.length) throw new Error(`${name} 使用越界颜色 ${idx}`);
        used.add(idx);
        const rgb = PALETTE_RGB[idx];
        atlas.set(rx + i, ry + j, [rgb[0], rgb[1], rgb[2], 255]);
      }
    }
    if (transparent > 0) transparentSprites++;
    spritesJson[name] = [rx, ry, d.w, d.h];
  }

  if (transparentSprites !== SPRITE_DEFS.length) throw new Error('存在没有透明背景的精灵');
  for (let i = 3; i < atlas.data.length; i += 4) {
    const a = atlas.data[i];
    if (a !== 0 && a !== 255) throw new Error('存在半透明像素');
  }
  if (used.size > 48) throw new Error(`使用 ${used.size} 色 > 48`);

  // 不重叠
  const rectsArr = Object.values(spritesJson);
  for (let i = 0; i < rectsArr.length; i++) {
    for (let j = i + 1; j < rectsArr.length; j++) {
      const a = rectsArr[i];
      const b = rectsArr[j];
      const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
      const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
      if (ix > 0 && iy > 0) throw new Error(`精灵矩形重叠：${a} / ${b}`);
    }
  }

  return { atlas, width: atlasW, height: atlasH, spritesJson, usedColors: [...used].sort((a, b) => a - b) };
}

function serializeJson(sprites) {
  const lines = ['{', '  "sprites": {'];
  const names = Object.keys(sprites);
  names.forEach((name, i) => {
    const r = sprites[name];
    lines.push(`    ${JSON.stringify(name)}: [${r.join(', ')}]${i === names.length - 1 ? '' : ','}`);
  });
  lines.push('  }', '}', '');
  return lines.join('\n');
}

function main() {
  const { atlas, width, height, spritesJson, usedColors } = buildAtlas();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pngPath = path.join(OUT_DIR, 'atlas.png');
  const jsonPath = path.join(OUT_DIR, 'atlas.json');
  writeImage(pngPath, atlas, { level: 6 });
  fs.writeFileSync(jsonPath, serializeJson(spritesJson));

  const png = fs.readFileSync(pngPath);
  const jsonBuf = fs.readFileSync(jsonPath);
  console.log(`props -> ${path.relative(ROOT, pngPath)}`);
  console.log(`  atlas   ${width}x${height}px  sprites=${REQUIRED_SPRITES.length}`);
  console.log(`  png     ${png.length} bytes  sha256=${crypto.createHash('sha256').update(png).digest('hex')}`);
  console.log(`  json    ${jsonBuf.length} bytes  sha256=${crypto.createHash('sha256').update(jsonBuf).digest('hex')}`);
  console.log(`  palette ${usedColors.length}/${PALETTE.length} 色（上限 48，硬 alpha）`);
}

if (require.main === module) main();

module.exports = {
  main,
  buildAtlas,
  serializeJson,
  PALETTE_HEX,
  REQUIRED_SPRITES,
  SPRITE_DEFS,
};
