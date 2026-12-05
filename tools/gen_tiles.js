'use strict';
/* ==========================================================================
   生成地图像素瓦片图集（零依赖，纯 Node + tools/lib）

   产物：
     assets/tiles/atlas.png   16×16 瓦片、无间距、网格排列（16 列一行起，超出换行）
     assets/tiles/atlas.json  { tileSize:16, cols, rows, tiles:{ name:[col,row] } }

   风格：16px 瓦片、4px 块状结构、1px 深色描边、低饱和校园色调；
   `wall` / `floor_*` / `grass` / `sky` / `track_lane` 均可无缝平铺。

   确定性与零依赖约束：
   - 只用 node 内置模块 + tools/lib，不引入任何第三方包；
   - 不使用 Math.random / Date.now，噪声一律走固定哈希（hash(x,y,salt)）；
   - PNG 编码固定 level，同一 Node 版本连跑两次字节级一致。

   用法:
     node tools/gen_tiles.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { Image } = require('./lib/image');
const { writeImage } = require('./lib/io');
const { ROOT } = require('./lib/paths');

const TILE = 16;
const COLS = 16; // 每行 16 格，超出换行（契约固定）
const OUT_DIR = path.join(ROOT, 'assets', 'tiles');

/* --------------------------------------------------------------- 调色板 --- */
/* 固定调色板（≤48 色）：低饱和校园色调，与 assets/hero.png 的硬 alpha /
   4px 块风格一致。所有瓦片只能使用下表中的颜色，生成时自动断言。 */
const PALETTE = [
  ['ink', '#151a24'], // 1px 描边
  ['ink_soft', '#2b3240'], // 内部暗部 / 阴影线
  ['cream_l', '#f1e9d4'], // 米黄墙高光
  ['cream', '#e6dcc0'], // 米黄墙
  ['cream_d', '#d3c5a3'], // 米黄墙暗部
  ['cream_dd', '#b6a681'], // 米黄墙深阴角
  ['ceil_l', '#edecE4'], // 天花板高光
  ['ceil', '#d8d7cf'], // 天花板
  ['ceil_d', '#bcbbb2'], // 天花板缝
  ['wood_hi', '#e9c68d'], // 暖木高光
  ['wood_l', '#d6a568'], // 暖木亮
  ['wood', '#bd874c'], // 暖木
  ['wood_m', '#a3713a'], // 暖木中
  ['wood_d', '#86582c'], // 暖木暗
  ['wood_dd', '#67411f'], // 暖木最深
  ['tile_l', '#d2d6d9'], // 水磨石亮
  ['tile', '#b8bec3'], // 水磨石
  ['tile_d', '#979ea5'], // 水磨石缝
  ['metal_l', '#c6ccd5'], // 金属高光
  ['metal', '#9aa3b0'], // 金属
  ['metal_d', '#717a89'], // 金属暗
  ['steel_d', '#4e5664'], // 深钢灰
  ['locker_l', '#92a6c0'], // 灰蓝柜门亮
  ['locker', '#7890ad'], // 灰蓝柜门
  ['locker_d', '#5a708c'], // 灰蓝柜门暗
  ['board_l', '#33506a'], // 黑板反光
  ['board', '#22374a'], // 深蓝黑板
  ['board_d', '#17293a'], // 黑板暗 / 深洞
  ['chalk', '#e9e5d4'], // 粉笔 / 白纸
  ['chalk_d', '#b9b49f'], // 粉笔灰
  ['grass_l', '#8fc461'], // 草亮
  ['grass', '#6da44c'], // 草地
  ['grass_d', '#4f7f37'], // 草暗
  ['grass_dd', '#3a5f2a'], // 草最深
  ['track_l', '#c26b53'], // 赭红跑道亮
  ['track', '#b05a44'], // 赭红跑道
  ['track_d', '#8e4331'], // 赭红跑道暗
  ['line', '#f2ecdc'], // 跑道白线
  ['sky_l', '#c0dcf2'], // 天空亮
  ['sky', '#a2c8e9'], // 天空
  ['sky_d', '#82b1d9'], // 天空暗
  ['sun_hi', '#fcecb0'], // 阳光高光
  ['sun', '#f6d268'], // 太阳
  ['red', '#b34a44'], // 消防红 / 便签
  ['red_d', '#8a3533'], // 消防红暗
  ['yellow', '#e8c05c'], // 便签黄 / 警示条
  ['orange', '#e08a3c'], // 篮圈橙
  ['orange_d', '#b96a26'], // 篮圈橙暗
];

/** 颜色名 → 调色板下标 */
const C = Object.create(null);
for (let i = 0; i < PALETTE.length; i++) C[PALETTE[i][0]] = i;
if (PALETTE.length > 48) throw new Error(`调色板超限：${PALETTE.length} > 48`);

const PALETTE_HEX = PALETTE.map(([, hex]) => hex.toLowerCase());
const PALETTE_RGB = PALETTE_HEX.map((hex) => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]);

const EMPTY = -1; // 透明（可被底色填充 / 描边）
const HOLE = -2; // 保留透明（窗洞；不参与描边与底色填充）

/* ------------------------------------------------------------ 画布工具 --- */

/** 16×16 调色板下标画布；EMPTY 透明、HOLE 保留透明，其余为 PALETTE 下标 */
class Tile {
  constructor() {
    this.px = new Int16Array(TILE * TILE).fill(EMPTY);
  }

  set(x, y, c) {
    if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
    this.px[y * TILE + x] = c;
  }

