'use strict';
/* ==========================================================================
   通用角色流水线 CLI

   node tools/rig_pipeline.js <角色id>            生成分层帧 + 精灵表（默认）
   node tools/rig_pipeline.js <角色id> --frames   只生成分层帧
   node tools/rig_pipeline.js <角色id> --sheet    只打包精灵表
   node tools/rig_pipeline.js <角色id> --report   打印锚点/尺寸自检
   node tools/rig_pipeline.js <角色id> --measure  量鞋口与裤脚，给出对齐建议
   node tools/rig_pipeline.js --list              列出所有角色配置
   node tools/rig_pipeline.js --init <新id>       从模板新建一份角色配置

   角色配置：tools/characters/<id>.json（详见 tools/CHARACTERS.md）

   腿部（本文件新增的构建路径）：2 骨 IK + 贴图蒙皮变形 → 像素化 → 拼表
     · tools/lib/legdeform.js  两段刚性仿射 + 膝部羽化（贴图是真的被掰弯）
     · tools/lib/pixelmap.js   k×k 块平均 + 全局调色板 + 硬 alpha + 最近邻放大
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const {
  listCharacters,
  loadConfig,
  createRig,
  composeCell,
  writeFrames,
  writeSheet,
  measureAlignment,
  CHARACTERS_DIR,
} = require('./lib/rig');
const { Image, readImage, writeImage } = require('./lib');
const { createLegDeform } = require('./lib/legdeform');
const { downsample, downsampleLayered, quantize, upscale, buildPalette } = require('./lib/pixelmap');
const { ROOT, toUrlPath } = require('./lib/paths');

const TEMPLATE = '_template.json';

function parseArgs(argv) {
  const opts = { id: null, frames: false, sheet: false, list: false, report: false, measure: false, init: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') opts.list = true;
    else if (arg === '--frames') opts.frames = true;
    else if (arg === '--sheet') opts.sheet = true;
    else if (arg === '--report') opts.report = true;
    else if (arg === '--measure') opts.measure = true;
    else if (arg === '--init') opts.init = argv[++i];
    else if (arg.startsWith('--')) throw new Error(`未知参数 ${arg}`);
    else opts.id = arg;
  }
  if (!opts.frames && !opts.sheet) {
    opts.frames = true;
    opts.sheet = true;
  }
  return opts;
}

function initCharacter(id) {
  if (!id) throw new Error('--init 需要角色 id，例如 --init teacher');
  const file = path.join(CHARACTERS_DIR, `${id}.json`);
  if (fs.existsSync(file)) throw new Error(`已存在 ${toUrlPath(file)}`);
  const tpl = path.join(CHARACTERS_DIR, TEMPLATE);
  if (!fs.existsSync(tpl)) throw new Error(`缺少模板 ${toUrlPath(tpl)}`);
  const cfg = JSON.parse(fs.readFileSync(tpl, 'utf8'));
  cfg.id = id;
  cfg.name = id;
  cfg.parts.dir = `tools/ref/rig/${id}_parts`;
  cfg.sheet.png = `assets/${id}.png`;
  cfg.sheet.webp = `assets/${id}.webp`;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`已创建 ${toUrlPath(file)}`);
  console.log('接下来：');
  console.log(`  1. 把 8 个部件图放进 ${cfg.parts.dir}/（文件名见配置 parts.files）`);
  console.log('  2. 按实际尺寸调 parts.files / anchors / scale');
  console.log(`  3. node tools/rig_pipeline.js ${id} --measure   看鞋口与裤脚差多少`);
  console.log(`  4. node tools/rig_pipeline.js ${id} --report    看整体比例`);
  console.log(`  5. node tools/rig_pipeline.js ${id}             出帧 + 出表`);
}

function report(cfg) {
  const rig = createRig(cfg);
  const idle = rig.idleMetrics();
  const A = rig.anchors;
  const h = idle.metrics.y1 - idle.metrics.y0 + 1;
  const s = cfg.cell.body_h / h;
  const line = (k, v) => console.log(`  ${k.padEnd(14)} ${v}`);
  console.log(`\n[${cfg.id}] ${cfg.name || ''}`);
  line('部件目录', toUrlPath(cfg.partsDir));
  line('输出帧', toUrlPath(cfg.outDir));
  line('精灵表', `${toUrlPath(cfg.outPng)}  ${cfg.sheet.cols} 列 × ${cfg.sheet.rows} 行`);
  line('局部画布', `${cfg.stage.w}×${cfg.stage.h}`);
  line('站立高度', `${h}px（缩放 ${s.toFixed(4)} → ${cfg.cell.body_h}px）`);
  line('髋轴 左', `(${A.hip_l.map((v) => v.toFixed(1)).join(', ')})`);
  line('髋轴 右', `(${A.hip_r.map((v) => v.toFixed(1)).join(', ')})`);
  line('髋轴间距', `${(A.hip_r[0] - A.hip_l[0]).toFixed(1)} 局部 / ${((A.hip_r[0] - A.hip_l[0]) * s).toFixed(1)} 像素`);
  line('脚踝偏移', `${A.ankle_dy.toFixed(1)}（腿和鞋共用）`);
  line('颠簸', `${cfg.bob}px`);
  line('手臂上移', `${cfg.arm.up}px，摆平 ${cfg.arm.amp}°`);
  line('鞋前后偏移', `左 ${cfg.shoe.align_dx.l + cfg.shoe.forward_dx}，右 ${cfg.shoe.align_dx.r + cfg.shoe.forward_dx}`);
  console.log('');
}

function measure(cfg) {
  const m = measureAlignment(cfg);
  const line = (k, v) => console.log(`  ${k.padEnd(16)} ${v}`);
  console.log(`\n[${cfg.id}] 鞋口 / 裤脚对齐测量`);
  for (const side of ['l', 'r']) {
    const d = m[side];
    console.log(`  ${side === 'l' ? '左（里侧）' : '右（外侧）'}`);
    line('裤脚中心(原始)', d.cuffRaw.toFixed(2));
    line('鞋口中心(原始)', d.openRaw.toFixed(2));
    line('裤脚相对髋轴', d.cuffLocal.toFixed(2));
    line('鞋口相对鞋轴', d.openLocal.toFixed(2));
    line('建议 align_dx', `${d.alignDx.toFixed(2)}（当前 ${d.current}）`);
  }
  console.log('\n  把上面的建议值四舍五入写进配置 shoe.align_dx 即可对齐；');
  console.log('  想整体往朝向方向挪，用 shoe.forward_dx。\n');
}

function verify(cfg) {
  const sheetPath = cfg.outPng;
  if (!fs.existsSync(sheetPath)) return;
  const img = readImage(sheetPath);
  const { w: CW, h: CH } = cfg.cell;
  const expectW = CW * cfg.sheet.cols;
  const expectH = CH * cfg.sheet.rows;
  const ok = img.width === expectW && img.height === expectH;
  console.log(`${ok ? 'OK' : 'FAIL'} ${toUrlPath(sheetPath)} ${img.width}×${img.height}（期望 ${expectW}×${expectH}）`);
}

/* ==========================================================================
   腿部 IK + 蒙皮 + 像素化 的整条构建路径
   ========================================================================== */

