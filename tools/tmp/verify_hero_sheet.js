'use strict';
/*
 * hero 精灵表验收闸门（pixel caliber / 4x4 像素块口径）
 *
 * 背景
 *   新交付物按 4x4 像素块像素化：每格 320x460 由 80x115 个色块放大而成，
 *   因此块内 16 个像素的 RGBA 必须完全相同、全表半透明像素为 0、
 *   调色板很小（<= 48 色）。旧的 AA（抗锯齿）美术在这些判据下必然大面积
 *   FAIL，这是预期的：本脚本是给 Lead 换图之后的一键验收闸门，不是给旧图上滤镜。
 *
 * 用法
 *   node tools/tmp/verify_hero_sheet.js                     # 表格 + 末尾 metrics JSON
 *   node tools/tmp/verify_hero_sheet.js --json              # 只输出 JSON（stdout）
 *   node tools/tmp/verify_hero_sheet.js --json --out x.json # 顺便落盘（推荐，避免 PowerShell > 写 UTF-16）
 *   node tools/tmp/verify_hero_sheet.js --sheet other.png   # 换输入图
 *   node tools/tmp/verify_hero_sheet.js --block8=warn       # k=8 对齐降级为 WARN（见下）
 *
 * 退出码
 *   0 = PASS（允许有 WARN）；1 = 任何 FAIL；2 = 参数/读图错误
 *
 * 关于 k=8 与 --block8
 *   320/4=80、460/4=115 都是整数，4 像素化下 k=2/k=4 必然全一致。
 *   但 460 = 8*57 + 4，k=8 无法整除高度，且“4 对齐”并不蕴含“8 对齐”：
 *   跨色块边界的 8x8 块天然不一致（实测 4px 参考样本 k8 一致性仅 0.708）。
 *   所以 k=8 默认降级为 WARN；若确实要求 8 对齐，用 --block8=strict。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readImage, connectedComponents } = require('../lib');

/* ---------------- 固定几何 ---------------- */
const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_SHEET = path.join(ROOT, 'assets', 'hero.png');
const WEBP_PATH = path.join(ROOT, 'assets', 'hero.webp');

const CELL_W = 320;
const CELL_H = 460;
const EXP_COLS = 17;
const EXP_ROWS = 2;
const GROUND_EDGE = 452; // 地线：脚底下沿 (maxOpaqueY+1) 必须正好是 452
/* 4px 块对齐时块行 4k 覆盖 y=4k..4k+3，最底部不透明行只能是 4k+3。
   要让下沿=452 就必须 footY=451；footY=452 在 4px 网格下不可达（452 % 4 === 0），
   文档/告警里统一按“footY=451、下沿=452”说，别再让后来者去追 452。 */
const GROUND_ROW = GROUND_EDGE - 1; // = 451
const GROUND_Y = GROUND_EDGE; // 兼容旧引用：历史说法“脚底 y=452”指的就是地线
const BAND_H = 24; // “最低 24 像素带”用于近似落脚点
const BLOCK_SCALE = 4; // 声称的像素块尺度
const PROBE_SIZES = [2, 3, 4, 5, 6, 8, 16]; // 用于交叉验证块尺度
const COLOR_CAP = 1000000; // 颜色集合上限，防止照片类输入吃光内存

const GATE = {
  /* 1) 结构 */
  expectWidth: EXP_COLS * CELL_W,
  expectHeight: EXP_ROWS * CELL_H,
  expectCells: EXP_COLS * EXP_ROWS,
  /* 2) 像素块对齐 */
  blockScale: BLOCK_SCALE,
  blockMustExact: [2, 4], // 必须 1.0（硬）
  blockStrictList: [8], // 默认降级为 WARN（--block8=strict 可改回硬 FAIL）
  blockProbeList: [3, 5, 6], // 至少要有一个 < 1，用来证明块尺度确实是 4
  /* 3) 调色板 / alpha */
  maxDistinctColors: 1024, // 硬线（4px 像素化 + 柔和调色板的合理上界）
  targetDistinctColors: 48, // 目标线：超过则 WARN（Lead 期望值）
  maxSemiRatio: 0.001, // 半透明像素占比硬线 0.1%
  minEdgeCoverage: 0.9, // alpha 边缘平均覆盖硬线（像素化硬边≈1.0，AA 会明显低）
  /* 4) 着地（拍板：下沿必须 452，且最底部不透明行必须 451） */
  groundY: GROUND_EDGE, // 地线 452
  groundRow: GROUND_ROW, // maxOpaqueY 必须 = 451
  groundBottomEdge: GROUND_EDGE, // maxOpaqueY + 1 必须 = 452
  groundSpreadMaxPx: 1, // 行内极差 0~1 允许
  /* 5) 稳定性 */
  footDriftWarnPx: 1, // 行内 footY 极差 0~1 → PASS，1 以上 WARN
  footDriftFailPx: 2, // > 2 → FAIL
  bboxJitterMaxPx: 3, // 相邻帧 bbox y0/y1 抖动上限（硬）
  /* 6) 镜像 */
  mirrorDiffMaxPx: 0,
  /* 7) 循环闭合（仅 WARN） */
  loopIouWarn: 0.6,
  /* 8) 产物 */
  webpMustBeNewer: true,
  /* 9) 部件完整性 / 帧去重（Lead 拍板新增，默认开启，硬 FAIL） */
  componentsPerCellMax: 1, // 每格 alpha>0 的 4 邻接连通域必须只有 1 个
  requireDistinctFrames: true, // col1..16 必须两两不同
  patchRatioMin: 50, // 主块/次块面积比诊断线（已被连通域判据覆盖，仅打印诊断）
  frameBellRunMin: 8, // 相邻帧 diff 序列出现 >=8 长的回文段 → WARN（原地来回晃）
};

const GATE_RESULT_PATH = path.join(__dirname, 'gate_result.json');

/* ---------------- 小工具 ---------------- */
const round2 = (v) => Math.round(v * 100) / 100;
const round4 = (v) => Math.round(v * 10000) / 10000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function pad(value, width) {
  const s = value === null || value === undefined ? '-' : String(value);
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}
function padR(value, width) {
  const s = value === null || value === undefined ? '-' : String(value);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}
