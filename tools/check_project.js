'use strict';
/* ==========================================================================
   零依赖项目自检：路径、资源、Python 残留、JS 语法、精灵表尺寸。
   用法: node tools/check_project.js
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT } = require('./lib/paths');
const { readImage } = require('./lib');

const failures = [];
const warnings = [];

function fail(message) {
  failures.push(message);
}

function warn(message) {
  warnings.push(message);
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function requireFile(rel) {
  if (!exists(rel)) fail(`missing required file: ${rel}`);
}

function textFiles(dir = ROOT) {
  const out = [];
  const skip = new Set(['.git', '.dsh-progress', 'node_modules', 'tools\\ref', 'tools/ref', 'assets', 'dist', 'src-tauri']);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (entry.isDirectory()) out.push(...textFiles(full));
    else if (/\.(js|json|html|css|webmanifest)$/i.test(entry.name)) out.push({ full, rel });
  }
  return out;
}

/* ------------------------------------------------------------ 1. 文件 --- */
for (const rel of [
  'index.html',
  'css/style.css',
  'js/game.js',
  'js/pwa.js',
  'sw.js',
  'manifest.webmanifest',
  'package.json',
  'assets/hero.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'tools/lib/paths.js',
  'tools/lib/rig.js',
  'tools/gen_icons.js',
  'tools/rig_pipeline.js',
  'tools/characters/hero.json',
  'tools/build_rig_sheet.js',
  'tools/serve.js',
  'roles/SJY/img (8).png',
  'tools/ref/src/img1_1024.png',
]) {
  requireFile(rel);
}
for (let i = 0; i < 16; i++) {
  const tag = String(i).padStart(2, '0');
  for (const layer of ['body', 'armfar', 'armnear']) {
    requireFile(path.join('tools', 'ref', 'rig', 'hero', `walk_${tag}_${layer}.png`));
  }
}
for (const dir of [path.join('tools', '__pycache__')]) {
  if (fs.existsSync(path.join(ROOT, dir))) fail(`legacy Python directory still exists: ${dir}`);
}

/* ------------------------------------------------------- 2. Python 残留 --- */
const pyFiles = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === '.dsh-progress' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__') fail(`Python cache directory remains: ${path.relative(ROOT, full)}`);
      walk(full);
    } else if (/\.(py|pyc|pyo)$/i.test(entry.name)) pyFiles.push(path.relative(ROOT, full));
  }
})(ROOT);
if (pyFiles.length) fail(`Python artifacts remain: ${pyFiles.join(', ')}`);

/* ------------------------------------------------ 3. 路径 / 代码扫描 --- */
const badPatterns = [
  [/E:\\mad/i, 'hardcoded drive path'],
  [/E:\/[Mm]ad/i, 'hardcoded drive path'],
  [/C:\\Users\\/i, 'hardcoded Windows user path'],
  [/\/Users\//, 'hardcoded macOS user path'],
  [/file:\/\/\//i, 'hardcoded file URL'],
];
for (const { full, rel } of textFiles()) {
  let text;
  try {
    text = fs.readFileSync(full, 'utf8');
  } catch {
    continue;
  }
  for (const [re, why] of badPatterns) {
    if (re.test(text)) fail(`${rel}: ${why}`);
  }
  if (/\bpython(3(\.\d+)?)?\s+tools[\\/]/i.test(text)) fail(`${rel}: Python command reference`);
  if (/from\s+['"][^'"]+\.py['"]/.test(text)) fail(`${rel}: Python import`);
}

/* ------------------------------------------------------ 4. 包依赖为零 --- */
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (pkg[key] && Object.keys(pkg[key]).length) fail(`package.json has ${key}`);
  }
} catch (err) {
  fail(`package.json unreadable: ${err.message}`);
}

