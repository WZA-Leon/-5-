'use strict';
/* ==========================================================================
   生成像素 UI 组件图集（零依赖，纯 Node + tools/lib）

   产物：
     assets/ui/atlas.png   无间距排布、硬 alpha 的 UI 组件图集
     assets/ui/atlas.json  { tiles:{name:[x,y,w,h]}, slices:{name:{rect,border}} }

   风格：与 8-bit 皮肤 / 场景瓦片一致——硬边、无圆角、无渐变模糊；
   1px 深色描边 + 1px 高光；面板「外框 2px + 内高光 1px」；
   button_active / button_primary_active 为按下态（下沉 / 内阴影）。

   确定性：无 Math.random / Date；所有像素手工或按固定规则绘制，
   同一 Node 版本连跑两次字节级一致。固定调色板 ≤48 色，生成时断言。

   用法:
     node tools/gen_ui.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { Image } = require('./lib/image');
const { writeImage } = require('./lib/io');
const { ROOT } = require('./lib/paths');

const OUT_DIR = path.join(ROOT, 'assets', 'ui');
const SLICE_DIR = path.join(OUT_DIR, 'slices');
const MAX_ATLAS_W = 240;

/* --------------------------------------------------------------- 调色板 --- */
/* 与现有 UI 皮肤对齐：--ui-ink / --ui-paper / --ui-accent / --pixel-ring / --pixel-edge */
const PALETTE = [
  ['ink', '#0b0c18'], // 1px 深色描边（--pixel-edge）
  ['ink2', '#181a2e'], // 深海军蓝阴影
  ['ink3', '#22243a'], // 主墨色（--ui-ink）
  ['navy', '#2a2e58'], // 深蓝面板框
  ['navy_d', '#1a1c38'], // 深面板底
  ['navy_l', '#3a4070'], // 深面板高光
  ['paper', '#fdfbf6'], // 纸白（--ui-paper）
  ['paper_l', '#ffffff'], // 高光白
  ['paper_d', '#ece8dc'], // 纸暗部
  ['paper_dd', '#d8d2c2'], // 纸阴影
  ['paper_ddd', '#b9b2a1'], // 纸深阴影
  ['gray', '#8b8fa6'],
  ['gray_l', '#b6bacd'],
  ['gray_d', '#5d6178'],
  ['gray_dd', '#3f4358'],
  ['gold', '#ffd166'], // --pixel-ring
  ['gold_l', '#ffe6a3'],
  ['gold_d', '#d9a83c'],
  ['gold_dd', '#a97a22'],
  ['red', '#e8474a'], // --ui-accent
  ['red_l', '#ff7a7c'],
  ['red_d', '#b32b30'],
  ['red_dd', '#7e1c21'],
  ['green', '#5fbf6a'],
  ['green_l', '#8ee08f'],
  ['green_d', '#3d8f4a'],
  ['green_dd', '#28602f'],
  ['blue', '#5b8fd6'],
  ['blue_l', '#8fb8ee'],
  ['blue_d', '#3a67a3'],
  ['blue_dd', '#254a7a'],
  ['orange', '#ff9d5c'],
  ['blush', '#fff1f0'], // danger 底色
  ['blush_d', '#f0cdcd'],
  ['purple', '#9a7ac4'],
  ['purple_d', '#6e5694'],
];

