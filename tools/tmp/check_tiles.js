'use strict';
/* ==========================================================================
   地图像素瓦片图集验收（临时脚本，不进产品路径）
   用法: node tools/tmp/check_tiles.js

   检查项：
   1) 连跑两次 node tools/gen_tiles.js，atlas.png / atlas.json 字节级一致（sha256 相同）
   2) atlas.json 可 JSON.parse，tileSize=16、cols/rows 与 PNG 尺寸吻合、16 的整数倍
   3) task-8 必需键名全覆盖、坐标合法且不重复
   4) 整图硬 alpha（只有 0/255）、无半透明像素
   5) 调色板 ≤48 色，且所有不透明像素颜色都来自 tools/gen_tiles.js 的固定调色板
   6) 结构性瓦片（wall / floor_* / grass / track_* / sky）左右/上下接缝连续
   7) 每个瓦片非空；window 有透明窗洞
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { ROOT, readImage } = require('../lib');
const {
  TILE,
  COLS,
  TILE_NAMES,
  REQUIRED_TILES,
  PALETTE_HEX,
} = require('../gen_tiles');

const ATLAS = path.join(ROOT, 'assets', 'tiles', 'atlas.png');
const META = path.join(ROOT, 'assets', 'tiles', 'atlas.json');
const GEN = path.join(ROOT, 'tools', 'gen_tiles.js');

const failures = [];
const warnings = [];
function fail(msg) {
  failures.push(msg);
  console.log('FAIL', msg);
}
function warn(msg) {
  warnings.push(msg);
  console.log('WARN', msg);
}
function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/* ------------------------------------------------ 1) 确定性：连跑两次 --- */
function runGenerator() {
  const r = spawnSync(process.execPath, [GEN], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gen_tiles.js exit ${r.status}\n${r.stderr || r.stdout}`);
  return {
    png: fs.readFileSync(ATLAS),
    json: fs.readFileSync(META),
  };
}

const run1 = runGenerator();
const run2 = runGenerator();
const shaPng1 = sha(run1.png);
const shaPng2 = sha(run2.png);
const shaJson1 = sha(run1.json);
const shaJson2 = sha(run2.json);
const deterministic = shaPng1 === shaPng2 && shaJson1 === shaJson2 && run1.png.equals(run2.png);
if (!deterministic) fail(`生成器不确定：png ${shaPng1.slice(0, 12)} vs ${shaPng2.slice(0, 12)}`);
console.log(`determinism  png sha256=${shaPng1}`);
console.log(`             json sha256=${shaJson1}`);
console.log(`             两次运行 ${deterministic ? '一致' : '不一致'}`);

/* --------------------------------------------------- 2) atlas.json 结构 --- */
let meta;
try {
  meta = JSON.parse(run2.json.toString('utf8'));
} catch (err) {
  fail(`atlas.json 无法 JSON.parse：${err.message}`);
}

if (meta) {
  if (meta.tileSize !== TILE) fail(`atlas.json tileSize=${meta.tileSize}，期望 ${TILE}`);
  if (!Number.isInteger(meta.cols) || meta.cols <= 0) fail(`atlas.json cols 非法：${meta.cols}`);
  if (!Number.isInteger(meta.rows) || meta.rows <= 0) fail(`atlas.json rows 非法：${meta.rows}`);
  if (!meta.tiles || typeof meta.tiles !== 'object') fail('atlas.json 缺少 tiles 对象');

  const atlas = readImage(ATLAS);
  if (atlas.width % TILE !== 0 || atlas.height % TILE !== 0) {
    fail(`atlas 尺寸 ${atlas.width}x${atlas.height} 不是 ${TILE} 的整数倍`);
  }
  if (meta.cols * TILE !== atlas.width) fail(`cols ${meta.cols} × ${TILE} != atlas.width ${atlas.width}`);
  if (meta.rows * TILE !== atlas.height) fail(`rows ${meta.rows} × ${TILE} != atlas.height ${atlas.height}`);

  /* ------------------------------------------- 3) 必需键名 / 坐标合法性 --- */
  const missing = REQUIRED_TILES.filter((name) => !meta.tiles[name]);
  if (missing.length) fail(`缺少必需瓦片键：${missing.join(', ')}`);

  const seen = new Map();
  for (const [name, pos] of Object.entries(meta.tiles)) {
    if (!Array.isArray(pos) || pos.length !== 2) {
      fail(`瓦片 ${name} 坐标不是 [col,row]：${JSON.stringify(pos)}`);
      continue;
    }
    const [col, row] = pos;
    if (!Number.isInteger(col) || !Number.isInteger(row)) fail(`瓦片 ${name} 坐标不是整数`);
    if (col < 0 || col >= meta.cols || row < 0 || row >= meta.rows) {
      fail(`瓦片 ${name} 坐标越界：${col},${row}`);
    }
    const key = `${col},${row}`;
    if (seen.has(key)) fail(`瓦片坐标重复：${key}（${seen.get(key)} 与 ${name}）`);
    seen.set(key, name);
  }

  /* ------------------------------------------------- 4) 硬 alpha / 色数 --- */
  const stats = new Map();
  let semi = 0;
  let opaque = 0;
  for (let i = 0; i < atlas.data.length; i += 4) {
    const a = atlas.data[i + 3];
    if (a === 0) continue;
    if (a !== 255) {
      semi++;
      continue;
    }
    opaque++;
    const key = (atlas.data[i] << 16) | (atlas.data[i + 1] << 8) | atlas.data[i + 2];
    stats.set(key, (stats.get(key) || 0) + 1);
  }
  if (semi !== 0) fail(`存在半透明像素 ${semi} 个（要求硬 alpha 0/255）`);
  const used = new Set([...stats.keys()].map((k) => '#' + k.toString(16).padStart(6, '0')));
  const declared = new Set(PALETTE_HEX);
  const extra = [...used].filter((c) => !declared.has(c));
  if (extra.length) fail(`使用了固定调色板之外的颜色：${extra.join(', ')}`);
  if (used.size > 48) fail(`实际使用 ${used.size} 色 > 48`);
  if (PALETTE_HEX.length > 48) fail(`固定调色板声明 ${PALETTE_HEX.length} 色 > 48`);
  console.log(`alpha        opaque=${opaque} semi=${semi}`);
  console.log(`palette      声明 ${PALETTE_HEX.length} 色 / 实际使用 ${used.size} 色（上限 48）`);

  /* ---------------------------------------------- 5) 接缝连续性（结构瓦片） --- */
  const SEAMLESS = ['wall', 'wall_top', 'floor_a', 'floor_b', 'floor_seam', 'ceiling', 'grass', 'track_lane', 'track_line_h', 'track_line_v', 'sky'];
  const tileOf = (name) => {
    const [col, row] = meta.tiles[name];
    return atlas.crop(col * TILE, row * TILE, TILE, TILE);
  };
  const dist = (img, x1, y1, x2, y2) => {
    const a = (y1 * TILE + x1) * 4;
    const b = (y2 * TILE + x2) * 4;
    let d = 0;
    for (let c = 0; c < 4; c++) d += Math.abs(img.data[a + c] - img.data[b + c]);
    return d;
  };
  const seamMetrics = [];
  for (const name of SEAMLESS) {
    if (!meta.tiles[name]) continue;
    const img = tileOf(name);
    // 横向接缝：右边缘 x=15 与左边缘 x=0 相接
    let edgeMax = 0;
    for (let y = 0; y < TILE; y++) edgeMax = Math.max(edgeMax, dist(img, TILE - 1, y, 0, y));
    let interiorMax = 0;
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE - 1; x++) interiorMax = Math.max(interiorMax, dist(img, x, y, x + 1, y));
    }
    // 纵向接缝
    let edgeMaxV = 0;
    for (let x = 0; x < TILE; x++) edgeMaxV = Math.max(edgeMaxV, dist(img, x, TILE - 1, x, 0));
    let interiorMaxV = 0;
    for (let x = 0; x < TILE; x++) {
      for (let y = 0; y < TILE - 1; y++) interiorMaxV = Math.max(interiorMaxV, dist(img, x, y, x, y + 1));
    }
    const okH = edgeMax <= interiorMax;
    const okV = edgeMaxV <= interiorMaxV;
    if (!okH) fail(`${name} 横向接缝不连续：边缘色差 ${edgeMax} > 内部最大相邻色差 ${interiorMax}`);
    if (!okV) fail(`${name} 纵向接缝不连续：边缘色差 ${edgeMaxV} > 内部最大相邻色差 ${interiorMaxV}`);
    seamMetrics.push({ name, edgeMax, interiorMax, edgeMaxV, interiorMaxV, ok: okH && okV });
  }
  console.log('seams        瓦片            横向(边缘/内部)   纵向(边缘/内部)');
  for (const m of seamMetrics) {
    console.log(
      `             ${m.name.padEnd(14)} ${String(m.edgeMax).padStart(3)}/${String(m.interiorMax).padEnd(3)}        ${String(m.edgeMaxV).padStart(3)}/${String(m.interiorMaxV).padEnd(3)}   ${m.ok ? 'OK' : 'FAIL'}`
    );
  }

  /* ----------------------------------------- 6) 逐瓦片非空 / window 窗洞 --- */
  for (const name of TILE_NAMES) {
    if (!meta.tiles[name]) continue;
    const img = tileOf(name);
    let area = 0;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) area++;
    if (area === 0) fail(`瓦片 ${name} 全透明（空瓦片）`);
  }
  const win = tileOf('window');
  let hole = 0;
  for (let y = 4; y <= 11; y++) {
    for (let x = 4; x <= 11; x++) {
      if (x === 7 || x === 8 || y === 7 || y === 8) continue;
      if (win.data[(y * TILE + x) * 4 + 3] === 0) hole++;
    }
  }
  const holeExpect = 36;
  if (hole !== holeExpect) fail(`window 透明窗洞像素 ${hole}，期望 ${holeExpect}（4 块 3×3 窗格）`);
  console.log(`window       透明窗洞像素=${hole}/36（4 块 3×3 窗格，2px 中挺）`);

  /* -------------------------------------------------------- 7) 键名简表 --- */
  console.log('\nrequired tile -> [col,row]');
  for (const name of REQUIRED_TILES) {
    const pos = meta.tiles[name];
    console.log(`  ${name.padEnd(16)} ${pos ? `[${pos[0]},${pos[1]}]` : 'MISSING'}`);
  }
  const extraKeys = Object.keys(meta.tiles).filter((k) => !REQUIRED_TILES.includes(k));
  if (extraKeys.length) {
    console.log(`\nextra tile (可选，供渲染层用): ${extraKeys.map((k) => `${k}[${meta.tiles[k]}]`).join('  ')}`);
  }
  console.log(`\ntile count  ${Object.keys(meta.tiles).length} 个（必需 ${REQUIRED_TILES.length} 个）`);
  console.log(`atlas       ${atlas.width}x${atlas.height}px  cols=${meta.cols} rows=${meta.rows} tile=${meta.tileSize}px`);
}

/* ------------------------------------------------------------- 汇总 --- */
if (failures.length) {
  console.error(`\n=== FAIL：${failures.length} 项不合格 ===`);
  process.exit(1);
}
console.log(`\n=== PASS：键名覆盖 ${REQUIRED_TILES.length}/${REQUIRED_TILES.length}，确定性 OK，色数 ≤48，硬 alpha，接缝连续 ===`);
if (warnings.length) console.log(`(${warnings.length} 条 WARN)`);
process.exit(0);