/* ---------------------------------------------------------- 5. JS 语法 --- */
for (const { full, rel } of textFiles()) {
  if (!rel.endsWith('.js')) continue;
  const r = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
  if (r.status !== 0) fail(`${rel}: syntax error\n${(r.stderr || '').trim()}`);
}

/* ------------------------------------------------------ 6. 运行时断言 --- */
const app = fs.readFileSync(path.join(ROOT, 'js', 'game.js'), 'utf8');
if (!/const\s+FRAME_COLS\s*=\s*17\b/.test(app)) fail('game.js FRAME_COLS is not 17');
if (!/const\s+FRAME_ROWS\s*=\s*2\b/.test(app)) fail('game.js FRAME_ROWS is not 2');
if (!/assets\/hero\.webp/.test(app) || !/assets\/hero\.png/.test(app)) {
  fail('game.js does not reference relative hero assets');
}

try {
  const hero = readImage(path.join(ROOT, 'assets', 'hero.png'));
  if (hero.width !== 17 * 320 || hero.height !== 2 * 460) {
    fail(`assets/hero.png is ${hero.width}x${hero.height}, expected 5440x920`);
  }
} catch (err) {
  fail(`assets/hero.png unreadable: ${err.message}`);
}

const webpPath = path.join(ROOT, 'assets', 'hero.webp');
const pngPath = path.join(ROOT, 'assets', 'hero.png');
if (!exists('assets/hero.webp')) {
  warn('assets/hero.webp missing: game falls back to PNG (normal without ffmpeg)');
} else if (fs.statSync(webpPath).mtimeMs < fs.statSync(pngPath).mtimeMs) {
  // 游戏优先加载 webp；webp 比 png 旧就说明它会盖掉新构建的图
  fail('assets/hero.webp is older than assets/hero.png: rebuild or delete it, otherwise the page shows stale art');
}

/* ------------------------------------------------------ 7. PWA 完整性 --- */
try {
  const manifestPath = path.join(ROOT, 'manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  for (const key of ['name', 'short_name', 'start_url', 'scope', 'display', 'theme_color', 'background_color']) {
    if (!manifest[key]) fail(`manifest.webmanifest 缺少 ${key}`);
  }
  if (manifest.display !== 'standalone') {
    warn(`manifest display 是 ${manifest.display}，安装后不是独立窗口`);
  }

  // start_url / scope 必须是相对值，否则子目录或 Tauri 自定义协议下会跑飞
  for (const key of ['start_url', 'scope', 'id']) {
    const v = manifest[key];
    if (v == null) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v) || v.startsWith('/')) {
      fail(`manifest ${key} 必须是相对路径，当前是 ${v}`);
    }
  }

  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  if (!icons.length) fail('manifest.webmanifest 没有任何 icons');
  let has512 = false;
  let hasMaskable = false;
  for (const icon of icons) {
    if (!icon || typeof icon.src !== 'string') {
      fail('manifest icons 里有条目缺少 src');
      continue;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(icon.src) || icon.src.startsWith('/')) {
      fail(`manifest icon 必须是相对路径：${icon.src}`);
    }
    if (!exists(icon.src)) fail(`manifest 引用的图标不存在：${icon.src}`);
    if (icon.sizes === '512x512') has512 = true;
    if (String(icon.purpose || '').includes('maskable')) hasMaskable = true;
  }
  if (!has512) fail('manifest 缺少 512x512 图标（安装提示与商店必需）');
  if (!hasMaskable) fail('manifest 缺少 maskable 图标（Android 自适应图标必需）');

  for (const shot of Array.isArray(manifest.screenshots) ? manifest.screenshots : []) {
    if (shot && typeof shot.src === 'string' && !exists(shot.src)) {
      fail(`manifest 截图不存在：${shot.src}`);
    }
  }
} catch (err) {
  fail(`manifest.webmanifest 无法解析：${err.message}`);
}