const C = new Proxy(Object.create(null), {
  get(target, key) {
    if (!(key in target)) throw new Error(`未知 UI 调色板颜色：${String(key)}`);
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
}

/** 画 thickness 层由外向内缩进的矩形环 */
function ring(s, x, y, w, h, t, c) {
  for (let k = 0; k < t; k++) {
    s.hline(x + k, x + w - 1 - k, y + k, c);
    s.hline(x + k, x + w - 1 - k, y + h - 1 - k, c);
    s.vline(x + k, y + k, y + h - 1 - k, c);
    s.vline(x + w - 1 - k, y + k, y + h - 1 - k, c);
  }
}

/** 给透明像素描 1px 深色边（图标用） */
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

/** 粗线段（用于对勾 / 叉 / 斜线）：按到线段距离填充 */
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

/* ------------------------------------------------------- 9-slice 组件 --- */
/* 所有 9-slice 的中心区域都是纯色/纯规则填充，拉伸时不会糊、不会变形。 */

/** 亮色面板：外框 2px + 内高光 1px + 纸白填充 + 四角铆钉 */
function paintPanel(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, C.paper_ddd);
  ring(s, 3, 3, w - 6, h - 6, 1, C.paper_l);
  s.rect(4, 4, w - 8, h - 8, C.paper);
  for (const [x, y] of [
    [3, 3],
    [w - 4, 3],
    [3, h - 4],
    [w - 4, h - 4],
  ]) {
    s.set(x, y, C.gold_d);
  }
}

/** 深色面板（对话框/HUD 底板） */
function paintPanelDark(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, C.navy);
  ring(s, 3, 3, w - 6, h - 6, 1, C.navy_l);
  s.rect(4, 4, w - 8, h - 8, C.navy_d);
  for (const [x, y] of [
    [3, 3],
    [w - 4, 3],
    [3, h - 4],
    [w - 4, h - 4],
  ]) {
    s.set(x, y, C.gold_d);
  }
}

/** 内凹面板（列表底 / 输入框底） */
function paintPanelInset(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  for (let t = 1; t <= 2; t++) {
    s.hline(t, w - 1 - t, t, C.paper_ddd); // 上阴影
    s.vline(t, t, h - 1 - t, C.paper_ddd); // 左阴影
    s.hline(t, w - 1 - t, h - 1 - t, C.paper_l); // 下高光
    s.vline(w - 1 - t, t, h - 1 - t, C.paper_l); // 右高光
  }
  s.rect(3, 3, w - 6, h - 6, C.paper_d);
}

/** 通用按钮：2px 深框 + 1px 斜角高光/阴影 + 平填充 */
function paintButtonFace(s, face, frame, light, shadow) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, frame);
  s.hline(3, w - 4, 3, light);
  s.vline(3, 3, h - 4, light);
  s.hline(3, w - 4, h - 4, shadow);
  s.vline(w - 4, 3, h - 4, shadow);
  s.rect(4, 4, w - 8, h - 8, face);
}

/** 按下态按钮：上半内阴影 2px + 下半高光 1px，视觉下沉 */
function paintButtonPressed(s, face, frame, light, dark) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, frame);
  // 顶部/左侧内阴影（2px）
  s.hline(3, w - 4, 3, dark);
  s.hline(3, w - 4, 4, dark);
  s.vline(3, 3, h - 4, dark);
  s.vline(4, 4, h - 5, dark);
  // 底部/右侧高光（1px）
  s.hline(4, w - 5, h - 4, light);
  s.vline(w - 4, 4, h - 4, light);
  s.rect(5, 5, w - 10, h - 9, face);
}

function paintButton(s) {
  paintButtonFace(s, C.paper, C.ink3, C.paper_l, C.paper_dd);
}
function paintButtonHover(s) {
  // hover：更亮的纸面 + 金色上/左高光，和普通按钮区分开
  paintButtonFace(s, C.paper_l, C.ink3, C.gold_l, C.paper_d);
}
function paintButtonActive(s) {
  paintButtonPressed(s, C.paper_d, C.ink3, C.paper_l, C.ink2);
}
function paintButtonPrimary(s) {
  paintButtonFace(s, C.red, C.red_dd, C.red_l, C.red_d);
}
function paintButtonPrimaryActive(s) {
  paintButtonPressed(s, C.red_d, C.red_dd, C.red_l, C.red_dd);
}
function paintButtonDanger(s) {
  paintButtonFace(s, C.blush, C.red, C.paper_l, C.blush_d);
}

/** 键帽：灰框 + 纸面 + 底部键程阴影 */
function paintKeycap(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, C.gray_d);
  s.hline(3, w - 4, 3, C.paper_l);
  s.vline(3, 3, h - 4, C.paper_l);
  s.hline(3, w - 4, h - 4, C.gray_dd);
  s.vline(w - 4, 3, h - 4, C.gray_dd);
  s.hline(3, w - 4, h - 3, C.gray_dd);
  s.rect(4, 4, w - 8, h - 7, C.paper);
}