  get(x, y) {
    return x < 0 || y < 0 || x >= TILE || y >= TILE ? EMPTY : this.px[y * TILE + x];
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

  /** 1px 矩形边框 */
  box(x, y, w, h, c) {
    this.hline(x, x + w - 1, y, c);
    this.hline(x, x + w - 1, y + h - 1, c);
    this.vline(x, y, y + h - 1, c);
    this.vline(x + w - 1, y, y + h - 1, c);
  }

  fillFrom(fn) {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) this.set(x, y, fn(x, y));
  }
}

/** Bresenham 直线（1px） */
function line(t, x0, y0, x1, y1, c) {
  x0 = Math.round(x0);
  y0 = Math.round(y0);
  x1 = Math.round(x1);
  y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    t.set(x0, y0, c);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}

/** 固定哈希（确定性噪声，替代 Math.random） */
function hash(x, y, salt) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(salt | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 给透明像素描 1px 深色边：只写在 EMPTY 上，不破坏 HOLE（窗洞）与已有像素 */
function addOutline(t, c = C.ink) {
  const src = t.px.slice();
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const i = y * TILE + x;
      if (src[i] !== EMPTY) continue;
      const near =
        (x > 0 && src[i - 1] >= 0) ||
        (x < TILE - 1 && src[i + 1] >= 0) ||
        (y > 0 && src[i - TILE] >= 0) ||
        (y < TILE - 1 && src[i + TILE] >= 0);
      if (near) t.px[i] = c;
    }
  }
}

/** 给与 VOID(EMPTY/HOLE) 相邻的不透明像素描边（用于窗框内缘） */
function innerOutline(t, c = C.ink) {
  const src = t.px.slice();
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const i = y * TILE + x;
      if (src[i] < 0) continue;
      const near =
        (x > 0 && src[i - 1] < 0) ||
        (x < TILE - 1 && src[i + 1] < 0) ||
        (y > 0 && src[i - TILE] < 0) ||
        (y < TILE - 1 && src[i + TILE] < 0);
      if (near) t.px[i] = c;
    }
  }
}

/* ------------------------------------------------------- 可平铺底纹 --- */
/* 全部底纹以 16px 为周期（或周期的约数），因此同一瓦片重复出现时逐像素一致，
   左右/上下接缝天然无缝；装饰瓦片自带同款底纹时也能与相邻格子无缝拼接。 */

/** 米黄墙面（4px 块状浅斑，克制的涂料不均感） */
function wallAt(x, y) {
  const h = hash(x >> 2, y >> 2, 11) % 100;
  if (h < 15) return C.cream_l;
  if (h > 85) return C.cream_d;
  return C.cream;
}

/** 天花板（8px 方板 + 1px 压边） */
function ceilAt(x, y) {
  if (x % 8 === 0 || y % 8 === 0) return C.ceil_d;
  if (x % 8 === 1 || y % 8 === 1) return C.ceil_l;
  const h = hash(x, y, 31) % 100;
  if (h < 4) return C.ceil_d;
  if (h < 7) return C.ceil_l;
  return C.ceil;
}

/** 暖木地板 A（16×8 木地板、错缝、木纹） */
function floorAAt(x, y) {
  const yy = y & 7;
  if (yy === 7) return C.wood_d; // 板缝
  if (x === 0) return C.wood_d; // 竖缝（与瓦片边界重合，平铺后每 16px 一条）
  const h = hash(x, y, 21) % 100;
  if (h < 9) return C.wood_l;
  if (h < 15) return C.wood_d;
  return C.wood;
}

/** 水磨石地板 B（8px 地砖 + 颗粒） */
function floorBAt(x, y) {
  const gx = x & 7;
  const gy = y & 7;
  if (gx === 0 || gy === 0) return C.tile_d;
  if (gx === 1 || gy === 1) return C.tile_l;
  const h = hash(x, y, 41) % 100;
  if (h < 6) return C.tile_d;
  if (h < 12) return C.tile_l;
  if (h < 15) return C.chalk;
  return C.tile;
}

/** 草地（8px 草簇：亮草团 / 暗草叶 / 深草点；细节不跨格 → 无缝） */
function grassAt(x, y) {
  const bx = x >> 3;
  const by = y >> 3;
  const ox = x & 7;
  const oy = y & 7;
  const p = hash(bx, by, 51) % 100;
  if (p < 13) {
    // 亮草团（2×2）
    if (ox >= 2 && ox <= 3 && oy >= 4 && oy <= 5) return C.grass_l;
  } else if (p < 27) {
    // 暗草叶（1×3 竖叶）
    if (ox === 5 && oy >= 2 && oy <= 4) return C.grass_d;
  } else if (p < 33) {
    // 深草点
    if (ox === 6 && oy === 5) return C.grass_dd;
  } else if (p < 40) {
    // 斜叶
    if (ox === 2 && oy === 2) return C.grass_d;
    if (ox === 3 && oy === 1) return C.grass_l;
  }
  const q = hash(x, y, 52) % 100;
  if (q < 2) return C.grass_d;
  if (q < 4) return C.grass_l;
  return C.grass;
}

/** 赭红跑道（4px 胶粒块 + 细颗粒） */
function trackAt(x, y) {
  const bx = x >> 2;
  const by = y >> 2;
  const h = hash(bx, by, 61) % 100;
  let c = C.track;
  if (h < 11) c = C.track_l;
  else if (h < 21) c = C.track_d;
  const h2 = hash(x, y, 62) % 100;
  if (h2 < 4) c = C.track_d;
  else if (h2 < 7) c = C.track_l;
  else if (h2 < 9) c = C.red_d;
  return c;
}