// Service Worker：预缓存清单必须真实存在，否则离线首开会白屏
try {
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  if (!/self\.addEventListener\(\s*['"]fetch['"]/.test(sw)) fail('sw.js 没有 fetch 处理器');
  if (!/self\.addEventListener\(\s*['"]install['"]/.test(sw)) fail('sw.js 没有 install 处理器');
  if (!/self\.addEventListener\(\s*['"]activate['"]/.test(sw)) fail('sw.js 没有 activate 处理器');

  const listed = [...sw.matchAll(/['"]\.\/([^'"]*)['"]/g)]
    .map((m) => m[1])
    .filter((p) => p && !p.includes('*'));
  for (const rel of new Set(listed)) {
    if (!exists(rel)) warn(`sw.js 预缓存条目不存在：${rel}（会被跳过，但建议清理）`);
  }
} catch (err) {
  fail(`sw.js 无法读取：${err.message}`);
}

// 页面接线：manifest / 图标 / pwa.js 都要挂上
try {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  if (!/rel=["']manifest["']/.test(html)) fail('index.html 没有引用 manifest');
  if (!/href=["']manifest\.webmanifest["']/.test(html)) fail('index.html 的 manifest 路径不是相对 manifest.webmanifest');
  if (!/js\/pwa\.js/.test(html)) fail('index.html 没有加载 js/pwa.js');
  if (/<link[^>]+href=["']\//.test(html)) fail('index.html 存在以 / 开头的绝对路径引用');
  if (!/apple-touch-icon/.test(html)) warn('index.html 缺少 apple-touch-icon（iOS 主屏图标会退化）');
} catch (err) {
  fail(`index.html 无法读取：${err.message}`);
}

/* ------------------------------------------------- 8. 角色配置可加载 --- */
try {
  const { listCharacters, loadConfig } = require('./lib/rig');
  const ids = listCharacters();
  if (!ids.length) fail('tools/characters 下没有任何角色配置');
  for (const id of ids) {
    let cfg;
    try {
      cfg = loadConfig(id);
    } catch (err) {
      fail(`角色配置 ${id} 无法加载：${err.message}`);
      continue;
    }
    for (const [name, file] of Object.entries(cfg.parts.files)) {
      const p = path.join(cfg.partsDir, file);
      if (!fs.existsSync(p)) fail(`角色 ${id} 缺少部件 ${name}：${path.relative(ROOT, p)}`);
    }
    const { rows, sheet } = cfg;
    if (rows.length !== sheet.rows) fail(`角色 ${id}：rows 声明 ${rows.length} 行，sheet.rows 是 ${sheet.rows}`);
    for (const row of rows) {
      const flat = JSON.stringify(row.layers);
      for (const need of ['legsonly', 'shoes', 'torso', 'armfar', 'armnear']) {
        if (!flat.includes(`"${need}"`)) fail(`角色 ${id}：行「${row.name}」缺少图层 ${need}`);
      }
    }
  }
} catch (err) {
  fail(`角色配置检查失败：${err.message}`);
}

/* ------------------------------------------- 9. 文档里的脚本引用有效 --- */
// 防止 README 继续指挥用户去跑已经不存在的脚本
for (const doc of ['README.md', path.join('tools', 'README.md')]) {
  let text;
  try {
    text = fs.readFileSync(path.join(ROOT, doc), 'utf8');
  } catch {
    warn(`${doc} 不存在，跳过文档引用检查`);
    continue;
  }
  for (const m of text.matchAll(/tools\/([a-z0-9_]+)\.js(?![\w.])/g)) {
    const rel = path.join('tools', `${m[1]}.js`);
    if (!exists(rel)) fail(`${doc} 引用了不存在的脚本：${rel}`);
  }
}

/* ------------------------------------------------------------- 输出 --- */
for (const w of warnings) console.log('WARN', w);
if (failures.length) {
  for (const f of failures) console.error('FAIL', f);
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('OK: zero-dep JS project, relative paths, 16 walk frames, 5440x920 hero sheet.');