/** Toast / 深色提示条：深底 + 亮内沿 */
function paintToast(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  ring(s, 1, 1, w - 2, h - 2, 2, C.navy);
  ring(s, 3, 3, w - 6, h - 6, 1, C.navy_l);
  s.rect(4, 4, w - 8, h - 8, C.navy_d);
}

/** 进度条槽：深色内凹 */
function paintBarTrack(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  s.hline(1, w - 2, 1, C.ink2);
  s.hline(1, w - 2, h - 2, C.gray_d);
  s.vline(1, 1, h - 2, C.ink2);
  s.vline(w - 2, 1, h - 2, C.gray_d);
  s.rect(2, 2, w - 4, h - 4, C.ink3);
}

/** 进度条填充：主色平填充 + 上下亮/暗边 */
function paintBarFill(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.red);
  s.hline(0, w - 1, 0, C.red_l);
  s.hline(0, w - 1, h - 1, C.red_d);
}

/* -------------------------------------------------------------- 图标 --- */
/* 统一：纸白/主题色填充 + 1px 深色描边（addOutline 生成），在浅/深背景都能读。 */

function paintIconPlay(s) {
  for (let y = 3; y <= 12; y++) {
    const t = 1 - Math.abs(y - 7.5) / 4.5;
    const xEnd = Math.round(5 + 6 * t);
    s.hline(5, xEnd, y, C.paper_l);
  }
  addOutline(s);
}

function paintIconSoundOn(s) {
  const f = C.paper_l;
  s.rect(2, 6, 4, 4, f); // 喇叭箱体
  for (let y = 3; y <= 12; y++) {
    const t = 1 - Math.abs(y - 7.5) / 4.5;
    s.hline(6, Math.round(6 + 4 * t), y, f); // 喇叭口
  }
  // 两道声波
  const wave1 = [
    [11, 5],
    [12, 6],
    [12, 7],
    [11, 8],
  ];
  const wave2 = [
    [13, 4],
    [14, 5],
    [14, 6],
    [14, 7],
    [13, 8],
  ];
  for (const [x, y] of wave1.concat(wave2)) s.set(x, y, f);
  addOutline(s);
}

function paintIconSoundOff(s) {
  const f = C.paper_l;
  s.rect(2, 6, 4, 4, f);
  for (let y = 3; y <= 12; y++) {
    const t = 1 - Math.abs(y - 7.5) / 4.5;
    s.hline(6, Math.round(6 + 4 * t), y, f);
  }
  addOutline(s);
  // 红色叉号盖在声波位置（比声波更大，明确表示静音）
  thickLine(s, 10, 4, 14, 9, C.red, 0.6);
  thickLine(s, 14, 4, 10, 9, C.red, 0.6);
  addOutline(s, C.ink);
}

function paintIconFullscreen(s) {
  const f = C.paper_l;
  // 四个角框（2px 粗，留 2px 边距）
  s.rect(2, 2, 5, 2, f);
  s.rect(2, 2, 2, 5, f);
  s.rect(9, 2, 5, 2, f);
  s.rect(12, 2, 2, 5, f);
  s.rect(2, 12, 5, 2, f);
  s.rect(2, 9, 2, 5, f);
  s.rect(9, 12, 5, 2, f);
  s.rect(12, 9, 2, 5, f);
  addOutline(s);
}

function paintIconMenu(s) {
  const f = C.paper_l;
  s.rect(3, 4, 10, 2, f);
  s.rect(3, 7, 10, 2, f);
  s.rect(3, 10, 10, 2, f);
  addOutline(s);
}

function paintIconStar(s, fill, hi) {
  const mask = [
    '................',
    '................',
    '.......##.......',
    '......####......',
    '......####......',
    '.....######.....',
    '.....######.....',
    '################',
    '.##############.',
    '..############..',
    '...##########...',
    '...##########...',
    '..####....####..',
    '..###......###..',
    '..##........##..',
    '................',
  ];
  if (mask.length !== 16 || mask.some((r) => r.length !== 16)) throw new Error('star mask 尺寸错误');
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (mask[y][x] !== '#') continue;
      s.set(x, y, hi && y <= 5 && x <= 8 ? hi : fill);
    }
  }
  addOutline(s);
}