/** 天空（平涂；重复平铺不显网格，时段渐变交给 tint/变体） */
function skyAt() {
  return C.sky;
}

/** 清晨天空（平涂浅蓝，供渲染层做时段渐变） */
function skyDawnAt() {
  return C.sky_l;
}

/** 黄昏天空（平涂深蓝，供渲染层做时段渐变） */
function skyDuskAt() {
  return C.sky_d;
}

/* -------------------------------------------------------- 建筑结构瓦片 --- */

/** 米黄墙：整格底纹，可左右/上下无缝平铺 */
function tileWall() {
  const t = new Tile();
  t.fillFrom(wallAt);
  return t;
}

/** 墙顶压顶线（墙的最上一行）：上缘压暗 + 高光，横向无缝 */
function tileWallTop() {
  const t = new Tile();
  t.fillFrom(wallAt);
  t.hline(0, 15, 0, C.ink); // 与天花板交界
  t.hline(0, 15, 1, C.cream_l); // 压顶高光
  t.hline(0, 15, 2, C.cream_l);
  t.hline(0, 15, 3, C.cream_d); // 阴角
  t.hline(0, 15, 4, C.cream_dd);
  return t;
}

/** 天花板：8px 方板网格 */
function tileCeiling() {
  const t = new Tile();
  t.fillFrom(ceilAt);
  return t;
}

/** 暖木地板 A：可无缝平铺 */
function tileFloorA() {
  const t = new Tile();
  t.fillFrom(floorAAt);
  return t;
}

/** 水磨石地板 B：可无缝平铺 */
function tileFloorB() {
  const t = new Tile();
  t.fillFrom(floorBAt);
  return t;
}

/** 地板金属压条（过渡缝）：两翼保持地板 A 纹理，可与地板拼接 */
function tileFloorSeam() {
  const t = new Tile();
  t.fillFrom(floorAAt);
  t.vline(6, 0, 15, C.wood_dd); // 压条阴影
  t.vline(7, 0, 15, C.metal_d);
  t.vline(8, 0, 15, C.metal_l);
  t.vline(9, 0, 15, C.metal_d);
  for (const y of [3, 11]) {
    t.set(7, y, C.metal_l);
    t.set(8, y, C.metal_l);
  }
  return t;
}

/* 装饰瓦片统一为「透明背景 + 1px 深色描边」，由渲染层叠加在 base 层之上；
   仅窗洞用 HOLE 保留透明，供渲染层在洞内另画天空/远景。 */

/** 走廊窗：木/白窗框 + 4 块透明玻璃洞（背后另画天空/远景） */
function tileWindow() {
  const t = new Tile();
  // 外框 + 内框
  t.rect(1, 1, 14, 14, C.cream_dd);
  t.rect(2, 2, 12, 12, C.cream_l);
  // 玻璃开洞：x=4..11 / y=4..11 的 4 块窗格，中挺 2px
  for (let y = 4; y <= 11; y++) {
    for (let x = 4; x <= 11; x++) {
      if (x === 7 || x === 8 || y === 7 || y === 8) continue;
      t.set(x, y, HOLE);
    }
  }
  // 窗框内缘描边
  innerOutline(t, C.ink);
  // 中挺（2px）
  t.rect(7, 3, 2, 10, C.cream_l);
  t.rect(3, 7, 10, 2, C.cream_l);
  // 窗台（暖木）
  t.hline(1, 14, 13, C.wood_l);
  t.hline(1, 14, 14, C.wood_d);
  addOutline(t);
  return t;
}

/** 关着的教室门：木门（上部玻璃、金属把手、踢脚板） */
function tileDoorClosed() {
  const t = new Tile();
  // 门框
  t.rect(3, 1, 10, 15, C.cream_dd);
  t.box(3, 1, 10, 15, C.ink);
  // 门板
  t.rect(4, 2, 8, 14, C.wood_m);
  t.vline(4, 2, 15, C.wood_l);
  t.hline(4, 11, 2, C.wood_l);
  t.vline(11, 2, 15, C.wood_d);
  t.hline(4, 11, 15, C.wood_dd);
  // 上部玻璃（室内暗部）
  t.rect(5, 3, 6, 4, C.board_d);
  t.box(5, 3, 6, 4, C.ink);
  t.hline(6, 7, 4, C.board_l);
  // 门牌（小横牌）
  t.hline(6, 9, 9, C.chalk);
  // 把手
  t.rect(9, 11, 2, 2, C.metal_l);
  t.set(9, 11, C.metal);
  t.set(9, 12, C.metal_d);
  // 踢脚板
  t.hline(4, 11, 13, C.metal_l);
  t.hline(4, 11, 14, C.metal_d);
  addOutline(t);
  return t;
}

/** 开着的教室门：门洞内部偏暗，门扇侧边可见，门槛压条 */
function tileDoorOpen() {
  const t = new Tile();
  t.rect(3, 1, 10, 15, C.cream_dd);
  t.box(3, 1, 10, 15, C.ink);
  // 门洞内部
  t.rect(4, 2, 8, 14, C.ink_soft);
  t.rect(5, 2, 6, 4, C.board_d); // 门内更暗的上部
  // 门扇侧边（向走廊一侧打开）
  t.vline(4, 2, 15, C.wood_l);
  t.vline(5, 2, 15, C.wood_m);
  // 门洞里透出的走廊木地板 + 门槛
  t.hline(6, 11, 12, C.wood_d);
  t.hline(6, 11, 13, C.wood);
  t.hline(7, 10, 14, C.wood_l);
  t.hline(4, 11, 15, C.metal_d);
  addOutline(t);
  return t;
}

