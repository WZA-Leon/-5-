'use strict';
/* ==========================================================================
   任意 PNG 的“分块像素化”度量 CLI（只读、零依赖）

   用途：
     1) 量根目录 tmp_pix4.png 这类“目标风格参考图”，得到目标块边长 k 与一致率；
     2) 对任意待验收图（例如新生成的 assets/hero.png）复量，人工对比两组 JSON。

   用法：
     node tools/tmp/measure_block_pix.js --path tmp_pix4.png
     node tools/tmp/measure_block_pix.js --path tmp_pix4.png --json
     node tools/tmp/measure_block_pix.js --path assets/hero.png --k 2,3,4 --json
     node tools/tmp/measure_block_pix.js --path x.png --out tools/tmp/xxx.json

   输出字段：
     - width/height/bbox/colors/semi 等基础量
     - perK[]: 每个 k 的“全区域一致率”与“含不透明像素块的一致率”
     - bestK : 含不透明像素块一致率最高的 k（并列时取较小 k）
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const { readImage } = require('../lib');
const { blockStats, colorStats } = require('./pixmetrics');

const ROOT = path.resolve(__dirname, '..', '..');

/* ---------------------------- 参数解析 ---------------------------- */
function parseArgs(argv) {
  const opts = {
    sheet: path.join(ROOT, 'tmp_pix4.png'),
    json: false,
    ks: [1, 2, 3, 4, 5, 6, 8],
    out: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--path' || a === '--sheet') opts.sheet = argv[++i];
    else if (a === '--k') {
      opts.ks = String(argv[++i] || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 64);
    } else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('-')) throw new Error(`未知参数：${a}`);
  }

  if (!opts.ks.length) opts.ks = [1, 2, 3, 4, 5, 6, 8];
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    process.stdout.write(
      [
        '用法: node tools/tmp/measure_block_pix.js [选项]',
        '',
        '  --path <png>   输入图片（默认根目录 tmp_pix4.png；也接受 --sheet）',
        '  --k <列表>     块边长，逗号分隔（默认 1,2,3,4,5,6,8）',
        '  --out <json>   同时写出 JSON 文件',
        '  --json         只输出 JSON',
        '  --help         显示本帮助',
        '',
      ].join('\n')
    );
    return 0;
  }

  const abs = path.resolve(opts.sheet);
  const img = readImage(abs);
  const bbox = img.bbox(0);

  const stats = colorStats(img, bbox);

  const perK = opts.ks.map((k) => {
    const whole = blockStats(img, k, { x0: 0, y0: 0, x1: img.width - 1, y1: img.height - 1 });
    const region = blockStats(img, k, bbox);
    return {
      k,
      wholeConsistentRatio: Number(whole.consistentRatio.toFixed(6)),
      regionOpaqueConsistentRatio: Number(region.opaqueConsistentRatio.toFixed(6)),
      regionOpaqueBlocks: region.opaqueBlocks,
      regionConsistentRatio: Number(region.consistentRatio.toFixed(6)),
    };
  });

  const bestK = perK
    .slice()
    .sort((a, b) => b.regionOpaqueConsistentRatio - a.regionOpaqueConsistentRatio || a.k - b.k)[0];

  const result = {
    tool: 'measure_block_pix',
    version: 1,
    inputPath: path.relative(ROOT, abs).split(path.sep).join('/'),
    width: img.width,
    height: img.height,
    bbox,
    colors: stats.colors,
    visiblePixels: stats.visible,
    semiPixels: stats.semi,
    semiRatioOfVisible: Number(stats.semiRatioOfVisible.toFixed(6)),
    meanAlpha: Number(stats.meanAlpha.toFixed(2)),
    ks: opts.ks,
    perK,
    bestK: bestK ? bestK.k : null,
    bestKOpaqueConsistentRatio: bestK ? bestK.regionOpaqueConsistentRatio : null,
  };

  const text = JSON.stringify(result, null, 2);

  if (opts.out) {
    fs.writeFileSync(path.resolve(opts.out), text + '\n');
  }

  if (opts.json) {
    process.stdout.write(text + '\n');
    return 0;
  }

  const lines = [];
  lines.push(`输入: ${result.inputPath}  ${img.width}x${img.height}  内容 bbox x${bbox.x0}..${bbox.x1} y${bbox.y0}..${bbox.y1}`);
  lines.push(`颜色数=${result.colors}  不透明=${result.visiblePixels}  半透明=${result.semiPixels} (${(result.semiRatioOfVisible * 100).toFixed(3)}% of visible)  meanAlpha=${result.meanAlpha}`);
  lines.push('');
  lines.push('  k   全图一致率   含不透明块一致率   不透明块数');
  for (const r of perK) {
    lines.push(
      `  ${String(r.k).padEnd(2)}  ${(r.wholeConsistentRatio * 100).toFixed(2).padStart(9)}%  ` +
        `${(r.regionOpaqueConsistentRatio * 100).toFixed(2).padStart(16)}%  ${String(r.regionOpaqueBlocks).padStart(10)}`
    );
  }
  lines.push('');
  lines.push(`最可能的像素块边长 k = ${result.bestK}（一致率 ${(result.bestKOpaqueConsistentRatio * 100).toFixed(2)}%）`);
  if (opts.out) lines.push(`JSON 已写入: ${opts.out}`);

  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write(`measure_block_pix 失败: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 2;
  }
}

module.exports = { parseArgs };