function pct(v) {
  return isNum(v) ? `${(v * 100).toFixed(2)}%` : '-';
}
function rate(v) {
  return isNum(v) ? v.toFixed(4) : '-';
}
/** 展示用路径：仓库内给相对路径，仓库外给绝对路径（不硬编码盘符） */
function displayPath(file) {
  const rel = path.relative(ROOT, file);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return file;
}
function safeStat(file) {
  try {
    const st = fs.statSync(file);
    return { exists: true, isFile: st.isFile(), bytes: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime.toISOString() };
  } catch {
    return { exists: false, isFile: false, bytes: null, mtimeMs: null, mtime: null };
  }
}
function sha256OfFile(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/* ---------------- 参数 ---------------- */
function printUsage() {
  console.log([
    'hero 精灵表验收闸门（像素化口径，硬 PASS/FAIL）',
    '',
    '用法:',
    '  node tools/tmp/verify_hero_sheet.js [选项]',
    '',
    '选项:',
    '  --json           只输出 JSON，不打印表格与 metrics 行',
    '  --out <path>     额外把报告写入文件（UTF-8 无 BOM；建议用它代替 shell 重定向）',
    '  --sheet <path>   覆盖输入图，默认 <repo>/assets/hero.png',
    '  --block8=warn    k=8 块对齐降级为 WARN（默认）',
    '  --block8=strict  k=8 块对齐按 FAIL 处理（仅当要求 8 整除时使用）',
    '  -h, --help       显示帮助',
    '',
    `期望 ${EXP_COLS}x${EXP_ROWS} 格、单格 ${CELL_W}x${CELL_H}、整表 ${EXP_COLS * CELL_W}x${EXP_ROWS * CELL_H}，格内脚底：maxOpaqueY=${GROUND_ROW} 且下沿=${GROUND_EDGE}`,
    `闸门结果始终写 ${displayPath(GATE_RESULT_PATH)}；退出码 0=PASS/1=FAIL/2=错误`,
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = { json: false, sheet: null, out: null, help: false, block8: 'warn' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--out' || arg === '--sheet') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个路径参数`);
      if (arg === '--out') opts.out = value; else opts.sheet = value;
      i++;
    } else if (arg.startsWith('--out=')) {
      const v = arg.slice('--out='.length);
      if (!v) throw new Error('--out 需要一个路径参数');
      opts.out = v;
    } else if (arg.startsWith('--sheet=')) {
      const v = arg.slice('--sheet='.length);
      if (!v) throw new Error('--sheet 需要一个路径参数');
      opts.sheet = v;
    } else if (arg.startsWith('--block8=')) {
      const v = arg.slice('--block8='.length);
      if (v !== 'warn' && v !== 'strict') throw new Error('--block8 只接受 warn 或 strict');
      opts.block8 = v;
    } else {
      throw new Error(`无法识别的参数: ${arg}`);
    }
  }
  return opts;
}

function resolveSheetPath(value) {
  if (!value) return DEFAULT_SHEET;
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(process.cwd(), value);
}

/* ---------------- 块对齐一致率 ---------------- */
/**
 * 计算一个矩形区域内 k x k 块的对齐一致率。
 * 只统计完整的 k x k 块（边缘不足 k 的余量单独报告，不参与判据）。
 * uniform = 块内 16 个像素的 RGBA 四个通道完全一致。
 */
function blockAlignment(data, stride, ox, oy, cw, ch, k) {
  const nx = Math.floor(cw / k);
  const ny = Math.floor(ch / k);
  let total = 0;
  let uniform = 0;
  let opaqueBlocks = 0;
  let opaqueUniform = 0;

  for (let by = 0; by < ny; by++) {
    for (let bx = 0; bx < nx; bx++) {
      const x0 = ox + bx * k;
      const y0 = oy + by * k;
      const p0 = y0 * stride + x0 * 4;
      const r = data[p0];
      const g = data[p0 + 1];
      const b = data[p0 + 2];
      const a = data[p0 + 3];
      let same = true;
      let anyOpaque = a > 0;
      for (let yy = 0; yy < k; yy++) {
        const rowBase = p0 + yy * stride;
        for (let xx = 0; xx < k; xx++) {
          const p = rowBase + xx * 4;
          if (data[p + 3] > 0) anyOpaque = true;
          if (same && (data[p] !== r || data[p + 1] !== g || data[p + 2] !== b || data[p + 3] !== a)) {
            same = false;
          }
        }
      }
      total++;
      if (same) uniform++;
      if (anyOpaque) {
        opaqueBlocks++;
        if (same) opaqueUniform++;
      }
    }
  }

  return {
    k,
    blocks: total,
    uniform,
    inconsistent: total - uniform,
    rate: total ? round4(uniform / total) : null,
    opaqueBlocks,
    opaqueUniform,
    opaqueRate: opaqueBlocks ? round4(opaqueUniform / opaqueBlocks) : null,
    coveredW: nx * k,
    coveredH: ny * k,
    // 余量：宽度/高度上不足一个完整块的像素带（不参与判据，仅说明覆盖范围）
    leftoverW: cw - nx * k,
    leftoverH: ch - ny * k,
  };
}

/* ---------------- 单格测量 ---------------- */
/**
 * 测量一格：bbox、脚底 y（maxOpaqueY）、最低 24px 带质心、块对齐。
 * 一趟行扫描同时得到 bbox / 脚底 / 带内统计。
 */
function analyzeCell(img, row, col) {
  const ox = col * CELL_W;
  const oy = row * CELL_H;
  const cw = Math.min(CELL_W, Math.max(0, img.width - ox));
  const ch = Math.min(CELL_H, Math.max(0, img.height - oy));
  const stride = img.width * 4;
  const data = img.data;

  const rowCount = new Int32Array(CELL_H);
  const rowAlpha = new Float64Array(CELL_H);
  const rowXAlpha = new Float64Array(CELL_H);
  const rowXSum = new Float64Array(CELL_H);

  let count = 0;
  let alphaSum = 0;
  let semi = 0;
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < ch; y++) {
    const base = (oy + y) * stride + ox * 4;
    let c = 0;
    let aSum = 0;
    let xa = 0;
    let xs = 0;
    let rmin = cw;
    let rmax = -1;
    for (let x = 0; x < cw; x++) {
      const a = data[base + x * 4 + 3];
      if (a === 0) continue;
      c++;
      aSum += a;
      xa += x * a;
      xs += x;
      if (a < 255) semi++;
      if (x < rmin) rmin = x;
      if (x > rmax) rmax = x;
    }
    if (c === 0) continue;
    rowCount[y] = c;
    rowAlpha[y] = aSum;
    rowXAlpha[y] = xa;
    rowXSum[y] = xs;
    count += c;
    alphaSum += aSum;
    if (rmin < minX) minX = rmin;
    if (rmax > maxX) maxX = rmax;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const empty = count === 0;
  const bandTop = empty ? 0 : Math.max(0, maxY - BAND_H + 1);
  let bandCount = 0;
  let bandAlpha = 0;
  let bandXAlpha = 0;
  let bandXSum = 0;
  if (!empty) {
    for (let y = bandTop; y <= maxY; y++) {
      bandCount += rowCount[y];
      bandAlpha += rowAlpha[y];
      bandXAlpha += rowXAlpha[y];
      bandXSum += rowXSum[y];
    }
  }

  const blocks = {};
  for (const k of PROBE_SIZES) {
    blocks[`k${k}`] = blockAlignment(data, stride, ox, oy, cw, ch, k);
  }

  return {
    row,
    col,
    empty,
    bbox: empty ? null : [minX, minY, maxX, maxY],
    width: empty ? 0 : maxX - minX + 1,
    height: empty ? 0 : maxY - minY + 1,
    footY: empty ? null : maxY, // 最底部不透明像素所在行（格内坐标），即“脚底像素行”
    bottomEdge: empty ? null : maxY + 1, // 脚底下沿（= footY + 1），供其它工具口径对照
    groundDeviation: empty ? null : maxY - GROUND_ROW, // 相对期望块行 451 的偏差
    opaquePixels: count,
    semiPixels: semi,
    meanAlpha: count ? round2(alphaSum / count) : null,
    blocks,
    band: {
      topY: empty ? null : bandTop,
      bottomY: empty ? null : maxY,
      rows: empty ? 0 : maxY - bandTop + 1,
      pixels: bandCount,
      centroidX: bandAlpha > 0 ? round2(bandXAlpha / bandAlpha) : null, // alpha 加权质心
      centroidXCount: bandCount > 0 ? round2(bandXSum / bandCount) : null, // 计数质心（对照）
    },
  };
}

/* ---------------- 整表统计 ---------------- */
function analyzeTotals(img) {
  const { width, height, data } = img;
  const stride = width * 4;
  const colors = new Set();
  const counts = new Map();
  let visible = 0;
  let alphaSum = 0;
  let semi = 0;
  let edgeCount = 0;
  let edgeAlphaSum = 0;
  let edgeSemi = 0;
  let colorsCapped = false;

  for (let y = 0; y < height; y++) {
    const rowBase = y * stride;
    for (let x = 0; x < width; x++) {
      const i = rowBase + x * 4;
      const a = data[i + 3];
      if (a === 0) continue;
      visible++;
      alphaSum += a;
      if (a < 255) semi++;
      if (!colorsCapped) {
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        colors.add(key);
        counts.set(key, (counts.get(key) || 0) + 1);
        if (colors.size >= COLOR_CAP) colorsCapped = true;
      }
      // 4 邻域中只要有一个完全透明（或越界）即视为轮廓边缘像素
      const up = y > 0 ? data[i + 3 - stride] : 0;
      const down = y + 1 < height ? data[i + 3 + stride] : 0;
      const left = x > 0 ? data[i + 3 - 4] : 0;
      const right = x + 1 < width ? data[i + 3 + 4] : 0;
      if (up === 0 || down === 0 || left === 0 || right === 0) {
        edgeCount++;
        edgeAlphaSum += a;
        if (a < 255) edgeSemi++;
      }
    }
  }

  // 按出现次数排序的调色板（最多列 64 个，避免 JSON 爆炸）
  const paletteTop = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 64)
    .map(([key, n]) => ({
      hex: `#${((key & 0xffffff) >>> 0).toString(16).padStart(6, '0')}`,
      count: n,
    }));

  const pixels = width * height;
  return {
    pixels,
    visiblePixels: visible,
    visibleRatio: pixels ? round4(visible / pixels) : null,
    semiPixels: semi,
    semiRatioOfAll: pixels ? round4(semi / pixels) : null,
    semiRatioOfVisible: visible ? round4(semi / visible) : null,
    distinctColors: colors.size,
    distinctColorsCapped: colorsCapped,
    paletteTop,
    meanAlphaVisible: visible ? round2(alphaSum / visible) : null,
    edgePixels: edgeCount,
    edgeSemiPixels: edgeSemi,
    edgeMeanAlpha: edgeCount ? round2(edgeAlphaSum / edgeCount) : null,
    // alpha 边缘平均覆盖（0..1）：轮廓像素 alpha 归一化均值，AA 会明显 < 1
    edgeMeanCoverage: edgeCount ? round4(edgeAlphaSum / (edgeCount * 255)) : null,
  };
}

/* ---------------- 镜像一致性（像素级） ---------------- */
/**
 * row0 的第 col 格 与 row1 的第 col 格 水平翻转后逐像素比较 RGBA。
 * 返回差异像素数与最大通道差。equal === true 表示完全镜像相等。
 */
function mirrorDiff(img, col) {
  const ox = col * CELL_W;
  const cw = Math.min(CELL_W, Math.max(0, img.width - ox));
  const stride = img.width * 4;
  const data = img.data;
  const row1Base = CELL_H;

  let diffPixels = 0;
  let maxChannelDelta = 0;
  let comparedPixels = 0;

  for (let y = 0; y < CELL_H; y++) {
    const base0 = y * stride + ox * 4;
    const base1 = (row1Base + y) * stride + ox * 4;
    for (let x = 0; x < cw; x++) {
      const i0 = base0 + x * 4;
      const i1 = base1 + (cw - 1 - x) * 4;
      comparedPixels++;
      let diff = false;
      for (let c = 0; c < 4; c++) {
        const d = Math.abs(data[i0 + c] - data[i1 + c]);
        if (d > maxChannelDelta) maxChannelDelta = d;
        if (d !== 0) diff = true;
      }
      if (diff) diffPixels++;
    }
  }

  return {
    col,
    comparedPixels,
    diffPixels,
    diffRatio: comparedPixels ? round4(diffPixels / comparedPixels) : null,
    maxChannelDelta,
    equal: diffPixels === 0,
  };
}

/* ---------------- 行内序列 ---------------- */
function buildRowSeries(cellsOfRow, rowIndex, frameCols) {
  const frames = frameCols.map((col) => {
    const cell = cellsOfRow[col];
    return {
      col,
      empty: cell.empty,
      footY: cell.footY,
      bottomEdge: cell.bottomEdge,
      groundDeviation: cell.groundDeviation,
      bbox: cell.bbox,
      width: cell.width,
      height: cell.height,
      centroidX: cell.band.centroidX,
      centroidXCount: cell.band.centroidXCount,
      opaquePixels: cell.opaquePixels,
      semiPixels: cell.semiPixels,
    };
  });

  const walk = frames.filter((f) => f.col >= 1);
  const bottoms = walk.map((f) => f.bottomEdge).filter(isNum);
  const bottomMin = bottoms.length ? Math.min(...bottoms) : null;
  const bottomMax = bottoms.length ? Math.max(...bottoms) : null;
  const bottomSpread = isNum(bottomMin) ? bottomMax - bottomMin : null;

  // 相邻帧 bbox 纵向抖动（y0/y1），横向摆动单独报告（走路 stride 属正常）
  let jitterY = 0;
  let jitterX = 0;
  let jitterFrame = null;
  for (let i = 1; i < walk.length; i++) {
    const a = walk[i - 1];
    const b = walk[i];
    if (!a.bbox || !b.bbox) continue;
    const dy = Math.max(Math.abs(a.bbox[1] - b.bbox[1]), Math.abs(a.bbox[3] - b.bbox[3]));
    const dx = Math.max(Math.abs(a.bbox[0] - b.bbox[0]), Math.abs(a.bbox[2] - b.bbox[2]));
    if (dy > jitterY) {
      jitterY = dy;
      jitterFrame = { from: a.col, to: b.col, dy, dx };
    }
    if (dx > jitterX) jitterX = dx;
  }

  const widths = walk.map((f) => f.width);
  const heights = walk.map((f) => f.height);
  const centroidSeries = walk.map((f) => f.centroidX).filter(isNum);
  const centroidMin = centroidSeries.length ? Math.min(...centroidSeries) : null;
  const centroidMax = centroidSeries.length ? Math.max(...centroidSeries) : null;

  const footYs = walk.map((f) => f.footY).filter(isNum);
  const footDrift = footYs.length ? Math.max(...footYs) - Math.min(...footYs) : null;

  return {
    row: rowIndex,
    frameCols,
    frames,
    emptyFrames: frames.filter((f) => f.empty).map((f) => f.col),
    bottomEdgeMin: bottomMin,
    bottomEdgeMax: bottomMax,
    bottomSpread,
    footDriftPx: footDrift,
    bboxJitterY: jitterY,
    bboxJitterX: jitterX,
    worstJitter: jitterFrame,
    widthMin: widths.length ? Math.min(...widths) : null,
    widthMax: widths.length ? Math.max(...widths) : null,
    widthSpread: widths.length ? Math.max(...widths) - Math.min(...widths) : null,
    heightMin: heights.length ? Math.min(...heights) : null,
    heightMax: heights.length ? Math.max(...heights) : null,
    heightSpread: heights.length ? Math.max(...heights) - Math.min(...heights) : null,
    centroidXMin: centroidMin,
    centroidXMax: centroidMax,
    centroidSpread: isNum(centroidMin) ? round2(centroidMax - centroidMin) : null,
  };
}

/** 两格 alpha 掩码 IoU（用于循环闭合的软判据） */
function maskIoU(img, rowA, colA, rowB, colB, threshold = 128) {
  const ox = Math.max(colA, colB) * CELL_W;
  const width = Math.min(CELL_W, Math.max(0, img.width - ox));
  const stride = img.width * 4;
  const data = img.data;
  const baseA = rowA * CELL_H;
  const baseB = rowB * CELL_H;
  const ax = colA * CELL_W;
  const bx = colB * CELL_W;

  let inter = 0;
  let union = 0;
  for (let y = 0; y < CELL_H; y++) {
    const ra = (baseA + y) * stride;
    const rb = (baseB + y) * stride;
    for (let x = 0; x < width; x++) {
      const a = data[ra + (ax + x) * 4 + 3] >= threshold;
      const b = data[rb + (bx + x) * 4 + 3] >= threshold;
      if (a && b) inter++;
      if (a || b) union++;
    }
  }
  return union ? round4(inter / union) : null;
}

/* ---------------- 连通域 / 帧差异（Lead 拍板新增的两条硬判据） ---------------- */

/** 取一格的 alpha>0 掩码（0/1，行优先，尺寸 CELL_W x CELL_H） */
function cellAlphaMask(img, row, col) {
  const mask = new Uint8Array(CELL_W * CELL_H);
  const stride = img.width * 4;
  const data = img.data;
  const ox = col * CELL_W * 4;
  for (let y = 0; y < CELL_H; y++) {
    const r = (row * CELL_H + y) * stride + ox;
    const dst = y * CELL_W;
    for (let x = 0; x < CELL_W; x++) {
      if (data[r + x * 4 + 3] > 0) mask[dst + x] = 1;
    }
  }
  return mask;
}

/**
 * 逐格连通域统计。n4 是 4 邻接（严格，硬判据用它），n8 是 8 邻接（仅诊断）。
 * 部件脱开（如鞋掉在半空）会让 n4 >= 2；second 给出次块 bbox 方便定位。
 */
function cellComponents(img, row, col) {
  const mask = cellAlphaMask(img, row, col);
  const c4 = connectedComponents(mask, CELL_W, CELL_H, 4);
  const c8 = connectedComponents(mask, CELL_W, CELL_H, 8);
  const stats = (c4.stats || []).slice().sort((a, b) => b.area - a.area);
  const main = stats[0] || null;
  const second = stats[1] || null;
  return {
    row,
    col,
    n4: c4.count,
    n8: c8.count,
    areas: stats.slice(0, 3).map((s) => s.area),
    main: main ? { area: main.area, x: main.x, y: main.y, w: main.w, h: main.h } : null,
    second: second ? { area: second.area, x: second.x, y: second.y, w: second.w, h: second.h } : null,
    areaRatio: main && second ? round2(main.area / second.area) : null,
  };
}

/** 两格逐像素 RGBA 差异像素数 */
function cellPixelDiff(img, row, colA, colB) {
  const stride = img.width * 4;
  const data = img.data;
  const ax = colA * CELL_W * 4;
  const bx = colB * CELL_W * 4;
  let diff = 0;
  for (let y = 0; y < CELL_H; y++) {
    const r = (row * CELL_H + y) * stride;
    for (let x = 0; x < CELL_W; x++) {
      const i = r + ax + x * 4;
      const j = r + bx + x * 4;
      if (
        data[i] !== data[j] ||
        data[i + 1] !== data[j + 1] ||
        data[i + 2] !== data[j + 2] ||
        data[i + 3] !== data[j + 3]
      ) {
        diff++;
      }
    }
  }
  return diff;
}

/** 一格的快速指纹（先筛重复帧，避免 120 次全格像素比较） */
function cellFingerprint(img, row, col) {
  const stride = img.width * 4;
  const data = img.data;
  const buf = Buffer.allocUnsafe(CELL_W * CELL_H * 4);
  const ox = col * CELL_W * 4;
  let o = 0;
  for (let y = 0; y < CELL_H; y++) {
    const start = (row * CELL_H + y) * stride + ox;
    buf.set(data.subarray(start, start + CELL_W * 4), o);
    o += CELL_W * 4;
  }
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/** 找出长度 >= minLen 的“回文子序列”（d[i] == d[len-1-i]），回文=去而复返的运动 */
function palindromicRuns(seq, minLen = 8) {
  const out = [];
  const n = seq.length;
  for (let s = 0; s < n; s++) {
    for (let e = s + minLen - 1; e < n; e++) {
      let ok = true;
      const len = e - s + 1;
      for (let i = 0; i < len >> 1; i++) {
        if (seq[s + i] !== seq[e - i]) {
          ok = false;
          break;
        }
      }
      if (ok) out.push({ start: s, end: e, length: len });
    }
  }
  // 仅保留极大区间，避免同一个回文被反复报
  return out.filter((r) => !out.some((o) => o !== r && o.start <= r.start && o.end >= r.end && o.length > r.length));
}

/* ---------------- WebP 头部（纯 JS，仅取尺寸） ---------------- */
/**
 * 解析 WebP RIFF 头得到画布尺寸，不解码像素。
 * 依次支持 VP8X（扩展格式，静态图也常见）、VP8（有损）、VP8L（无损）。
 */
function readWebpHeader(buf) {
  if (!buf || buf.length < 30) return { ok: false, reason: 'too-short' };
  const ascii = (off, len) => buf.toString('latin1', off, off + len);
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WEBP') return { ok: false, reason: 'not-webp' };

  let off = 12;
  while (off + 8 <= buf.length) {
    const fourcc = ascii(off, 4);
    const size = buf.readUInt32LE(off + 4);
    const payload = off + 8;
    if (fourcc === 'VP8X' && payload + 10 <= buf.length) {
      const width = (buf[payload + 4] | (buf[payload + 5] << 8) | (buf[payload + 6] << 16)) + 1;
      const height = (buf[payload + 7] | (buf[payload + 8] << 8) | (buf[payload + 9] << 16)) + 1;
      return { ok: true, format: 'VP8X', width, height };
    }
    if (fourcc === 'VP8 ' && payload + 10 <= buf.length) {
      // 帧标签 3 字节 + 起始码 3 字节，随后 14bit 宽、14bit 高
      const p = payload + 6;
      const width = (buf[p] | (buf[p + 1] << 8)) & 0x3fff;
      const height = (buf[p + 2] | (buf[p + 3] << 8)) & 0x3fff;
      return { ok: true, format: 'VP8', width, height };
    }
    if (fourcc === 'VP8L' && payload + 5 <= buf.length) {
      if (buf[payload] !== 0x2f) return { ok: false, reason: 'vp8l-bad-signature' };
      const bits = buf.readUInt32LE(payload + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { ok: true, format: 'VP8L', width, height };
    }
    off = payload + size + (size % 2); // RIFF 块按偶数对齐
  }
  return { ok: false, reason: 'no-vp8-chunk' };
}

/* ---------------- 闸门 ---------------- */
function check(id, title, status, actual, limit, message, detail) {
  return { id, title, status, actual, limit, message, detail: detail === undefined ? null : detail };
}
const PASS = 'pass';
const FAIL = 'fail';
const WARN = 'warn';
const INFO = 'info';

function evaluateGate(ctx) {
  const { report, block8Mode } = ctx;
  const checks = [];
  const cells = report.cells;
  const totals = report.totals;
  const geom = report.geometry;
  const strictBlock8 = block8Mode !== 'warn';

  /* 1) 文件与结构 */
  checks.push(check(
    'file.exists',
    '输入文件存在且可解析',
    report.sheet.readable ? PASS : FAIL,
    report.sheet.readable ? `${geom.width}x${geom.height}` : 'unreadable',
    '可读 PNG',
    report.sheet.readable ? null : report.sheet.error || '无法读取',
  ));
  checks.push(check(
    'size.exact',
    `整表尺寸 ${GATE.expectWidth}x${GATE.expectHeight}`,
    geom.sizeOk ? PASS : FAIL,
    `${geom.width}x${geom.height}`,
    `${GATE.expectWidth}x${GATE.expectHeight}`,
    geom.sizeOk ? null : `尺寸不符：实际 ${geom.width}x${geom.height}`,
  ));
  checks.push(check(
    'grid.17x2',
    `网格 ${EXP_COLS}列 x ${EXP_ROWS}行，单格 ${CELL_W}x${CELL_H}`,
    geom.gridOk ? PASS : FAIL,
    `cols=${geom.cols} rows=${geom.rows} cell=${CELL_W}x${CELL_H}`,
    `cols=${EXP_COLS} rows=${EXP_ROWS}`,
    geom.gridOk ? null : `网格不整除：宽余${geom.leftoverWidthPx}px 高余${geom.leftoverHeightPx}px`,
  ));
  const emptyCells = cells.filter((c) => c.empty).map((c) => `r${c.row}c${c.col}`);
  checks.push(check(
    'cells.nonempty',
    `全部 ${GATE.expectCells} 格非空`,
    emptyCells.length === 0 ? PASS : FAIL,
    `${GATE.expectCells - emptyCells.length}/${GATE.expectCells} 非空`,
    '全部非空',
    emptyCells.length ? `空帧: ${emptyCells.join(',')}` : null,
    emptyCells,
  ));

  /* 2) 像素块对齐 */
  const blockSummary = {};
  for (const k of PROBE_SIZES) {
    const key = `k${k}`;
    const perCell = cells.map((c) => c.blocks[key]);
    let worstCell = null;
    let worstRate = 1;
    for (const c of cells) {
      const b = c.blocks[key];
      if (b.rate !== null && b.rate < worstRate) {
        worstRate = b.rate;
        worstCell = { row: c.row, col: c.col, rate: b.rate };
      }
    }
    blockSummary[key] = {
      minRate: perCell.every((b) => b.rate === null) ? null : worstRate,
      cellsBelowOne: perCell.filter((b) => (b.rate ?? 1) < 1).length,
      worstCell,
    };
  }

  for (const k of GATE.blockMustExact) {
    const s = blockSummary[`k${k}`];
    const ok = s.minRate !== null && s.minRate === 1 && s.cellsBelowOne === 0;
    checks.push(check(
      `block.k${k}`,
      `${k}x${k} 块对齐一致率 = 1.0`,
      ok ? PASS : FAIL,
      s.minRate === null ? 'n/a' : `${rate(s.minRate)} (低于1的格: ${s.cellsBelowOne})`,
      '1.0000',
      ok ? null : `存在未对齐的 ${k}x${k} 块（最差 r${s.worstCell ? s.worstCell.row : '?'}c${s.worstCell ? s.worstCell.col : '?'}）`,
    ));
  }
  for (const k of GATE.blockStrictList) {
    const s = blockSummary[`k${k}`];
    const ok = s.minRate !== null && s.minRate === 1 && s.cellsBelowOne === 0;
    const status = ok ? PASS : strictBlock8 ? FAIL : WARN;
    checks.push(check(
      `block.k${k}${strictBlock8 ? '' : '.warn'}`,
      `${k}x${k} 块对齐一致率 = 1.0${strictBlock8 ? '' : '（--block8=warn 降级）'}`,
      status,
      s.minRate === null ? 'n/a' : `${rate(s.minRate)} (低于1的格: ${s.cellsBelowOne})`,
      '1.0000',
      ok
        ? null
        : `k=${k} 未全一致；注意 ${CELL_H}%${k}=${CELL_H % k}，4 像素化并不蕴含 ${k} 对齐，如交付口径只保证 4 像素块请用 --block8=warn`,
    ));
  }
  // 交叉验证：3/5/6 至少一个 < 1，否则说明块尺度不是 4
  const probeRates = GATE.blockProbeList.map((k) => ({ k, s: blockSummary[`k${k}`] }));
  const anyProbeBelow = probeRates.some(({ s }) => s.minRate !== null && s.minRate < 1);
  checks.push(check(
    'block.scale.proof',
    '非 4 倍块（k=3/5/6）应出现不一致，证明块尺度确为 4',
    anyProbeBelow ? PASS : FAIL,
    probeRates.map(({ k, s }) => `k${k}=${rate(s.minRate)}`).join(' '),
    '至少一个 < 1',
    anyProbeBelow ? null : 'k=3/5/6 全部为 1.0，无法确认块尺度是 4（图像可能是纯色或块尺度更大）',
  ));

  /* 3) 调色板与半透明 */
  const maxColors = GATE.maxDistinctColors;
  const targetColors = GATE.targetDistinctColors;
  const colorStatus = totals.distinctColors > maxColors ? FAIL : totals.distinctColors > targetColors ? WARN : PASS;
  checks.push(check(
    'palette.max',
    `全表不同 RGB 颜色数 <= ${maxColors}（目标 <=${targetColors}）`,
    colorStatus,
    totals.distinctColors,
    `<= ${maxColors}`,
    colorStatus === FAIL
      ? `颜色数超限（硬线 ${maxColors}），说明没有做调色板量化/像素化`
      : colorStatus === WARN
        ? `颜色数 ${totals.distinctColors} 超过目标 ${targetColors}（<=硬线 ${maxColors}，可接受但未达理想调色板）`
        : null,
  ));
  const semiRatio = totals.semiRatioOfAll === null ? 0 : totals.semiRatioOfAll;
  const semiStatus = semiRatio > GATE.maxSemiRatio ? FAIL : totals.semiPixels > 0 ? WARN : PASS;
  checks.push(check(
    'alpha.semi',
    `半透明像素占比 <= ${(GATE.maxSemiRatio * 100).toFixed(1)}%（目标 0）`,
    semiStatus,
    `${totals.semiPixels}px (${pct(semiRatio)})`,
    `<= ${pct(GATE.maxSemiRatio)}`,
    semiStatus === FAIL
      ? `半透明像素超限，存在抗锯齿/羽化`
      : semiStatus === WARN
        ? `存在 ${totals.semiPixels} 个半透明像素（<=0.1% 容差内，仍建议清零）`
        : null,
  ));

  /* 3b) alpha 边缘平均覆盖（拍板硬性 >= 0.90）：像素化硬边应≈1.0，AA 会明显偏低 */
  const cov = totals.edgeMeanCoverage;
  const covStatus = cov === null ? WARN : cov >= GATE.minEdgeCoverage ? PASS : FAIL;
  checks.push(check(
    'alpha.coverage',
    `alpha 边缘平均覆盖 >= ${GATE.minEdgeCoverage}（1.0 = 硬边）`,
    covStatus,
    cov === null ? 'null (无边缘像素)' : cov,
    `>= ${GATE.minEdgeCoverage}`,
    covStatus === FAIL
      ? `边缘覆盖 ${cov} 过低，说明仍有抗锯齿/羽化（像素化应为 1.0）`
      : covStatus === WARN
        ? '没有边缘像素（图像过小或全透明）'
        : null,
  ));

  /* 4) 着地（拍板硬性口径）：maxOpaqueY 必须 = 451，且 maxOpaqueY+1 必须 = 452 */
  const groundOff = [];
  for (const c of cells) {
    if (c.empty) {
      groundOff.push({ row: c.row, col: c.col, footY: null, bottomEdge: null, deviation: null, ok: false });
    } else {
      const ok = c.footY === GATE.groundRow && c.bottomEdge === GATE.groundBottomEdge;
      groundOff.push({ row: c.row, col: c.col, footY: c.footY, bottomEdge: c.bottomEdge, deviation: c.groundDeviation, ok });
    }
  }
  const groundBad = groundOff.filter((g) => !g.ok);
  checks.push(check(
    'ground.percell',
    `每格 maxOpaqueY = ${GATE.groundRow}（块行 4k+3）且下沿 = ${GATE.groundBottomEdge}`,
    groundBad.length === 0 ? PASS : FAIL,
    groundBad.length === 0
      ? `全部 ${cells.length} 格命中 (footY=${GATE.groundRow}, 下沿=${GATE.groundBottomEdge})`
      : `${groundBad.length} 格偏离: ${groundBad
          .slice(0, 6)
          .map((g) => `r${g.row}c${g.col} footY=${g.footY}/下沿=${g.bottomEdge}`)
          .join(', ')}`,
    `footY=${GATE.groundRow}, 下沿=${GATE.groundBottomEdge}`,
    groundBad.length
      ? `脚底未落在块行 4k+3。注意 4px 像素化下 footY=452 不可达（452 % 4 === 0），目标是 footY=451 / 下沿=452`
      : null,
    groundOff,
  ));

  /* 5) 稳定性：行内脚底漂移 + 相邻帧 bbox 抖动 */
  const rowStability = [];
  for (const rowReport of report.rows) {
    rowStability.push({
      row: rowReport.row,
      bottomSpread: rowReport.bottomSpread,
      footDriftPx: rowReport.footDriftPx,
      bboxJitterY: rowReport.bboxJitterY,
      bboxJitterX: rowReport.bboxJitterX,
    });
  }
  const worstSpread = rowStability.reduce((m, r) => Math.max(m, r.bottomSpread === null ? 0 : r.bottomSpread), 0);
  const spreadStatus = worstSpread > GATE.footDriftFailPx ? FAIL : worstSpread > GATE.footDriftWarnPx ? WARN : PASS;
  checks.push(check(
    'ground.drift',
    `行内 16 帧脚底下沿极差 <= ${GATE.footDriftWarnPx}（>${GATE.footDriftFailPx} 直接 FAIL）`,
    spreadStatus,
    `max spread = ${worstSpread}px`,
    `<= ${GATE.footDriftWarnPx}`,
    spreadStatus === FAIL
      ? `脚底在帧间漂移 ${worstSpread}px，会出现“上下浮”`
      : spreadStatus === WARN
        ? `脚底极差 ${worstSpread}px，在 ±1 容差内但未完全恒定`
        : null,
  ));
  const worstJitterY = rowStability.reduce((m, r) => Math.max(m, r.bboxJitterY), 0);
  checks.push(check(
    'bbox.jitter',
    `相邻帧 bbox 纵向抖动 <= ${GATE.bboxJitterMaxPx}px`,
    worstJitterY <= GATE.bboxJitterMaxPx ? PASS : FAIL,
    `${worstJitterY}px`,
    `<= ${GATE.bboxJitterMaxPx}px`,
    worstJitterY <= GATE.bboxJitterMaxPx ? null : `bbox 上下跳动 ${worstJitterY}px`,
  ));

  /* 6) 镜像：row0 与 row1 逐格像素级镜像相等 */
  const mirrorBad = report.mirror.filter((m) => !m.equal);
  const totalDiff = report.mirror.reduce((s, m) => s + m.diffPixels, 0);
  checks.push(check(
    'mirror.pixel',
    'row0 与 row1 逐格像素级镜像相等（RGBA 全等）',
    mirrorBad.length === 0 ? PASS : FAIL,
    mirrorBad.length === 0 ? '全部 17 列相等' : `${mirrorBad.length} 列不等，差异 ${totalDiff}px`,
    '差异 0px',
    mirrorBad.length ? `不等列: ${mirrorBad.slice(0, 8).map((m) => `c${m.col}(${m.diffPixels}px)`).join(',')}` : null,
    report.mirror.map((m) => ({ col: m.col, diffPixels: m.diffPixels, maxChannelDelta: m.maxChannelDelta })),
  ));

  /* 7) 帧一致性：col0 静止帧 + col1..16 循环 + 循环闭合 */
  const frameIssues = [];
  for (const rowReport of report.rows) {
    if (rowReport.frames.some((f) => f.col === 0 && f.empty)) frameIssues.push(`r${rowReport.row}c0 静止帧为空`);
    for (const f of rowReport.frames) {
      if (f.col >= 1 && f.empty) frameIssues.push(`r${rowReport.row}c${f.col} 行走帧为空`);
    }
    // 宽度恒为 0 的情况已在 empty 中覆盖；这里额外检查“整行宽度全相同且等于 0”
    if (rowReport.widthMax === 0) frameIssues.push(`r${rowReport.row} 整行宽度为 0`);
  }
  checks.push(check(
    'frames.loop',
    'col0 静止帧存在，col1..16 共 16 个行走帧均非空',
    frameIssues.length === 0 ? PASS : FAIL,
    frameIssues.length === 0 ? '17 帧齐全' : frameIssues.slice(0, 6).join('; '),
    '无空帧',
    frameIssues.length ? '存在空帧，无法构成循环' : null,
    frameIssues,
  ));
  const loopDiff = [];
  for (const rowReport of report.rows) {
    const iou = maskIoU(report._img, rowReport.row, 16, rowReport.row, 1);
    loopDiff.push({ row: rowReport.row, iou, warn: iou !== null && iou < GATE.loopIouWarn });
  }
  const loopWarn = loopDiff.some((l) => l.warn);
  checks.push(check(
    'loop.closure',
    'col16 -> col1 循环闭合（仅 WARN，首尾相接不应突变）',
    loopWarn ? WARN : PASS,
    loopDiff.map((l) => `r${l.row}: IoU=${l.iou}`).join(' '),
    `IoU >= ${GATE.loopIouWarn}`,
    loopWarn ? '首尾帧差异较大，循环可能跳帧（不影响退出码）' : null,
    loopDiff,
  ));

  /* 7b) 部件完整性：每格 alpha>0 必须只有 1 个连通域（鞋/肢体脱开 → n4 >= 2） */
  const comps = [];
  for (const c of cells) {
    if (c.empty) {
      comps.push({ row: c.row, col: c.col, empty: true, n4: 0, n8: 0, second: null, areaRatio: null });
    } else {
      comps.push(cellComponents(report._img, c.row, c.col));
    }
  }
  const multiComp = comps.filter((c) => !c.empty && c.n4 > GATE.componentsPerCellMax);
  checks.push(check(
    'components.percell',
    `每格 alpha>0 连通域个数 = ${GATE.componentsPerCellMax}（4 邻接；>1 说明有部件脱开）`,
    multiComp.length === 0 ? PASS : FAIL,
    multiComp.length === 0
      ? `全部 ${comps.length} 格 n4=1`
      : `${multiComp.length} 格 n4>1: ${multiComp.map((m) => `r${m.row}c${m.col}(n4=${m.n4})`).join(', ')}`,
    `n4 = ${GATE.componentsPerCellMax}`,
    multiComp.length
      ? `次块明细: ${multiComp
          .slice(0, 8)
          .map((m) => `r${m.row}c${m.col} 次块 ${m.second.w}x${m.second.h}@(${m.second.x},${m.second.y}) area=${m.second.area} 主/次=${m.areaRatio}`)
          .join(' | ')}`
      : null,
    comps,
  ));

  /* 7c) 帧去重：col1..16 必须两两不同 */
  const dupPairs = [];
  const frameStats = [];
  for (const rowReport of report.rows) {
    const rowIdx = rowReport.row;
    const fr = rowReport.frames.filter((f) => f.col >= 1 && !f.empty);
    const fp = fr.map((f) => ({ col: f.col, fp: cellFingerprint(report._img, rowIdx, f.col) }));
    const pairs = [];
    for (let i = 0; i < fp.length; i++) {
      for (let j = i + 1; j < fp.length; j++) {
        if (fp[i].fp !== fp[j].fp) continue;
        if (cellPixelDiff(report._img, rowIdx, fp[i].col, fp[j].col) === 0) pairs.push([fp[i].col, fp[j].col]);
      }
    }
    const distinct = new Set(fp.map((x) => x.fp)).size;
    const adjacent = [];
    for (let c = 1; c < 16; c++) adjacent.push(cellPixelDiff(report._img, rowIdx, c, c + 1));
    const wrapDiff = cellPixelDiff(report._img, rowIdx, 16, 1);
    frameStats.push({ row: rowIdx, duplicates: pairs, distinct, total: fp.length, adjacent, wrapDiff });
    for (const [a, b] of pairs) dupPairs.push(`r${rowIdx}:${a}≡${b}`);
  }
  checks.push(check(
    'frames.distinct',
    'col1..16 共 16 帧必须两两不同（逐像素 diff=0 视为重复）',
    dupPairs.length === 0 ? PASS : FAIL,
    dupPairs.length === 0
      ? `两行各 16 帧均唯一: ${frameStats.map((f) => `r${f.row}=${f.distinct}/${f.total}`).join(' ')}`
      : `${dupPairs.length} 对重复: ${dupPairs.join(' ')}`,
    '无重复对',
    dupPairs.length
      ? `唯一帧数 ${frameStats.map((f) => `r${f.row}=${f.distinct}/${f.total}`).join(' ')}，播放时会出现停顿/回摆`
      : null,
    frameStats,
  ));

  /* 7d) 运动形态：相邻帧 diff 序列呈回文 → 原地来回晃（仅 WARN，不影响退出码） */
  const bell = [];
  for (const f of frameStats) {
    const runs = palindromicRuns(f.adjacent, GATE.frameBellRunMin);
    const strict =
      f.adjacent.length > 1 && f.adjacent.every((v, i) => v === f.adjacent[f.adjacent.length - 1 - i]);
    if (runs.length || strict) bell.push({ row: f.row, strict, runs });
  }
  checks.push(check(
    'frames.smooth',
    `相邻帧 diff 序列不应呈对称钟形（回文段 >= ${GATE.frameBellRunMin} 帧）`,
    bell.length ? WARN : PASS,
    frameStats.map((f) => `r${f.row}: [${f.adjacent.join(',')}]`).join('  '),
    '无回文段',
    bell.length
      ? `r${bell.map((b) => b.row).join('/')} 的 diff 序列呈对称（去而复返），观感是原地晃动而非迈步`
      : null,
    bell,
  ));

  /* 8) 产物：hero.webp 新鲜度 + 尺寸
   *    这两个判据只对“仓库里真正的 assets/hero.png”有意义——
   *    换其它图做对比时，webp 显然不会比它新，不能算失败（否则正样本会被误杀）。 */
  const webp = report.webp;
  const isCanonicalSheet = path.normalize(report.sheet.path || '') === path.normalize(DEFAULT_SHEET);
  if (!isCanonicalSheet) {
    checks.push(check(
      'webp.scope',
      'webp 新鲜度/尺寸校验仅适用于默认 assets/hero.png',
      PASS,
      'skipped (非默认 sheet)',
      'n/a',
      '本次输入不是默认 sheet，跳过 webp 相关判据（--sheet 对比用）',
    ));
  } else if (!webp.exists) {
    checks.push(check(
      'webp.exists',
      'assets/hero.webp 存在',
      WARN,
      'missing',
      '存在',
      'webp 缺失（按 check_project 口径记 WARN；game.js 需要它）',
    ));
  } else {
    checks.push(check(
      'webp.fresh',
      'hero.webp 不旧于 hero.png',
      webp.mtimeMs >= report.sheet.mtimeMs ? PASS : FAIL,
      `webp=${webp.mtime} png=${report.sheet.mtime}`,
      'webp >= png',
      webp.mtimeMs >= report.sheet.mtimeMs ? null : 'webp 比 png 旧，check_project 会判失败',
    ));
    const dimsOk = webp.header && webp.header.ok && webp.header.width === geom.width && webp.header.height === geom.height;
    checks.push(check(
      'webp.size',
      'webp 尺寸与 png 一致',
      webp.header && webp.header.ok ? (dimsOk ? PASS : FAIL) : WARN,
      webp.header && webp.header.ok
        ? `${webp.header.width}x${webp.header.height} (${webp.header.format})`
        : `无法解析 (${webp.header ? webp.header.reason : 'n/a'})`,
      `${geom.width}x${geom.height}`,
      dimsOk ? null : webp.header && webp.header.ok ? 'webp 尺寸与 png 不一致，需重新导出' : 'webp 头无法解析，仅记录',
    ));
  }

  const failures = checks.filter((c) => c.status === FAIL || c.status === 'fail');
  const warnings = checks.filter((c) => c.status === WARN);
  const passed = checks.filter((c) => c.status === PASS);
  const status = failures.length === 0 ? 'PASS' : 'FAIL';

  return {
    caliber: 'pixel-4x4',
    status,
    verdict: status,
    failures: failures.length,
    warnings: warnings.length,
    passed: passed.length,
    checks,
    blockSummary,
    thresholds: { ...GATE, block8Mode, strictBlock8 },
    metrics: {
      sheet: `${geom.width}x${geom.height}`,
      cells: cells.length,
      distinctColors: totals.distinctColors,
      semiPixels: totals.semiPixels,
      semiRatio: totals.semiRatioOfAll,
      bottomEdge: {
        target: GATE.groundY,
        min: Math.min(...cells.filter((c) => !c.empty).map((c) => c.bottomEdge)),
        max: Math.max(...cells.filter((c) => !c.empty).map((c) => c.bottomEdge)),
        spread: worstSpread,
      },
      bboxJitterY: worstJitterY,
      mirrorDiffPixels: totalDiff,
      components: {
        multiCells: multiComp.length,
        cells: comps.map((c) => ({
          rc: `r${c.row}c${c.col}`,
          row: c.row,
          col: c.col,
          n4: c.n4,
          n8: c.n8,
          second: c.second,
          areaRatio: c.areaRatio,
        })),
      },
      frames: {
        duplicatePairs: dupPairs,
        distinct: frameStats.map((f) => ({ row: f.row, distinct: f.distinct, total: f.total })),
        adjacent: frameStats.map((f) => ({ row: f.row, series: f.adjacent, wrapDiff: f.wrapDiff })),
      },
      blockRates: Object.fromEntries(PROBE_SIZES.map((k) => [`k${k}`, blockSummary[`k${k}`].minRate])),
    },
  };
}

/* ---------------- 报告组装 ---------------- */
function buildReport(img, meta) {
  const geom = {
    cellWidth: CELL_W,
    cellHeight: CELL_H,
    expectedCols: EXP_COLS,
    expectedRows: EXP_ROWS,
    expectedWidth: GATE.expectWidth,
    expectedHeight: GATE.expectHeight,
    width: img.width,
    height: img.height,
    cols: Math.floor(img.width / CELL_W),
    rows: Math.floor(img.height / CELL_H),
    leftoverWidthPx: img.width % CELL_W,
    leftoverHeightPx: img.height % CELL_H,
    groundY: GROUND_Y,
    bandHeight: BAND_H,
    blockScale: BLOCK_SCALE,
    sizeOk: img.width === GATE.expectWidth && img.height === GATE.expectHeight,
    gridOk:
      img.width % CELL_W === 0 &&
      img.height % CELL_H === 0 &&
      img.width / CELL_W === EXP_COLS &&
      img.height / CELL_H === EXP_ROWS,
  };

  const cells = [];
  const rows = [];
  for (let row = 0; row < EXP_ROWS; row++) {
    const cellsOfRow = [];
    for (let col = 0; col < EXP_COLS; col++) {
      const cell = analyzeCell(img, row, col);
      cells.push(cell);
      cellsOfRow[col] = cell;
    }
    const frameCols = Array.from({ length: EXP_COLS }, (_, i) => i);
    rows.push(buildRowSeries(cellsOfRow, row, frameCols));
  }

  const mirror = [];
  for (let col = 0; col < EXP_COLS; col++) mirror.push(mirrorDiff(img, col));

  const validationErrors = [];
  if (img.width !== GATE.expectWidth) validationErrors.push(`宽度 ${img.width} != ${GATE.expectWidth}`);
  if (img.height !== GATE.expectHeight) validationErrors.push(`高度 ${img.height} != ${GATE.expectHeight}`);
  if (geom.cols !== EXP_COLS) validationErrors.push(`列数 ${geom.cols} != ${EXP_COLS}`);
  if (geom.rows !== EXP_ROWS) validationErrors.push(`行数 ${geom.rows} != ${EXP_ROWS}`);
  if (geom.leftoverWidthPx !== 0 || geom.leftoverHeightPx !== 0) {
    validationErrors.push(`尺寸不能被 ${CELL_W}x${CELL_H} 整除 (余 ${geom.leftoverWidthPx}x${geom.leftoverHeightPx})`);
  }

  return {
    tool: 'verify_hero_sheet',
    schemaVersion: 3,
    caliber: 'pixel-4x4',
    generatedAt: new Date().toISOString(),
    sheet: meta.sheet,
    webp: meta.webp,
    validation: {
      // 任务要求的尺寸/网格校验：整表 5440x920、17 列 x 2 行、单格 320x460
      ok: validationErrors.length === 0,
      errors: validationErrors,
      width: img.width,
      height: img.height,
      expectedWidth: GATE.expectWidth,
      expectedHeight: GATE.expectHeight,
      cols: geom.cols,
      rows: geom.rows,
      expectedCols: EXP_COLS,
      expectedRows: EXP_ROWS,
      cellWidth: CELL_W,
      cellHeight: CELL_H,
      sizeOk: geom.sizeOk,
      gridOk: geom.gridOk,
    },
    geometry: geom,
    totals: analyzeTotals(img),
    cells,
    rows,
    mirror,
    limits: { ...GATE },
    _img: img,
  };
}

/* ---------------- 表格输出 ---------------- */
function formatCells(report) {
  const out = [];
  out.push('[单格测量]  bbox 为格内坐标；bottomEdge = 最底部不透明行 + 1（= 脚底下沿）');
  out.push(
    `${pad('cell', 6)} ${pad('bbox x0..x1', 13)} ${pad('y0..y1', 13)} ${pad('w x h', 9)} ` +
      `${pad('footY', 6)} ${pad('bottom', 7)} ${pad('dev', 5)} ${pad('opaque', 8)} ${pad('semi', 5)} ` +
      `${pad('k2', 7)} ${pad('k4', 7)} ${pad('k8', 7)} ${pad('k16', 8)}`,
  );
  out.push('-'.repeat(122));
  for (const c of report.cells) {
    const id = `r${c.row}c${String(c.col).padStart(2, '0')}`;
    if (c.empty) {
      out.push(`${pad(id, 6)} ${padR('(empty)', 13)}`);
      continue;
    }
    const [x0, y0, x1, y1] = c.bbox;
    const dev = c.groundDeviation > 0 ? `+${c.groundDeviation}` : String(c.groundDeviation);
    const b = c.blocks;
    out.push(
      `${pad(id, 6)} ${pad(x0 + '..' + x1, 13)} ${pad(y0 + '..' + y1, 13)} ` +
        `${pad(c.width + 'x' + c.height, 9)} ${pad(c.footY, 6)} ${pad(c.bottomEdge, 7)} ${pad(dev, 5)} ` +
        `${pad(c.opaquePixels, 8)} ${pad(c.semiPixels, 5)} ` +
        `${pad(rate(b.k2.rate), 7)} ${pad(rate(b.k4.rate), 7)} ${pad(rate(b.k8.rate), 7)} ${pad(rate(b.k16.rate), 8)}`,
    );
  }
  return out.join('\n');
}

function formatRowSeries(report, rowReport) {
  const out = [];
  out.push('');
  out.push(`[行 ${rowReport.row}] 行走帧序列（col0 为静止帧，1..16 为循环；cx = 最低${BAND_H}px带 alpha 加权质心）`);
  out.push(
    `${pad('col', 4)} ${pad('bottom', 7)} ${pad('dev', 5)} ${pad('bbox y0..y1', 13)} ` +
      `${pad('w x h', 9)} ${pad('cx', 8)} ${pad('cx(count)', 10)} ${pad('opaque', 8)}`,
  );
  out.push('-'.repeat(80));
  for (const f of rowReport.frames) {
    if (f.empty) {
      out.push(`${pad(f.col, 4)} ${padR('(empty)', 48)}`);
      continue;
    }
    const dev = f.groundDeviation > 0 ? `+${f.groundDeviation}` : String(f.groundDeviation);
    out.push(
      `${pad(f.col, 4)} ${pad(f.bottomEdge, 7)} ${pad(dev, 5)} ${pad(f.bbox[1] + '..' + f.bbox[3], 13)} ` +
        `${pad(f.width + 'x' + f.height, 9)} ${pad(f.centroidX, 8)} ${pad(f.centroidXCount, 10)} ${pad(f.opaquePixels, 8)}`,
    );
  }
  out.push(
    `  汇总: bottomEdge ${rowReport.bottomEdgeMin}..${rowReport.bottomEdgeMax} (极差 ${rowReport.bottomSpread}), ` +
      `footDrift=${rowReport.footDriftPx}px, bboxJitterY=${rowReport.bboxJitterY}px (横向摆动 ${rowReport.bboxJitterX}px，属走路 stride，不判 FAIL), ` +
      `cx 摆幅 ${rowReport.centroidSpread}`,
  );
  return out.join('\n');
}

function formatMirror(report) {
  const out = [];
  out.push('');
  out.push('[镜像] row0 第 n 格 与 row1 第 n 格水平翻转后逐像素 (RGBA) 比较');
  out.push(`${pad('col', 4)} ${pad('diffPx', 9)} ${pad('diffRatio', 11)} ${pad('maxDelta', 9)} ${pad('equal', 6)}`);
  out.push('-'.repeat(44));
  for (const m of report.mirror) {
    out.push(`${pad(m.col, 4)} ${pad(m.diffPixels, 9)} ${pad(pct(m.diffRatio), 11)} ${pad(m.maxChannelDelta, 9)} ${pad(m.equal ? 'yes' : 'NO', 6)}`);
  }
  return out.join('\n');
}

function formatTotals(report) {
  const t = report.totals;
  const out = [];
  out.push('');
  out.push('[全表统计]');
  out.push(`  尺寸            ${report.geometry.width}x${report.geometry.height} (期望 ${GATE.expectWidth}x${GATE.expectHeight}) ${report.geometry.sizeOk ? 'OK' : 'MISMATCH'}`);
  out.push(`  可见像素        ${t.visiblePixels} (${pct(t.visibleRatio)} of ${t.pixels})`);
  out.push(`  不同 RGB 颜色   ${t.distinctColors}${t.distinctColorsCapped ? ' (capped)' : ''}  [硬线 <=${GATE.maxDistinctColors}, 目标 <=${GATE.targetDistinctColors}]`);
  out.push(`  半透明像素      ${t.semiPixels} (${pct(t.semiRatioOfAll)} of all, ${pct(t.semiRatioOfVisible)} of visible)  [硬线 0]`);
  out.push(`  可见像素均 alpha ${t.meanAlphaVisible}`);
  out.push(`  轮廓像素        ${t.edgePixels}，其中半透明 ${t.edgeSemiPixels}`);
  out.push(`  alpha 边缘平均覆盖 ${t.edgeMeanCoverage} (1.0 = 硬边；AA 会明显小于 1)`);
  if (t.paletteTop && t.paletteTop.length) {
    out.push(`  调色板 Top${Math.min(8, t.paletteTop.length)}: ${t.paletteTop.slice(0, 8).map((p) => `${p.hex}x${p.count}`).join(' ')}`);
  }
  return out.join('\n');
}

function formatBlockSummary(gate) {
  const out = [];
  out.push('');
  out.push('[块对齐一致率] 每格完整 k x k 块中 RGBA 全同的比例（1.0000 = 完全像素化）');
  out.push(`${pad('k', 4)} ${pad('minRate', 9)} ${pad('<1 的格数', 10)} ${pad('最差格', 12)}`);
  out.push('-'.repeat(40));
  for (const k of PROBE_SIZES) {
    const s = gate.blockSummary[`k${k}`];
    const worst = s.worstCell ? `r${s.worstCell.row}c${s.worstCell.col}` : '-';
    out.push(`${pad(k, 4)} ${pad(rate(s.minRate), 9)} ${pad(s.cellsBelowOne, 10)} ${pad(worst, 12)}`);
  }
  return out.join('\n');
}

function formatComponents(gate) {
  const list = gate.metrics.components.cells;
  const out = [];
  out.push('');
  out.push(`[连通域] 每格 alpha>0 的 4 邻接块数（必须 = ${GATE.componentsPerCellMax}；>1 = 部件脱开）`);
  for (const row of [0, 1]) {
    const rowCells = list.filter((c) => c.row === row);
    out.push(`  r${row}: ` + rowCells.map((c) => `c${c.col}=${c.n4}`).join(' '));
  }
  const bad = list.filter((c) => c.n4 > GATE.componentsPerCellMax);
  if (bad.length) {
    out.push('  ⚠ 多连通域明细（次块 bbox = 格内坐标）:');
    for (const b of bad) {
      out.push(
        `    ${b.rc.padEnd(6)} n4=${b.n4} n8=${b.n8}  次块 ${b.second.w}x${b.second.h}@(${b.second.x},${b.second.y}) ` +
          `area=${b.second.area}  主/次面积比=${b.areaRatio}`,
      );
    }
  } else {
    out.push(`  ✓ 全部 ${list.length} 格 n4=1`);
  }
  return out.join('\n');
}

function formatFrames(gate) {
  const out = [];
  out.push('');
  out.push('[帧去重] col1..16 必须两两不同（逐像素 diff=0 即重复帧）');
  for (const d of gate.metrics.frames.distinct) out.push(`  r${d.row}: 唯一帧 ${d.distinct}/${d.total}`);
  for (const a of gate.metrics.frames.adjacent) {
    out.push(`  r${a.row} 相邻帧 diff: [${a.series.join(',')}]  16->1=${a.wrapDiff}`);
  }
  const dups = gate.metrics.frames.duplicatePairs;
  out.push(dups.length ? `  ⚠ 重复对: ${dups.join('  ')}` : '  ✓ 无重复帧对');
  return out.join('\n');
}

function formatGate(gate) {
  const out = [];
  out.push('');
  out.push(`[闸门] 判定口径: ${gate.caliber}；结果: ${gate.status}`);
  out.push(`${pad('#', 3)} ${pad('状态', 5)} ${pad('判据', 44)} ${pad('实测', 26)} 限值`);
  out.push('-'.repeat(108));
  gate.checks.forEach((c, i) => {
    const st = c.status === 'pass' ? 'PASS' : c.status === 'fail' ? 'FAIL' : c.status === 'warn' ? 'WARN' : 'INFO';
    out.push(
      `${pad(i + 1, 3)} ${pad(st, 5)} ${padR(c.title, 44)} ${padR(String(c.actual), 26)} ${c.limit}` +
        (c.message ? `\n      -> ${c.message}` : ''),
    );
  });
  out.push('');
  out.push(
    `汇总: PASS ${gate.passed} / WARN ${gate.warnings} / FAIL ${gate.failures} -> ${gate.status}` +
      (gate.failures ? ' (退出码 1)' : ' (退出码 0)'),
  );
  return out.join('\n');
}

/* ---------------- 任务口径的四条固定告警 ----------------
 * 与上面的“验收闸门”并存：闸门是给新像素化图的强判据，这四条是需求里点名的
 * 通用红黄线（>2px 脚底漂移 / >3px 相邻帧 bbox 抖动 / >20000 颜色 / >2% 半透明），
 * 阈值按需求原样，不随 GATE 变化。 */
const ALERT_SPEC = {
  footDriftPx: 2,
  bboxJitterAdjacentPx: 3,
  distinctColors: 20000,
  semiRatioOfAll: 0.02,
};

function buildAlerts(report) {
  const rows = report.rows || [];
  const maxOf = (key) => (rows.length ? Math.max(...rows.map((r) => r[key] || 0)) : 0);
  const footDrift = maxOf('footDriftPx');
  const jitterY = maxOf('bboxJitterY');
  const jitterX = maxOf('bboxJitterX');
  const colors = report.totals.distinctColors;
  const semi = report.totals.semiRatioOfAll === null ? 0 : report.totals.semiRatioOfAll;
  const mk = (id, message, threshold, actual, triggered) => ({ id, message, threshold, actual, triggered });
  return {
    thresholds: { ...ALERT_SPEC },
    items: [
      mk('footDrift', `行内各帧脚底 y 漂移 <= ${ALERT_SPEC.footDriftPx}px`, ALERT_SPEC.footDriftPx, footDrift, footDrift > ALERT_SPEC.footDriftPx),
      mk('bboxJitterAdjacent', `相邻帧 bbox 纵向抖动 <= ${ALERT_SPEC.bboxJitterAdjacentPx}px`, ALERT_SPEC.bboxJitterAdjacentPx, jitterY, jitterY > ALERT_SPEC.bboxJitterAdjacentPx),
      mk('distinctColors', `全表不同 RGB 颜色数 <= ${ALERT_SPEC.distinctColors}`, ALERT_SPEC.distinctColors, colors, colors > ALERT_SPEC.distinctColors),
      mk('semiRatio', `半透明像素占比 <= ${pct(ALERT_SPEC.semiRatioOfAll)}`, ALERT_SPEC.semiRatioOfAll, semi, semi > ALERT_SPEC.semiRatioOfAll),
    ],
    bboxJitterXInfo: jitterX, // 横向抖动属走路 stride，仅记录不进告警
  };
}

function formatAlerts(alerts) {
  const out = ['', '[任务口径告警] 阈值按需求固定（与上面闸门并存）'];
  const hdr = `${pad('id', 22)} ${pad('阈值', 14)} ${pad('实测', 14)} ${pad('状态', 6)}`;
  out.push(hdr);
  out.push('-'.repeat(hdr.length));
  for (const a of alerts.items) {
    const actual = typeof a.actual === 'number' && !Number.isInteger(a.actual) ? a.actual.toFixed(4) : String(a.actual);
    out.push(`${pad(a.id, 22)} ${pad(String(a.threshold), 14)} ${pad(actual, 14)} ${pad(a.triggered ? 'TRIGGERED' : 'ok', 6)}  ${a.message}`);
  }
  out.push(`  注：bbox 横向抖动 max=${alerts.bboxJitterXInfo}px 属走路 stride，不作告警`);
  return out.join('\n');
}

function printHuman(report, gate) {
  console.log(`hero 精灵表验收  ${displayPath(report.sheet.path)}`);
  console.log(`  png: ${report.sheet.bytes} bytes  mtime=${report.sheet.mtime}  sha256=${String(report.sheet.sha256).slice(0, 16)}...`);
  if (report.webp && report.webp.exists) {
    console.log(`  webp: ${report.webp.bytes} bytes  mtime=${report.webp.mtime}  newer=${report.webp.mtimeMs >= report.sheet.mtimeMs}`);
  } else {
    console.log('  webp: (缺失)');
  }
  console.log(formatCells(report));
  for (const rowReport of report.rows) console.log(formatRowSeries(report, rowReport));
  console.log(formatMirror(report));
  console.log(formatTotals(report));
  console.log(formatBlockSummary(gate));
  console.log(formatComponents(gate));
  console.log(formatFrames(gate));
  console.log(formatAlerts(buildAlerts(report)));
  console.log(formatGate(gate));
  // 末尾机器可读 metrics（单行，便于 grep/awk；完整结果在 gate_result.json）
  console.log(`METRICS ${JSON.stringify({
    verdict: gate.status,
    sheet: gate.metrics.sheet,
    cells: gate.metrics.cells,
    distinctColors: gate.metrics.distinctColors,
    semiPixels: gate.metrics.semiPixels,
    semiRatio: gate.metrics.semiRatio,
    bottomEdge: gate.metrics.bottomEdge,
    bboxJitterY: gate.metrics.bboxJitterY,
    mirrorDiffPixels: gate.metrics.mirrorDiffPixels,
    blockRates: gate.metrics.blockRates,
    failures: gate.checks.filter((c) => c.status === 'fail').map((c) => c.id),
    warnings: gate.checks.filter((c) => c.status === 'warn').map((c) => c.id),
  })}`);
}

/* ---------------- 入口 ---------------- */
function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误: ${err.message}`);
    printUsage();
    process.exit(2);
  }
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const sheetPath = resolveSheetPath(opts.sheet);
  const sheetStat = safeStat(sheetPath);
  const webpStat = safeStat(WEBP_PATH);

  let img = null;
  let readable = false;
  let error = null;
  if (!sheetStat.exists) {
    error = '文件不存在';
  } else {
    try {
      img = readImage(sheetPath);
      readable = !!img && img.width > 0 && img.height > 0;
      if (!readable) error = '解码结果为空';
    } catch (err) {
      error = err && err.message ? err.message : String(err);
    }
  }

  const meta = {
    sheet: {
      path: sheetPath,
      displayPath: displayPath(sheetPath),
      exists: sheetStat.exists,
      readable,
      error,
      bytes: sheetStat.bytes,
      mtime: sheetStat.mtime,
      mtimeMs: sheetStat.mtimeMs,
      sha256: sha256OfFile(sheetPath),
    },
    webp: {
      path: WEBP_PATH,
      displayPath: displayPath(WEBP_PATH),
      exists: webpStat.exists,
      bytes: webpStat.bytes,
      mtime: webpStat.mtime,
      mtimeMs: webpStat.mtimeMs,
      header: webpStat.exists ? readWebpHeader(fs.readFileSync(WEBP_PATH)) : { ok: false, reason: 'missing' },
    },
  };

  if (!readable) {
    const gate = {
      caliber: 'pixel-4x4',
      status: 'FAIL',
      verdict: 'FAIL',
      failures: 1,
      warnings: 0,
      passed: 0,
      checks: [check('file.readable', '读取 assets/hero.png', FAIL, 'unreadable', '可读 PNG', error)],
      blockSummary: {},
      thresholds: { ...GATE, block8Mode: opts.block8 },
      metrics: { sheet: null, cells: 0, distinctColors: null, semiPixels: null, bottomEdge: null, bboxJitterY: null, mirrorDiffPixels: null, blockRates: {} },
    };
    const payload = {
      tool: 'verify_hero_sheet',
      schemaVersion: 3,
      caliber: 'pixel-4x4',
      generatedAt: new Date().toISOString(),
      verdict: 'FAIL',
      sheet: meta.sheet,
      webp: meta.webp,
      validation: { ok: false, errors: [`无法读取输入图: ${error}`] },
      alerts: { thresholds: { ...ALERT_SPEC }, items: [], bboxJitterXInfo: 0 },
      gate,
    };
    writeGateResult(payload);
    if (opts.json) {
      const text = JSON.stringify(payload, null, 2);
      console.log(text);
      if (opts.out) fs.writeFileSync(opts.out, text + '\n', 'utf8');
    } else {
      console.error(`无法读取输入图: ${error}`);
      console.log(`METRICS ${JSON.stringify({ verdict: 'FAIL', failures: ['file.readable'] })}`);
    }
    process.exit(2); // 2 = 参数/读图错误（与 1 = 判定 FAIL 区分）
  }

  const report = buildReport(img, meta);
  const gate = evaluateGate({ report, block8Mode: opts.block8 });
  const payload = {
    tool: report.tool,
    schemaVersion: report.schemaVersion,
    caliber: report.caliber,
    generatedAt: report.generatedAt,
    verdict: gate.status,
    sheet: report.sheet,
    webp: report.webp,
    validation: report.validation,
    alerts: buildAlerts(report),
    geometry: report.geometry,
    totals: report.totals,
    cells: report.cells,
    rows: report.rows,
    mirror: report.mirror,
    limits: report.limits,
    gate,
  };

  writeGateResult(payload);

  if (opts.json) {
    const text = JSON.stringify(payload, null, 2);
    console.log(text);
    if (opts.out) fs.writeFileSync(opts.out, text + '\n', 'utf8');
  } else {
    printHuman(report, gate);
    if (opts.out) {
      const text = JSON.stringify(payload, null, 2);
      fs.writeFileSync(opts.out, text + '\n', 'utf8');
    }
  }

  process.exit(gate.status === 'PASS' ? 0 : 1);
}

function writeGateResult(payload) {
  try {
    fs.writeFileSync(GATE_RESULT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  } catch (err) {
    console.error(`警告: 无法写入 ${displayPath(GATE_RESULT_PATH)}: ${err.message}`);
  }
}

main();