/** 深蓝黑板：木框 + 粉笔字迹 + 粉笔槽 */
function tileBlackboard() {
  const t = new Tile();
  t.rect(1, 2, 14, 12, C.wood_d);
  t.box(1, 2, 14, 12, C.ink);
  t.rect(2, 3, 12, 10, C.board);
  t.hline(2, 13, 3, C.board_l); // 顶部反光
  // 粉笔涂写（确定性排布：三行字 + 一个示意图）
  const marks = [
    [3, 5, 4],
    [9, 5, 3],
    [3, 7, 6],
    [10, 7, 2],
    [3, 9, 3],
    [7, 9, 2],
    [3, 11, 2],
    [10, 10, 2],
  ];
  for (const [x, y, w] of marks) t.hline(x, x + w - 1, y, C.chalk);
  t.set(10, 11, C.chalk_d);
  t.set(11, 11, C.chalk_d);
  // 粉笔槽
  t.hline(1, 14, 13, C.wood_l);
  t.hline(2, 13, 14, C.wood_m);
  t.set(4, 13, C.chalk);
  t.set(5, 13, C.chalk);
  addOutline(t);
  return t;
}

/** 公告栏：软木板 + 三张便签 */
function tileBulletin() {
  const t = new Tile();
  t.rect(2, 2, 12, 12, C.wood_m);
  t.box(2, 2, 12, 12, C.wood_d);
  // 软木麻点
  for (let y = 3; y <= 12; y++) {
    for (let x = 3; x <= 13; x++) {
      const h = hash(x, y, 81) % 100;
      if (h < 12) t.set(x, y, C.wood_d);
      else if (h < 20) t.set(x, y, C.wood_l);
    }
  }
  // 便签 1（黄）
  t.rect(4, 4, 4, 3, C.yellow);
  t.box(4, 4, 4, 3, C.wood_d);
  t.set(5, 4, C.red);
  // 便签 2（白）
  t.rect(9, 5, 3, 3, C.chalk);
  t.box(9, 5, 3, 3, C.wood_d);
  t.set(10, 5, C.red);
  // 便签 3（红）
  t.rect(6, 9, 4, 3, C.red);
  t.box(6, 9, 4, 3, C.red_d);
  t.set(7, 9, C.chalk);
  addOutline(t);
  return t;
}

/** 灰蓝储物柜：整格柜门，可上下/左右拼接成一排 */
function tileLocker() {
  const t = new Tile();
  t.rect(0, 0, 16, 16, C.locker);
  // 格子缝
  t.hline(0, 15, 0, C.ink);
  t.vline(0, 0, 15, C.ink);
  t.hline(0, 15, 15, C.locker_d);
  t.vline(15, 0, 15, C.locker_d);
  // 门板明暗（薄边）
  t.vline(1, 1, 14, C.locker_l);
  t.hline(1, 14, 1, C.locker_l);
  t.vline(14, 1, 14, C.locker_d);
  // 通风槽（细、暗，不做高光，避免看成窗格）
  for (let i = 0; i < 3; i++) t.hline(4, 11, 3 + i * 2, C.locker_d);
  // 号码牌
  t.rect(4, 10, 3, 2, C.chalk);
  t.set(4, 10, C.chalk_d);
  // 竖向拉手 + 锁孔
  t.rect(11, 8, 2, 4, C.metal_l);
  t.vline(11, 8, 11, C.metal);
  t.set(12, 10, C.ink_soft);
  // 铰链
  t.set(1, 4, C.metal_d);
  t.set(1, 9, C.metal_d);
  t.set(1, 13, C.metal_d);
  return t;
}

/** 学生课桌（前景物体：透明背景 + 1px 描边 + 接触阴影） */
function tileDesk() {
  const t = new Tile();
  // 桌面
  t.rect(1, 5, 14, 3, C.wood_m);
  t.hline(1, 14, 5, C.wood_l);
  t.hline(1, 14, 6, C.wood);
  // 抽屉斗
  t.rect(5, 8, 7, 4, C.wood_m);
  t.hline(5, 11, 8, C.wood_d);
  t.hline(6, 10, 10, C.metal_l);
  // 桌腿
  t.rect(2, 8, 2, 7, C.metal_d);
  t.vline(2, 8, 14, C.metal_l);
  t.rect(12, 8, 2, 7, C.metal_d);
  t.vline(13, 8, 14, C.metal);
  // 横撑
  t.hline(3, 12, 13, C.metal_d);
  addOutline(t);
  // 接触阴影（硬 alpha 1px）
  t.hline(1, 14, 15, C.ink_soft);
  return t;
}

/** 学生椅（前景物体：透明背景 + 接触阴影） */
function tileChair() {
  const t = new Tile();
  // 靠背（右侧竖板）
  t.rect(10, 2, 3, 8, C.wood_m);
  t.hline(10, 12, 2, C.wood_l);
  t.vline(10, 2, 9, C.wood_l);
  t.vline(12, 2, 9, C.wood_d);
  // 座面
  t.rect(3, 9, 8, 2, C.wood_m);
  t.hline(3, 10, 9, C.wood_l);
  t.hline(3, 10, 10, C.wood_d);
  // 椅腿
  t.rect(3, 11, 2, 4, C.metal_d);
  t.vline(3, 11, 14, C.metal_l);
  t.rect(9, 11, 2, 4, C.metal_d);
  t.vline(10, 11, 14, C.metal);
  // 横撑
  t.hline(4, 9, 13, C.metal_d);
  addOutline(t);
  // 接触阴影
  t.hline(2, 11, 15, C.ink_soft);
  return t;
}