/** 把一行的图层树按「绘制顺序（自底向上）」摊平成 [{src,flip}] */
function flattenRow(rowSpec) {
  const out = [];
  const walk = (items) => {
    for (const it of items) {
      if (it.group) walk(it.group);
      else out.push({ src: it.src, flip: !!it.flip });
    }
  };
  walk(rowSpec.layers);
  return out;
}

/** 把一行的图层树摊平成签名（组用 'group' 占位），用于断言两行结构同构 */
function rowSignature(items, depth = 0, out = []) {
  for (const it of items) {
    if (it.group) {
      out.push(`${'.'.repeat(depth)}group`);
      rowSignature(it.group, depth + 1, out);
    } else {
      out.push(`${'.'.repeat(depth)}${it.src}`);
    }
  }
  return out;
}

/**
 * row1 不参与渲染：它是 row0 逐格水平翻转的产物（镜像由构造保证，不需要第二份配置）。
 * 这里只断言「rows 恰好 2 行，且 rows[1] 与 rows[0] 的图层树同构（只允许 flip 不同）」，
 * 防止以后有人在 rows[1] 里加/删图层，误以为它会生效。
 */
function assertMirrorRows(cfg) {
  if (!Array.isArray(cfg.rows) || cfg.rows.length !== 2) {
    throw new Error(`rows 必须恰好 2 行（朝左/朝右），当前 ${cfg.rows ? cfg.rows.length : 0} 行`);
  }
  const sig0 = rowSignature(cfg.rows[0].layers).join('|');
  const sig1 = rowSignature(cfg.rows[1].layers).join('|');
  if (sig0 !== sig1) {
    throw new Error(
      `rows[1] 图层结构与 rows[0] 不同构（rows[1] 由 flip 派生，结构必须一致）：\n` +
        `  row0 = ${rowSignature(cfg.rows[0].layers).join(',')}\n` +
        `  row1 = ${rowSignature(cfg.rows[1].layers).join(',')}`
    );
  }
}

