'use strict';
/* ==========================================================================
   生成 fetch-free 图集数据模块 js/atlas-data.js（file:// 直接双击也能用）

   背景：file:// 下 fetch 三个 atlas.json 会被浏览器拦截、canvas 裁图
   还会被 taint；因此把三个 atlas.json 与天空文件清单内联成普通 <script>：
       window.__ATLAS_DATA = { ui:{...}, props:{...}, tiles:{...}, sky:[...] };

   确定性：key 递归按字典序排序、无时间戳/随机、UTF-8 无 BOM；
   每次生成后回读文件并深比较，确保内容与三个 atlas.json 完全一致。

   用法:
     node tools/gen_atlas_data.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { ROOT, toUrlPath } = require('./lib/paths');
const { pngInfo } = require('./lib/png');

const OUT_FILE = path.join(ROOT, 'js', 'atlas-data.js');
const UI_PNG = path.join(ROOT, 'assets', 'ui', 'atlas.png');
const SOURCES = {
  ui: path.join(ROOT, 'assets', 'ui', 'atlas.json'),
  props: path.join(ROOT, 'assets', 'props', 'atlas.json'),
  tiles: path.join(ROOT, 'assets', 'tiles', 'atlas.json'),
};
const SKY_DIR = path.join(ROOT, 'assets', 'sky');
const SKY_RE = /^sky_\d+\.png$/;

/* ------------------------------------------------------------ 工具 --- */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读取失败 ${path.relative(ROOT, file)}：${err.message}`);
  }
  if (text.charCodeAt(0) === 0xfeff) throw new Error(`${path.relative(ROOT, file)} 带 BOM，请确认源文件`);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${path.relative(ROOT, file)} 不是合法 JSON：${err.message}`);
  }
}

/** 递归按键名排序（数组保持原顺序，例如 rect=[x,y,w,h]） */
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

/** 深比较（对象 key 顺序无关，数组顺序敏感） */
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (a && b && typeof a === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.length !== kb.length) return false;
    return ka.every((key, i) => key === kb[i] && deepEqual(a[key], b[key]));
  }
  return false;
}

function listSky() {
  let entries;
  try {
    entries = fs.readdirSync(SKY_DIR, { withFileTypes: true });
  } catch (err) {
    throw new Error(`读取天空目录失败：${err.message}`);
  }
  const files = entries
    .filter((entry) => entry.isFile() && SKY_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!files.length) throw new Error('assets/sky 下没有 sky_*.png');
  // 只收实际存在的文件（readdir 已保证），并转成相对 URL 路径
  return files.map((name) => toUrlPath(path.join(SKY_DIR, name)));
}

/* ------------------------------------------------------------ 主流程 --- */
function main() {
  const source = {
    ui: readJson(SOURCES.ui),
    props: readJson(SOURCES.props),
    tiles: readJson(SOURCES.tiles),
    sky: listSky(),
  };
  // ui atlas 的纯数值元信息（不内联图片；切片 PNG 由 tools/gen_ui.js 生成）
  const uiPng = fs.readFileSync(UI_PNG);
  const uiInfo = pngInfo(uiPng);

  // 顶层顺序固定为 ui / uiAtlasSize / props / tiles / sky；内部 key 递归排序
  const data = {
    ui: sortValue(source.ui),
    uiAtlasSize: [uiInfo.width, uiInfo.height],
    props: sortValue(source.props),
    tiles: sortValue(source.tiles),
    sky: source.sky,
  };
  const text = `window.__ATLAS_DATA = ${JSON.stringify(data)};\n`;
  const buf = Buffer.from(text, 'utf8');

  // 安全断言：无 BOM、无绝对路径 / 本地文件协议 URL、无盘符
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) throw new Error('输出带 BOM');
  if (text.includes(ROOT)) throw new Error('输出包含项目绝对路径');
  if (/\b[A-Za-z]:[\\/]/.test(text)) throw new Error('输出包含盘符绝对路径');
  if (/file:\/\//i.test(text)) throw new Error('输出包含本地文件协议 URL');
  if (/\\/.test(text)) throw new Error('输出包含反斜杠路径（应为 URL 风格 /）');

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, buf);

  // 回读文件并深比较，确保「生成内容 == 三个 JSON」
  const back = fs.readFileSync(OUT_FILE, 'utf8');
  if (back !== text) throw new Error('回读内容与写入内容不一致');
  const m = back.match(/^window\.__ATLAS_DATA = ([\s\S]*);\n$/);
  if (!m) throw new Error('输出格式不是 window.__ATLAS_DATA = {...};');
  let parsed;
  try {
    parsed = JSON.parse(m[1]);
  } catch (err) {
    throw new Error(`输出 JSON 片段无法解析：${err.message}`);
  }
  if (!deepEqual(parsed, data)) throw new Error('回读数据与生成数据深比较不一致');
  if (!deepEqual(data.ui, source.ui)) throw new Error('ui 与 assets/ui/atlas.json 不一致');
  if (!deepEqual(data.props, source.props)) throw new Error('props 与 assets/props/atlas.json 不一致');
  if (!deepEqual(data.tiles, source.tiles)) throw new Error('tiles 与 assets/tiles/atlas.json 不一致');
  if (!deepEqual(data.sky, source.sky)) throw new Error('sky 列表与目录内容不一致');
  // uiAtlasSize 纯数值元信息自检
  if (!Array.isArray(data.uiAtlasSize) || data.uiAtlasSize.length !== 2) throw new Error('uiAtlasSize 非法');
  if (data.uiAtlasSize[0] !== uiInfo.width || data.uiAtlasSize[1] !== uiInfo.height) {
    throw new Error('uiAtlasSize 与 assets/ui/atlas.png 尺寸不一致');
  }

  // 计数（报告用）
  const uiTiles = Object.keys(data.ui.tiles || {}).length;
  const uiSlices = Object.keys(data.ui.slices || {}).length;
  const propCount = Object.keys(data.props.sprites || {}).length;
  const tileCount = Object.keys(data.tiles.tiles || {}).length;
  const skyCount = data.sky.length;

  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  console.log(`atlas-data -> ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`  bytes    ${buf.length}`);
  console.log(`  sha256   ${sha}`);
  console.log(`  ui       tiles=${uiTiles} slices=${uiSlices}；uiAtlasSize=${data.uiAtlasSize.join('x')}（切片 PNG 见 assets/ui/slices/）`);
  console.log(`  props    sprites=${propCount}`);
  console.log(`  tiles    ${tileCount} 个（tileSize=${data.tiles.tileSize}, cols=${data.tiles.cols}, rows=${data.tiles.rows}）`);
  console.log(`  sky      ${skyCount} 张：${data.sky.join(', ')}`);
  console.log(`  深比较   与三个 atlas.json 完全一致；无 BOM / 绝对路径 / 本地文件协议 URL`);
}

if (require.main === module) main();

module.exports = { main, sortValue, deepEqual };