/** 教室灯开关（on/off 两种：拨杆位置 + 指示灯颜色） */
function tileSwitch(on) {
  const t = new Tile();
  // 面板（8×10）
  t.rect(4, 3, 8, 10, C.cream_l);
  t.box(4, 3, 8, 10, C.cream_dd);
  t.hline(5, 10, 4, C.cream_l);
  // 指示灯（2×2）
  t.rect(5, 4, 2, 2, on ? C.yellow : C.metal_d);
  if (on) t.set(5, 4, C.sun_hi);
  // 拨杆槽 + 拨杆（on 在上 / off 在下）
  t.rect(6, 6, 4, 5, C.ink_soft);
  if (on) t.rect(6, 6, 4, 2, C.metal_l);
  else t.rect(6, 9, 4, 2, C.metal_l);
  addOutline(t);
  return t;
}

/** 消防栓柜（红色挂墙柜 + 玻璃 + 水带） */
function tileHydrant() {
  const t = new Tile();
  // 顶部标识牌
  t.rect(5, 0, 6, 2, C.yellow);
  t.hline(5, 10, 1, C.red_d);
  t.set(6, 0, C.red);
  // 柜体
  t.rect(3, 2, 10, 12, C.red);
  t.box(3, 2, 10, 12, C.ink);
  t.vline(3, 2, 13, C.red_d);
  t.hline(3, 12, 13, C.red_d);
  // 玻璃窗
  t.rect(5, 4, 6, 6, C.chalk);
  t.box(5, 4, 6, 6, C.red_d);
  // 水带盘绕
  t.hline(6, 9, 6, C.red);
  t.hline(6, 8, 7, C.red);
  t.set(9, 5, C.red);
  t.set(6, 8, C.red_d);
  // 拉手
  t.rect(10, 11, 2, 2, C.metal_l);
  t.set(10, 11, C.metal);
  addOutline(t);
  return t;
}

/** 盆栽（前景物体：透明背景 + 接触阴影） */
function tilePlant() {
  const t = new Tile();
  // 花盆
  t.rect(5, 11, 6, 4, C.track_l);
  t.vline(5, 11, 14, C.track);
  t.hline(5, 10, 14, C.track_d);
  t.rect(4, 10, 8, 2, C.track_d);
  t.hline(4, 11, 10, C.track_l);
  // 枝叶
  t.vline(8, 6, 10, C.grass_d);
  t.rect(5, 5, 3, 2, C.grass);
  t.rect(9, 4, 3, 2, C.grass_l);
  t.rect(4, 7, 3, 2, C.grass_d);
  t.rect(10, 7, 2, 2, C.grass);
  t.rect(7, 2, 3, 2, C.grass_l);
  t.rect(6, 8, 2, 2, C.grass);
  t.set(7, 9, C.grass_dd);
  t.set(9, 8, C.grass_dd);
  addOutline(t);
  // 接触阴影
  t.hline(4, 11, 15, C.ink_soft);
  return t;
}

/** 挂钟（圆形表盘 + 指针 + 刻度） */
function tileClock() {
  const t = new Tile();
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const d2 = dx * dx + dy * dy;
      if (d2 > 42) continue;
      let c;
      if (d2 > 34) c = C.ink; // 外描边
      else if (d2 > 29) c = C.metal_d; // 金属圈
      else if (d2 > 25) c = C.metal_l; // 圈内高光
      else c = C.chalk; // 表盘
      t.set(x, y, c);
    }
  }
  // 刻度
  t.set(7, 3, C.chalk_d);
  t.set(12, 7, C.chalk_d);
  t.set(7, 12, C.chalk_d);
  t.set(3, 7, C.chalk_d);
  // 指针
  t.vline(7, 4, 7, C.ink);
  t.hline(8, 10, 7, C.ink);
  t.set(7, 7, C.red);
  addOutline(t);
  return t;
}

/** 楼梯上行（向右逐级升高，可横向拼接；带防滑条） */
function tileStair(dir) {
  const t = new Tile();
  for (let i = 0; i < 4; i++) {
    const y0 = 12 - i * 4;
    const x0 = dir > 0 ? i * 4 : 12 - i * 4;
    // 台阶实体
    t.rect(x0, y0 + 2, 4, 16 - y0 - 2, C.wood_m);
    // 踏面
    t.hline(x0, x0 + 3, y0, C.wood_hi);
    t.hline(x0, x0 + 3, y0 + 1, C.wood);
    // 踢面（竖板）
    const rx = dir > 0 ? x0 : x0 + 3;
    t.vline(rx, y0 + 1, 15, dir > 0 ? C.wood_d : C.wood_dd);
    // 防滑条（踏面前缘）
    t.set(rx, y0, C.yellow);
    t.set(rx, y0 + 1, C.yellow);
  }
  addOutline(t);
  // 扶手（画在描边之后，保持 1px 细线；随台阶坡度）
  const mx = (x) => (dir > 0 ? x : 15 - x);
  line(t, mx(2), 9, mx(14), -3, C.metal_d);
  for (const [px, y0, y1] of [
    [3, 8, 11],
    [7, 4, 7],
    [11, 0, 3],
  ]) {
    t.vline(mx(px), y0, y1, C.metal_d);
  }
  return t;
}