function paintIconLock(s) {
  const f = C.paper_l;
  // 锁梁（2px 粗 U 形）
  s.rect(5, 2, 6, 2, f);
  s.rect(4, 3, 2, 5, f);
  s.rect(10, 3, 2, 5, f);
  // 锁体
  s.rect(3, 7, 10, 7, f);
  // 锁孔
  s.rect(7, 9, 2, 3, C.ink);
  addOutline(s);
}

function paintIconClock(s) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const d2 = dx * dx + dy * dy;
      if (d2 > 42) continue;
      if (d2 > 33) s.set(x, y, C.ink);
      else s.set(x, y, C.paper_l);
    }
  }
  // 刻度
  for (const [x, y] of [
    [7, 3],
    [12, 7],
    [7, 12],
    [3, 7],
  ]) {
    s.set(x, y, C.ink2);
  }
  // 指针
  s.vline(7, 4, 7, C.ink);
  s.hline(7, 10, 7, C.ink);
  s.set(7, 7, C.red);
  addOutline(s);
}

function paintArrow(s, dir) {
  const f = C.paper_l;
  if (dir === 'right' || dir === 'left') {
    const right = dir === 'right';
    // 杆
    for (let x = 3; x <= 9; x++) {
      s.set(right ? x : x + 4, 7, f);
      s.set(right ? x : x + 4, 8, f);
    }
    // 箭头
    for (let y = 3; y <= 12; y++) {
      const t = 1 - Math.abs(y - 7.5) / 4.5;
      const len = Math.round(t * 5);
      const base = right ? 9 : 7;
      if (right) s.hline(base, base + len, y, f);
      else s.hline(base - len, base, y, f);
    }
  } else {
    const down = dir === 'down';
    for (let y = 3; y <= 9; y++) {
      s.set(7, down ? y : y + 4, f);
      s.set(8, down ? y : y + 4, f);
    }
    for (let x = 3; x <= 12; x++) {
      const t = 1 - Math.abs(x - 7.5) / 4.5;
      const len = Math.round(t * 5);
      const base = down ? 9 : 7;
      if (down) s.vline(x, base, base + len, f);
      else s.vline(x, base - len, base, f);
    }
  }
  addOutline(s);
}

function paintIconCheck(s) {
  thickLine(s, 3, 8, 7, 12, C.green, 1);
  thickLine(s, 7, 12, 13, 3, C.green, 1);
  addOutline(s);
}

function paintIconClose(s) {
  thickLine(s, 3, 3, 12, 12, C.red, 1);
  thickLine(s, 12, 3, 3, 12, C.red, 1);
  addOutline(s);
}

function paintSwitch(s, on) {
  const track = on ? C.green_d : C.gray_d;
  const light = on ? C.green : C.gray_l;
  s.box(1, 4, 14, 8, C.ink);
  s.rect(2, 5, 12, 6, track);
  s.hline(2, 13, 5, light);
  // 滑钮
  const kx = on ? 8 : 2;
  s.box(kx, 4, 6, 8, C.ink);
  s.rect(kx + 1, 5, 4, 6, C.paper_l);
  s.hline(kx + 1, kx + 4, 5, C.paper);
  s.hline(kx + 1, kx + 4, 10, C.paper_dd);
}

function paintSeg(s, on) {
  s.rect(0, 0, 16, 16, on ? C.red : C.paper);
  s.box(0, 0, 16, 16, C.ink);
  if (on) {
    s.hline(1, 14, 1, C.red_l);
    s.hline(1, 14, 14, C.red_d);
    ring(s, 1, 1, 14, 14, 1, C.red_d);
  } else {
    s.hline(1, 14, 1, C.paper_l);
    s.hline(1, 14, 14, C.paper_dd);
    ring(s, 1, 1, 14, 14, 1, C.paper_dd);
  }
}