/**
 * 生成 17 格（col0 静止 + 16 走路）：
 *   1) 每格：legdeform 用 2 骨 IK 画腿与鞋（贴图蒙皮），其余部件沿用 rig.js 的合成逻辑；
 *   2) 全表统一调色板（median-cut）→ 逐格像素化（k×k 块 + 硬 alpha）；
 *   3) row1 由 row0 逐格水平翻转复制，保证严格镜像。
 */
function buildIkFrames(cfg) {
  const rig = createRig(cfg);
  const deform = createLegDeform({ layers: rig.layers, anchors: rig.anchors, cfg });
  const metrics = rig.idleMetrics().metrics;

  const N = cfg.sheet.frames;
  const amp = cfg.leg.amp;
  const pixelCfg = Object.assign({ k: 4, colors: 48, alphaCut: 0.5 }, cfg.pixel || {});
  const k = Math.max(1, Math.round(pixelCfg.k));

  /** 一帧的全部分层（已 toFinal + 贴地） */
  const layerSet = (phase, ampPx = amp, opts3 = {}) => {
    const legs = deform.renderLegs(phase, ampPx);
    const shoes = deform.renderShoes(phase, ampPx, { order: opts3.order });
    const torso = rig.renderTorso();
    const armfar = rig.renderArms(phase, 'far');
    const armnear = rig.renderArms(phase, 'near');

    const legsCell = rig.toFinal(legs.img, metrics);
    const shoesCell = rig.toFinal(shoes.img, metrics);
    const torsoCell = rig.toFinal(torso, metrics);
    const bodyCell = rig.toFinal(legs.img.over(shoes.img).over(torso), metrics);

    // 脚底贴地：直接对到「脚底下沿」= ground_y - 1（像素块最后一行所在行）
    const bottom = bodyCell.bbox(0).y1;
    const dy = cfg.cell.ground_y - 1 - bottom;
    const mv = (img) => (dy ? rig.translate(img, dy) : img);

    // 颠簸：只抬上半身（腿和脚保持贴地）。bob 默认 0，非 0 时会被垂直块锁定兜住。
    const bob = Math.round(cfg.bob * Math.abs(Math.sin(phase)));
    const mvUp = (img) => {
      const base = mv(img);
      return bob ? rig.translate(base, bob) : base;
    };

    const layers = {
      body: mv(bodyCell),
      legs: mv(rig.toFinal(legs.img.over(shoes.img), metrics)),
      legsonly: mv(legsCell),
      shoes: mv(shoesCell),
      torso: mvUp(torsoCell),
      armfar: mvUp(rig.toFinal(armfar, metrics)),
      armnear: mvUp(rig.toFinal(armnear, metrics)),
    };

    // layerVariants（例如静止帧的 shoesidle）
    for (const [name, spec] of Object.entries(cfg.layerVariants || {})) {
      const kind = spec.kind || name;
      if (kind === 'shoes') {
        const v = deform.renderShoes(phase, ampPx, {
          swapOrder: !!spec.swapOrder,
          mirrorFront: !!spec.mirrorFront,
          order: opts3.order,
        });
        layers[name] = mv(rig.toFinal(v.img, metrics));
      }
    }

    return { layers, poses: legs.poses };
  };

  // 16 个走路帧
  const walk = [];
  for (let i = 0; i < N; i++) {
    walk.push(layerSet((2 * Math.PI * i) / N).layers);
  }

  // 静止帧：必须用 amp=0 的独立渲染（直腿、抬脚 0），不能用 walk 帧的图层
  // （walk[0] 的 amp 会让一条腿抬起，静止帧就会弯 —— 缺陷 D）
  // 缺陷 M：静止帧的两鞋前后关系必须与走路第 1 帧一致 → 强制复用 c1(phase 0, amp) 的绘制顺序
  const canonicalOrder = deform.shoeOrder(0, amp);
  const idle = layerSet(0, 0, { order: canonicalOrder });
  const idleFrame = { ...idle.layers };
  for (const [key, variant] of Object.entries(cfg.idle.override || {})) {
    if (!idle.layers[variant]) throw new Error(`idle.override 引用了不存在的图层 ${variant}`);
    idleFrame[key] = idle.layers[variant];
  }

  const frames = [idleFrame, ...walk];

  // ---- 两遍式像素化：先全部 AA 合成 320×460 格，再统一调色板量化 ----
  const cellsAA = frames.map((layers) => composeCell(cfg.rows[0], layers));

  // 行层序摊平（自底向上），用于「层感知块合并」：
  // 普通「先合成再块平均」会把鞋舌/描边这类 1~2 块厚的顶层细特征和身后深色裤脚混成一色，
  // 观感像「裤脚盖住鞋、鞋顶被削平」。层感知合并让顶层（鞋）在其覆盖 ≥layerCut 的块里
  // 直接取自己的颜色，保住鞋口/描边；其余块仍走原口径，整体风格不变。
  const rowStack = flattenRow(cfg.rows[0]);
  const cellLayerStacks = frames.map((layers) =>
    rowStack.map(({ src, flip }) => {
      const im = layers[src];
      if (!im) throw new Error(`rows[0] 引用了不存在的图层 ${src}`);
      return flip ? im.flipH() : im;
    })
  );

  /**
   * 垂直块锁定（硬断言，不再静默通过）。
   *
   * 像素化后 bbox 的上下沿只能落在块边界上（k=4 → 每次跳动 4px），而闸门要求
   * 相邻帧 bbox 纵向抖动 <= 3px，即整表顶边/底边必须在同一块行。
   * 目标行由 cfg 推导：wantFoot 必须 ≡ k-1 (mod k)，否则 k 与该 ground_y 不兼容。
   * 搜索半径也由 k 推导；搜不到就 throw 并打印每格 top/bottom 诊断。
   */
  const wantFoot = cfg.cell.ground_y - 1;
  if ((wantFoot - (k - 1)) % k !== 0) {
    throw new Error(
      `垂直块锁定不可能：ground_y-1=${wantFoot} 与块 k=${k} 不兼容（需 ≡ ${k - 1} mod ${k}）`
    );
  }
  const radius = 2 * k;
  let shift = null;
  const diag = [];
  for (let s = -radius; s <= radius && shift === null; s++) {
    const bbs = cellsAA.map((aa) => {
      const low = downsample(s ? rig.translate(aa, s) : aa, k, pixelCfg.alphaCut);
      return low.bbox(0);
    });
    if (bbs.some((bb) => !bb)) continue;
    const tops = bbs.map((bb) => bb.y0 * k);
    const feet = bbs.map((bb) => bb.y1 * k + (k - 1));
    diag.push({ s, tops: [...new Set(tops)], feet: [...new Set(feet)] });
    const topSet = new Set(tops);
    const footSet = new Set(feet);
    if (topSet.size === 1 && footSet.size === 1 && feet[0] === wantFoot) shift = s;
  }
  if (shift === null) {
    throw new Error(
      `垂直块锁定失败：在 ±${radius}px 内找不到使 ${cellsAA.length} 格顶边同块行、` +
        `底边=${wantFoot} 的偏移。诊断=${JSON.stringify(diag.slice(0, 6))}`
    );
  }

  // 层感知块合并 → 统一调色板 → 量化放大
  const lows = cellLayerStacks.map((stack, i) => {
    const flat = shift ? rig.translate(cellsAA[i], shift) : cellsAA[i];
    const stackShifted = shift ? stack.map((im) => rig.translate(im, shift)) : stack;
    return downsampleLayered(stackShifted, flat, k, {
      alphaCut: pixelCfg.alphaCut,
      topCut: pixelCfg.layerCut,
    });
  });
  const palette = buildPalette(lows, Math.max(2, pixelCfg.colors | 0));
  const cells = lows.map((low) => upscale(quantize(low, palette), k, cfg.cell.w, cfg.cell.h));

  // 断言：17 格顶边/底边确实落在同一块行（像素化后逐格复核）
  const finalBbs = cells.map((c) => c.bbox(0));
  const topRows = new Set(finalBbs.map((bb) => bb.y0));
  const footRows = new Set(finalBbs.map((bb) => bb.y1));
  if (topRows.size !== 1 || footRows.size !== 1 || [...footRows][0] !== wantFoot) {
    throw new Error(
      `像素化后块行不一致：top=${[...topRows]} foot=${[...footRows]}（期望唯一且 foot=${wantFoot}）`
    );
  }

  // ---- 拼表：row0 = 朝左（像素化格），row1 = row0 逐格水平翻转（构造即镜像） ----
  const { cols, rows } = cfg.sheet;
  const { w: CW, h: CH } = cfg.cell;
  if (frames.length !== cols) throw new Error(`帧数 ${frames.length} 与 sheet.cols ${cols} 不一致`);
  if (cfg.rows.length !== rows) throw new Error(`rows 声明 ${cfg.rows.length} 行，与 sheet.rows ${rows} 不一致`);
  assertMirrorRows(cfg);
  const sheet = new Image(CW * cols, CH * rows);
  cells.forEach((cell, i) => {
    sheet.copyInto(cell, i * CW, 0);
    sheet.copyInto(cell.flipH(), i * CW, CH);
  });

  return { rig, deform, walk, frames, cells, sheet, palette, k };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.list) {
    const ids = listCharacters();
    if (!ids.length) console.log('（tools/characters 下还没有角色配置）');
    else ids.forEach((id) => console.log(id));
    return;
  }

  if (opts.init) {
    initCharacter(opts.init);
    return;
  }

  const cfg = loadConfig(opts.id);

  if (opts.measure) {
    measure(cfg);
    return;
  }

  if (opts.report) {
    report(cfg);
    return;
  }

  const built = buildIkFrames(cfg);

  if (opts.frames) {
    writeFrames(cfg, built.walk);
    // 静止帧单独存一份，方便检查
    for (const [name, img] of Object.entries(built.frames[0])) {
      writeImage(path.join(cfg.outDir, `idle_${name}.png`), img);
    }
    console.log(
      `[帧] ${toUrlPath(cfg.outDir)}  1 静止 + ${cfg.sheet.frames} 走路` +
        '（分层中间产物，未像素化；与 assets/hero.png 不同源，勿直接当美术源）'
    );
  }

  if (opts.sheet) {
    writeSheet(cfg, built.sheet);
    console.log(`[表] ${toUrlPath(cfg.outPng)}  ${built.sheet.width}×${built.sheet.height}`);
    console.log(`[调色板] ${built.palette.length} 色，块 ${built.k}×${built.k}`);
    verify(cfg);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('失败：' + err.message);
    process.exit(1);
  }
}

module.exports = { parseArgs, report, verify, measure, initCharacter, buildIkFrames };