/** 走廊尽头：双开防火门 + EXIT 标识（透明背景，可直接叠在墙上） */
function tileCorridorEnd() {
  const t = new Tile();
  // EXIT 绿色标牌
  t.rect(5, 0, 6, 2, C.grass_d);
  t.hline(5, 10, 0, C.grass);
  t.set(6, 1, C.chalk);
  t.set(8, 1, C.chalk);
  t.set(9, 1, C.chalk_d);
  // 门框 + 双开门
  t.rect(2, 2, 12, 14, C.steel_d);
  t.box(2, 2, 12, 14, C.ink);
  t.vline(8, 2, 15, C.ink); // 中缝
  t.vline(3, 3, 15, C.metal); // 门板高光
  t.vline(7, 3, 15, C.metal_d);
  t.vline(9, 3, 15, C.metal);
  t.vline(12, 3, 15, C.metal_d);
  // 观察窗
  t.rect(4, 4, 3, 3, C.chalk);
  t.rect(9, 4, 3, 3, C.chalk);
  t.hline(4, 6, 4, C.chalk_d);
  t.hline(9, 11, 4, C.chalk_d);
  // 推杆
  t.hline(4, 7, 9, C.metal_l);
  t.hline(8, 11, 9, C.metal_l);
  // 底部踢脚 / 门槛
  t.hline(3, 12, 14, C.metal_d);
  t.hline(2, 13, 15, C.ink_soft);
  addOutline(t);
  return t;
}

/* ---------------------------------------------------------- 室外瓦片 --- */

/** 草地：可无缝平铺 */
function tileGrass() {
  const t = new Tile();
  t.fillFrom(grassAt);
  return t;
}

/** 跑道面：可无缝平铺 */
function tileTrackLane() {
  const t = new Tile();
  t.fillFrom(trackAt);
  return t;
}

/** 跑道横线（白色分道线，横向无缝） */
function tileTrackLineH() {
  const t = new Tile();
  t.fillFrom(trackAt);
  t.hline(0, 15, 7, C.line);
  t.hline(0, 15, 8, C.line);
  t.hline(0, 15, 9, C.track_l);
  t.hline(0, 15, 6, C.track_d);
  return t;
}

/** 跑道竖线（白色分道线，纵向无缝） */
function tileTrackLineV() {
  const t = new Tile();
  t.fillFrom(trackAt);
  t.vline(7, 0, 15, C.line);
  t.vline(8, 0, 15, C.line);
  t.vline(9, 0, 15, C.track_l);
  t.vline(6, 0, 15, C.track_d);
  return t;
}

/** 看台（每 8px 一排木座板，可上下/左右无缝拼接；座板之间透出天空） */
function tileBleacher() {
  const t = new Tile();
  for (let y = 0; y < 16; y++) {
    const k = y & 7;
    if (k === 0) t.hline(0, 15, y, C.ink);
    else if (k === 1) t.hline(0, 15, y, C.wood_l);
    else if (k === 2) t.hline(0, 15, y, C.wood);
    else if (k === 3) t.hline(0, 15, y, C.wood_d);
    else if (k === 4) t.hline(0, 15, y, C.ink_soft);
  }
  // 支撑立柱（只在座板缝隙里，横向平铺时每 16px 一组）
  for (const x of [2, 3, 12, 13]) {
    for (let y = 0; y < 16; y++) {
      if ((y & 7) >= 5) t.set(x, y, C.metal_d);
    }
  }
  return t;
}

/** 篮球板（正面：白板 + 红色瞄准框 + 下沿支架） */
function tileHoofBackboard() {
  const t = new Tile();
  // 篮板
  t.rect(1, 1, 14, 13, C.chalk);
  t.vline(14, 1, 13, C.chalk_d);
  t.hline(1, 14, 13, C.chalk_d);
  // 红色瞄准框（5×5）
  t.box(6, 4, 5, 5, C.red);
  // 下沿支架
  t.hline(1, 14, 14, C.metal_d);
  t.hline(1, 14, 15, C.metal_l);
  addOutline(t);
  return t;
}

/** 篮圈（正面：橙色圈 + 网） */
function tileHoopRim() {
  const t = new Tile();
  // 圈
  t.hline(2, 13, 1, C.ink);
  t.hline(2, 13, 2, C.orange);
  t.hline(2, 13, 3, C.orange_d);
  t.hline(2, 13, 4, C.ink);
  // 网
  line(t, 4, 5, 6, 9, C.chalk_d);
  line(t, 7, 5, 7, 9, C.chalk_d);
  line(t, 11, 5, 9, 9, C.chalk_d);
  line(t, 5, 9, 10, 9, C.chalk_d);
  // 与篮板连接的支架
  t.hline(7, 8, 0, C.metal_d);
  return t;
}

/** 篮球架立柱（可竖向无缝拼接成任意高度） */
function tileHoopPole() {
  const t = new Tile();
  t.vline(6, 0, 15, C.ink);
  t.vline(7, 0, 15, C.metal_l);
  t.vline(8, 0, 15, C.metal);
  t.vline(9, 0, 15, C.ink);
  return t;
}

/** 单杠横杆（横向可拼接） */
function tileBarHorizontal() {
  const t = new Tile();
  t.hline(0, 15, 7, C.metal_l);
  t.hline(0, 15, 8, C.metal);
  t.hline(0, 15, 9, C.metal_d);
  addOutline(t);
  return t;
}