/** 32×32 logo：像素时钟徽标（金圈 + 纸盘 + 指针） */
function paintLogoMark(s) {
  const cx = 15.5;
  const cy = 15.5;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > 182) continue; // r≈13.5
      if (d2 > 156) s.set(x, y, C.ink); // 外描边
      else if (d2 > 104) s.set(x, y, C.gold); // 金圈
      else if (d2 > 90) s.set(x, y, C.gold_l); // 内高光
      else s.set(x, y, C.paper); // 表盘
    }
  }
  // 刻度
  for (const [x, y] of [
    [15, 6],
    [15, 7],
    [25, 15],
    [24, 15],
    [15, 25],
    [15, 24],
    [6, 15],
    [7, 15],
  ]) {
    s.set(x, y, C.ink3);
  }
  // 指针（2px 粗）
  s.vline(15, 9, 16, C.ink3);
  s.vline(16, 9, 16, C.ink3);
  s.hline(15, 22, 15, C.ink3);
  s.hline(15, 22, 16, C.ink3);
  // 中心与红色秒点
  s.rect(14, 14, 4, 4, C.red);
  s.set(15, 14, C.red_l);
  addOutline(s);
}

function paintIconStarOn(s) {
  paintIconStar(s, C.gold, C.gold_l);
}
function paintIconStarOff(s) {
  paintIconStar(s, C.gray_d, C.gray);
}

/** 安装 / 下载：向下箭头 + 托盘 */
function paintIconInstall(s) {
  const f = C.paper_l;
  s.rect(6, 2, 4, 6, f); // 箭杆
  // 向下箭头三角
  for (let y = 8; y <= 12; y++) {
    const t = (12 - y) / 4;
    const half = Math.round(1 + 4 * t);
    s.hline(8 - half, 7 + half, y, f);
  }
  // 托盘
  s.rect(2, 13, 12, 2, f);
  s.vline(2, 11, 13, f);
  s.vline(13, 11, 13, f);
  addOutline(s);
}

/** 方向键（左/右）：32×32 像素按键 */
function paintPadIcon(s, dir) {
  s.rect(1, 1, 30, 30, C.ink);
  s.rect(2, 2, 28, 28, C.ink3);
  s.rect(3, 3, 26, 26, C.paper);
  s.hline(3, 28, 3, C.paper_l);
  s.vline(3, 3, 28, C.paper_l);
  s.hline(3, 28, 28, C.paper_dd);
  s.vline(28, 3, 28, C.paper_dd);
  const f = C.ink3;
  if (dir === 'left') {
    s.rect(15, 13, 10, 6, f);
    for (let y = 6; y <= 25; y++) {
      const t = 1 - Math.abs(y - 15.5) / 9.5;
      s.hline(15 - Math.round(t * 9), 15, y, f);
    }
  } else {
    s.rect(7, 13, 10, 6, f);
    for (let y = 6; y <= 25; y++) {
      const t = 1 - Math.abs(y - 15.5) / 9.5;
      s.hline(17, 17 + Math.round(t * 9), y, f);
    }
  }
}

/** 交互键（E 键帽） */
function paintIconActionKey(s) {
  s.rect(1, 2, 14, 12, C.ink);
  s.rect(2, 3, 12, 9, C.gray_d);
  s.rect(3, 4, 10, 7, C.paper);
  s.hline(3, 12, 4, C.paper_l);
  s.hline(3, 12, 10, C.paper_dd);
  const E = ['11111', '10000', '10000', '11110', '10000', '10000', '11111'];
  for (let ry = 0; ry < 7; ry++) {
    for (let rx = 0; rx < 5; rx++) {
      if (E[ry][rx] === '1') s.set(5 + rx, 4 + ry, C.ink3);
    }
  }
  addOutline(s);
}

/** 暂停：两根竖条 */
function paintIconPause(s) {
  const f = C.paper_l;
  s.rect(4, 3, 3, 10, f);
  s.rect(9, 3, 3, 10, f);
  addOutline(s);
}

/** 滚动条槽（9-slice）：深色内凹 */
function paintScrollbarTrack(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.ink);
  s.hline(1, w - 2, 1, C.ink2);
  s.vline(1, 1, h - 2, C.ink2);
  s.hline(1, w - 2, h - 2, C.gray_d);
  s.vline(w - 2, 1, h - 2, C.gray_d);
  s.rect(2, 2, w - 4, h - 4, C.ink3);
}

/** 滚动条滑块（9-slice）：8px 宽金属条，竖向可拉伸 */
function paintScrollbarThumb(s) {
  const { w, h } = s;
  s.rect(0, 0, w, h, C.gray);
  s.vline(0, 0, h - 1, C.ink);
  s.vline(w - 1, 0, h - 1, C.ink);
  s.vline(1, 0, h - 1, C.gray_l);
  s.vline(w - 2, 0, h - 1, C.gray_d);
  s.hline(0, w - 1, 0, C.ink);
  s.hline(0, w - 1, 1, C.gray_l);
  s.hline(0, w - 1, h - 2, C.gray_d);
  s.hline(0, w - 1, h - 1, C.ink);
}

/* ------------------------------------------------------- 元素定义 --- */
/* [name, w, h, painter] */
const SLICE_DEFS = [
  ['panel', 32, 32, [8, 8, 8, 8], paintPanel],
  ['panel_dark', 32, 32, [8, 8, 8, 8], paintPanelDark],
  ['panel_inset', 32, 32, [8, 8, 8, 8], paintPanelInset],
  ['button', 48, 24, [8, 8, 8, 8], paintButton],
  ['button_hover', 48, 24, [8, 8, 8, 8], paintButtonHover],
  ['button_active', 48, 24, [8, 8, 8, 8], paintButtonActive],
  ['button_primary', 48, 24, [8, 8, 8, 8], paintButtonPrimary],
  ['button_primary_active', 48, 24, [8, 8, 8, 8], paintButtonPrimaryActive],
  ['button_danger', 48, 24, [8, 8, 8, 8], paintButtonDanger],
  ['keycap', 24, 24, [6, 6, 6, 6], paintKeycap],
  ['toast', 48, 24, [8, 8, 8, 8], paintToast],
  ['bar_track', 48, 16, [4, 8, 4, 8], paintBarTrack],
  ['bar_fill', 48, 16, [4, 8, 4, 8], paintBarFill],
  ['scrollbar_track', 16, 16, [4, 4, 4, 4], paintScrollbarTrack],
  ['scrollbar_thumb', 8, 24, [4, 4, 4, 4], paintScrollbarThumb],
];

const TILE_DEFS = [
  ['icon_play', 16, 16, paintIconPlay],
  ['icon_sound_on', 16, 16, paintIconSoundOn],
  ['icon_sound_off', 16, 16, paintIconSoundOff],
  ['icon_fullscreen', 16, 16, paintIconFullscreen],
  ['icon_menu', 16, 16, paintIconMenu],
  ['icon_star_on', 16, 16, paintIconStarOn],
  ['icon_star_off', 16, 16, paintIconStarOff],
  ['icon_lock', 16, 16, paintIconLock],
  ['icon_clock', 16, 16, paintIconClock],
  ['icon_arrow_left', 16, 16, (s) => paintArrow(s, 'left')],
  ['icon_arrow_right', 16, 16, (s) => paintArrow(s, 'right')],
  ['icon_arrow_up', 16, 16, (s) => paintArrow(s, 'up')],
  ['icon_arrow_down', 16, 16, (s) => paintArrow(s, 'down')],
  ['icon_check', 16, 16, paintIconCheck],
  ['icon_close', 16, 16, paintIconClose],
  ['switch_on', 16, 16, (s) => paintSwitch(s, true)],
  ['switch_off', 16, 16, (s) => paintSwitch(s, false)],
  ['seg_on', 16, 16, (s) => paintSeg(s, true)],
  ['seg_off', 16, 16, (s) => paintSeg(s, false)],
  ['logo_mark', 32, 32, paintLogoMark],
  ['icon_install', 16, 16, paintIconInstall],
  ['icon_pad_left', 32, 32, (s) => paintPadIcon(s, 'left')],
  ['icon_pad_right', 32, 32, (s) => paintPadIcon(s, 'right')],
  ['icon_action_key', 16, 16, paintIconActionKey],
  ['icon_pause', 16, 16, paintIconPause],
];