/** 单杠支架（一对立柱，可竖向无缝拼接成任意高度） */
function tileBarFrame() {
  const t = new Tile();
  // 立柱
  t.rect(3, 0, 2, 16, C.metal_d);
  t.vline(3, 0, 15, C.metal_l);
  t.rect(11, 0, 2, 16, C.metal_d);
  t.vline(11, 0, 15, C.metal_l);
  // 立柱描边（1px 深色，竖向连续）
  t.vline(2, 0, 15, C.ink);
  t.vline(13, 0, 15, C.ink);
  t.vline(5, 0, 15, C.ink);
  t.vline(10, 0, 15, C.ink);
  return t;
}

/** 器材室门（整格：混凝土框 + 金属门 + 观察窗 + 警示条） */
function tileEquipDoor() {
  const t = new Tile();
  // 混凝土门框
  t.rect(0, 0, 16, 16, C.tile_d);
  t.rect(1, 1, 14, 15, C.tile);
  // 金属门
  t.rect(2, 1, 12, 15, C.steel_d);
  t.box(2, 1, 12, 15, C.ink);
  t.vline(3, 2, 15, C.metal_d);
  t.vline(12, 2, 15, C.metal_d);
  t.vline(4, 3, 15, C.metal);
  // 观察窗
  t.rect(5, 3, 6, 3, C.chalk);
  t.box(5, 3, 6, 3, C.ink);
  // 标牌
  t.rect(5, 8, 3, 2, C.chalk);
  t.set(5, 8, C.chalk_d);
  // 把手
  t.rect(9, 8, 2, 3, C.metal_l);
  t.set(9, 8, C.metal);
  // 警示条
  t.hline(4, 11, 12, C.yellow);
  t.hline(4, 11, 13, C.yellow);
  t.set(6, 12, C.ink);
  t.set(9, 12, C.ink);
  return t;
}

/** 围墙 / 护栏（菱形铁网 + 上下横梁，横向可无缝平铺） */
function tileFence() {
  const t = new Tile();
  // 立柱（每格一根）
  t.rect(0, 0, 2, 16, C.metal_d);
  t.vline(0, 0, 15, C.metal);
  t.hline(0, 1, 0, C.ink);
  // 上下横梁（贯穿整格，横向连续）
  t.hline(0, 15, 1, C.ink);
  t.hline(0, 15, 2, C.metal);
  t.hline(0, 15, 3, C.metal_d);
  t.hline(0, 15, 9, C.metal_d);
  t.hline(0, 15, 10, C.metal);
  t.hline(0, 15, 11, C.ink);
  // 菱形铁网（周期 4，横向无缝）
  for (let y = 4; y <= 8; y++) {
    for (let x = 2; x < 16; x++) {
      if ((x + y) % 4 === 0 || (x - y + 64) % 4 === 0) t.set(x, y, C.metal_d);
    }
  }
  return t;
}

/** 天空：可无缝平铺（4px 浅斑 + 两道云丝） */
function tileSky() {
  const t = new Tile();
  t.fillFrom(skyAt);
  return t;
}

/** 清晨天空：浅蓝 + 朝霞（可无缝平铺，供渲染层做时段渐变） */
function tileSkyDawn() {
  const t = new Tile();
  t.fillFrom(skyDawnAt);
  return t;
}

/** 黄昏天空：深蓝 + 晚霞（可无缝平铺） */
function tileSkyDusk() {
  const t = new Tile();
  t.fillFrom(skyDuskAt);
  return t;
}

/** 太阳（透明背景：直接叠加在天空层上） */
function tileSun() {
  const t = new Tile();
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const d2 = dx * dx + dy * dy;
      if (d2 > 38) continue;
      if (d2 > 30) t.set(x, y, C.sky_l); // 外圈光晕
      else if (dx < -1 && dy < -1) t.set(x, y, C.sun_hi);
      else t.set(x, y, C.sun);
    }
  }
  return t;
}

/* ------------------------------------------------------ 瓦片清单与输出 --- */

/** 必需 tile 键名（task-8 契约；缺失即生成失败） */
const REQUIRED_TILES = [
  // 走廊 / 教室（22）
  'floor_a',
  'floor_b',
  'floor_seam',
  'wall',
  'wall_top',
  'ceiling',
  'window',
  'door_closed',
  'door_open',
  'blackboard',
  'bulletin',
  'locker',
  'desk',
  'chair',
  'switch_on',
  'switch_off',
  'hydrant',
  'plant',
  'clock',
  'stair_up',
  'stair_down',
  'corridor_end',
  // 操场（14）
  'grass',
  'track_lane',
  'track_line_h',
  'track_line_v',
  'bleacher',
  'hoop_backboard',
  'hoop_rim',
  'hoop_pole',
  'bar_horizontal',
  'bar_frame',
  'equip_door',
  'fence',
  'sky',
  'sun',
];