/** 显式布局：按行排列，行内紧凑无间距；行高取该行最大高度 */
const LAYOUT = [
  ['panel', 'panel_dark', 'panel_inset', 'logo_mark'],
  ['button', 'button_hover', 'button_active', 'button_primary', 'button_primary_active'],
  ['button_danger', 'toast', 'keycap'],
  ['bar_track', 'bar_fill', 'icon_play', 'icon_sound_on', 'icon_sound_off', 'icon_fullscreen', 'icon_menu'],
  [
    'icon_star_on',
    'icon_star_off',
    'icon_lock',
    'icon_clock',
    'icon_arrow_left',
    'icon_arrow_right',
    'icon_arrow_up',
    'icon_arrow_down',
    'icon_check',
    'icon_close',
  ],
  ['switch_on', 'switch_off', 'seg_on', 'seg_off'],
  // 追加行：只加在末尾，已有 rect 一律不动（ui-home 已按现有 rect 引用）
  ['icon_pad_left', 'icon_pad_right', 'scrollbar_thumb', 'scrollbar_track', 'icon_install', 'icon_action_key', 'icon_pause'],
];

const REQUIRED_SLICES = SLICE_DEFS.map(([name]) => name);
const REQUIRED_TILES = TILE_DEFS.map(([name]) => name);

/* ------------------------------------------------------------ 构建 --- */
function buildAtlas() {
  const defs = new Map();
  for (const [name, w, h, border, paint] of SLICE_DEFS) defs.set(name, { kind: 'slice', w, h, border, paint });
  for (const [name, w, h, paint] of TILE_DEFS) defs.set(name, { kind: 'tile', w, h, paint });

  // 布局 → rect
  const rects = new Map();
  let y = 0;
  let atlasW = 0;
  for (const row of LAYOUT) {
    let x = 0;
    let rowH = 0;
    for (const name of row) {
      const d = defs.get(name);
      if (!d) throw new Error(`LAYOUT 引用了未定义元素：${name}`);
      if (rects.has(name)) throw new Error(`元素重复布局：${name}`);
      rects.set(name, [x, y, d.w, d.h]);
      x += d.w;
      rowH = Math.max(rowH, d.h);
    }
    if (x > MAX_ATLAS_W) throw new Error(`行宽 ${x} 超出 ${MAX_ATLAS_W}`);
    atlasW = Math.max(atlasW, x);
    y += rowH;
  }
  for (const name of defs.keys()) {
    if (!rects.has(name)) throw new Error(`元素未布局：${name}`);
  }
  const atlasH = y;

  const atlas = new Image(atlasW, atlasH);
  const used = new Set();
  const tilesJson = {};
  const slicesJson = {};

  for (const [name, d] of defs) {
    const [rx, ry, rw, rh] = rects.get(name);
    if (rw !== d.w || rh !== d.h) throw new Error(`尺寸不一致：${name}`);
    const s = new Surface(d.w, d.h);
    d.paint(s);
    // 硬 alpha 检查 + 写入 atlas
    for (let j = 0; j < d.h; j++) {
      for (let i = 0; i < d.w; i++) {
        const idx = s.px[j * d.w + i];
        if (idx === EMPTY) continue;
        if (idx < 0 || idx >= PALETTE.length) throw new Error(`${name} 使用越界颜色 ${idx}`);
        used.add(idx);
        const rgb = PALETTE_RGB[idx];
        atlas.set(rx + i, ry + j, [rgb[0], rgb[1], rgb[2], 255]);
      }
    }
    if (d.kind === 'slice') {
      const [bt, br, bb, bl] = d.border;
      if (bt * 2 > d.h || bb * 2 > d.h || bl * 2 > d.w || br * 2 > d.w) {
        throw new Error(`${name} border 超过边长一半`);
      }
      if (bt + bb > d.h || bl + br > d.w) throw new Error(`${name} border 无内容区`);
      slicesJson[name] = { rect: [rx, ry, rw, rh], border: d.border };
    } else {
      if (d.w !== d.h || (d.w !== 16 && d.w !== 32)) throw new Error(`固定瓦片 ${name} 尺寸非法`);
      tilesJson[name] = [rx, ry, rw, rh];
    }
  }

  // atlas 整体断言
  for (let i = 3; i < atlas.data.length; i += 4) {
    const a = atlas.data[i];
    if (a !== 0 && a !== 255) throw new Error('存在半透明像素');
  }
  if (atlasW % 1 || atlasH % 1) throw new Error('atlas 尺寸非整数');
  if (used.size > 48) throw new Error(`使用 ${used.size} 色 > 48`);

  // 非重叠断言
  const all = [...Object.values(tilesJson), ...Object.values(slicesJson).map((o) => o.rect)];
  for (let i = 0; i < all.length; i++) {
    const a = all[i];
    for (let j = i + 1; j < all.length; j++) {
      const b = all[j];
      const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
      const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
      if (ix > 0 && iy > 0) throw new Error(`矩形重叠：${a} / ${b}`);
    }
  }

  return {
    atlas,
    width: atlasW,
    height: atlasH,
    tilesJson,
    slicesJson,
    usedColors: [...used].sort((a, b) => a - b),
  };
}

function serializeJson(tiles, slices) {
  const lines = ['{', '  "tiles": {'];
  const tileNames = Object.keys(tiles);
  tileNames.forEach((name, i) => {
    const r = tiles[name];
    lines.push(`    ${JSON.stringify(name)}: [${r.join(', ')}]${i === tileNames.length - 1 ? '' : ','}`);
  });
  lines.push('  },', '  "slices": {');
  const sliceNames = Object.keys(slices);
  sliceNames.forEach((name, i) => {
    const s = slices[name];
    lines.push(
      `    ${JSON.stringify(name)}: { "rect": [${s.rect.join(', ')}], "border": [${s.border.join(', ')}] }${
        i === sliceNames.length - 1 ? '' : ','
      }`
    );
  });
  lines.push('  }', '}', '');
  return lines.join('\n');
}

function main() {
  const { atlas, width, height, tilesJson, slicesJson, usedColors } = buildAtlas();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pngPath = path.join(OUT_DIR, 'atlas.png');
  const jsonPath = path.join(OUT_DIR, 'atlas.json');
  writeImage(pngPath, atlas, { level: 6 });
  fs.writeFileSync(jsonPath, serializeJson(tilesJson, slicesJson));

  const png = fs.readFileSync(pngPath);
  const jsonBuf = fs.readFileSync(jsonPath);

  // 逐 slice 导出独立 PNG（1:1 裁切、无 padding、硬 alpha），供 file 协议下 CSS border-image 使用
  fs.mkdirSync(SLICE_DIR, { recursive: true });
  const sliceFiles = [];
  for (const [name, o] of Object.entries(slicesJson)) {
    const [x, y, w, h] = o.rect;
    const img = atlas.crop(x, y, w, h);
    const file = path.join(SLICE_DIR, `${name}.png`);
    writeImage(file, img, { level: 6 });
    sliceFiles.push({ name, w, h, bytes: fs.statSync(file).size });
  }
  // 清掉已经不在 slices 里的旧 PNG，保证目录内容与 atlas.json 一致
  const keep = new Set(sliceFiles.map((f) => `${f.name}.png`));
  for (const entry of fs.readdirSync(SLICE_DIR)) {
    if (entry.endsWith('.png') && !keep.has(entry)) fs.rmSync(path.join(SLICE_DIR, entry));
  }
  const sliceBytes = sliceFiles.reduce((sum, f) => sum + f.bytes, 0);

  console.log(`ui -> ${path.relative(ROOT, pngPath)}`);
  console.log(`  atlas    ${width}x${height}px  slices=${REQUIRED_SLICES.length} tiles=${REQUIRED_TILES.length}`);
  console.log(`  png      ${png.length} bytes  sha256=${crypto.createHash('sha256').update(png).digest('hex')}`);
  console.log(`  json     ${jsonBuf.length} bytes  sha256=${crypto.createHash('sha256').update(jsonBuf).digest('hex')}`);
  console.log(`  palette  ${usedColors.length}/${PALETTE.length} 色（上限 48，硬 alpha）`);
  console.log(`  slices   ${sliceFiles.length} 张独立 PNG -> ${path.relative(ROOT, SLICE_DIR)}/  共 ${sliceBytes} bytes`);
  for (const f of sliceFiles) {
    console.log(`  slice    ${f.name.padEnd(22)} ${f.w}x${f.h}  ${f.bytes} bytes`);
  }
}

if (require.main === module) main();

module.exports = {
  main,
  buildAtlas,
  serializeJson,
  PALETTE_HEX,
  REQUIRED_SLICES,
  REQUIRED_TILES,
  SLICE_DEFS,
  TILE_DEFS,
  SLICE_DIR,
};