/** 绘图顺序 = atlas 行优先顺序 */
const TILE_DEFS = [
  ['floor_a', tileFloorA],
  ['floor_b', tileFloorB],
  ['floor_seam', tileFloorSeam],
  ['wall', tileWall],
  ['wall_top', tileWallTop],
  ['ceiling', tileCeiling],
  ['window', tileWindow],
  ['door_closed', tileDoorClosed],
  ['door_open', tileDoorOpen],
  ['blackboard', tileBlackboard],
  ['bulletin', tileBulletin],
  ['locker', tileLocker],
  ['desk', tileDesk],
  ['chair', tileChair],
  ['switch_on', () => tileSwitch(true)],
  ['switch_off', () => tileSwitch(false)],
  ['hydrant', tileHydrant],
  ['plant', tilePlant],
  ['clock', tileClock],
  ['stair_up', () => tileStair(1)],
  ['stair_down', () => tileStair(-1)],
  ['corridor_end', tileCorridorEnd],
  ['grass', tileGrass],
  ['track_lane', tileTrackLane],
  ['track_line_h', tileTrackLineH],
  ['track_line_v', tileTrackLineV],
  ['bleacher', tileBleacher],
  ['hoop_backboard', tileHoofBackboard],
  ['hoop_rim', tileHoopRim],
  ['hoop_pole', tileHoopPole],
  ['bar_horizontal', tileBarHorizontal],
  ['bar_frame', tileBarFrame],
  ['equip_door', tileEquipDoor],
  ['fence', tileFence],
  ['sky', tileSky],
  ['sky_dawn', tileSkyDawn],
  ['sky_dusk', tileSkyDusk],
  ['sun', tileSun],
];

const TILE_NAMES = TILE_DEFS.map(([name]) => name);

/** 把调色板下标画布写进 atlas（越界下标直接报错） */
function blitTile(atlas, tile, col, row) {
  const ox = col * TILE;
  const oy = row * TILE;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const idx = tile.px[y * TILE + x];
      if (idx === EMPTY || idx === HOLE) continue; // RGBA 全 0，alpha=0
      const rgb = PALETTE_RGB[idx];
      if (!rgb) throw new Error(`瓦片 ${col},${row} 使用了越界调色板下标 ${idx}`);
      atlas.set(ox + x, oy + y, [rgb[0], rgb[1], rgb[2], 255]);
    }
  }
}

/** 生成 atlas 并做全部契约断言 */
function buildAtlas() {
  for (const name of REQUIRED_TILES) {
    if (!TILE_NAMES.includes(name)) throw new Error(`缺少必需瓦片：${name}`);
  }
  if (new Set(TILE_NAMES).size !== TILE_NAMES.length) throw new Error('瓦片名重复');
  if (TILE_NAMES.length > COLS * 16) throw new Error('瓦片数量超出 atlas 容量');
  const rows = Math.ceil(TILE_NAMES.length / COLS);
  const atlas = new Image(COLS * TILE, rows * TILE);
  const tiles = {};
  const used = new Set();
  let semiAlpha = 0;

  for (let i = 0; i < TILE_DEFS.length; i++) {
    const [name, make] = TILE_DEFS[i];
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const tile = make();
    blitTile(atlas, tile, col, row);
    tiles[name] = [col, row];
    for (const idx of tile.px) {
      if (idx >= 0) used.add(idx);
    }
  }

  // 断言：硬 alpha（0/255）、尺寸为 16 的整数倍、色数 ≤48
  for (let i = 3; i < atlas.data.length; i += 4) {
    const a = atlas.data[i];
    if (a !== 0 && a !== 255) semiAlpha++;
  }
  if (semiAlpha !== 0) throw new Error(`存在半透明像素 ${semiAlpha} 个`);
  if (atlas.width % TILE !== 0 || atlas.height % TILE !== 0) {
    throw new Error(`atlas 尺寸 ${atlas.width}x${atlas.height} 不是 ${TILE} 的整数倍`);
  }
  if (used.size > 48) throw new Error(`调色板超限：实际使用 ${used.size} 色 > 48`);
  const unused = PALETTE_HEX.filter((_, i) => !used.has(i));
  if (unused.length) throw new Error(`调色板存在未使用颜色：${unused.join(', ')}`);

  return { atlas, cols: COLS, rows, tiles, usedColors: [...used].sort((a, b) => a - b) };
}

function main() {
  const { atlas, cols, rows, tiles, usedColors } = buildAtlas();

  const pngPath = path.join(OUT_DIR, 'atlas.png');
  const jsonPath = path.join(OUT_DIR, 'atlas.json');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  writeImage(pngPath, atlas, { level: 6 });

  // atlas.json 手写序列化：tiles 坐标保持 [col, row] 单行，便于人读与 diff
  const entryLines = Object.entries(tiles).map(
    ([name, pos], i, arr) => `    ${JSON.stringify(name)}: [${pos[0]}, ${pos[1]}]${i === arr.length - 1 ? '' : ','}`
  );
  const jsonText = [
    '{',
    `  "tileSize": ${TILE},`,
    `  "cols": ${cols},`,
    `  "rows": ${rows},`,
    '  "tiles": {',
    ...entryLines,
    '  }',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(jsonPath, jsonText);

  const png = fs.readFileSync(pngPath);
  const sha = crypto.createHash('sha256').update(png).digest('hex');
  const jsonBuf = fs.readFileSync(jsonPath);
  const jsonSha = crypto.createHash('sha256').update(jsonBuf).digest('hex');

  console.log(`tiles -> ${path.relative(ROOT, pngPath)}`);
  console.log(`  atlas      ${atlas.width}x${atlas.height}px  cols=${cols} rows=${rows}  tile=${TILE}px`);
  console.log(`  png        ${png.length} bytes  sha256=${sha}`);
  console.log(`  json       ${jsonBuf.length} bytes  sha256=${jsonSha}`);
  console.log(`  tiles      ${TILE_NAMES.length} 个（必需 ${REQUIRED_TILES.length} 个全部覆盖）`);
  console.log(`  palette    ${usedColors.length}/48 色（硬 alpha，无半透明）`);
}

if (require.main === module) main();

module.exports = {
  main,
  buildAtlas,
  TILE,
  COLS,
  TILE_NAMES,
  REQUIRED_TILES,
  PALETTE_HEX,
};
