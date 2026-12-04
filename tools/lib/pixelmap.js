'use strict';
/* ==========================================================================
   像素化：k×k 块平均降采样 → 全局调色板（median-cut + k-means 精修）
            → alpha 覆盖率二值化（硬边） → 最近邻 ×k 放大回原尺寸
   纯 JS，零依赖。

   为什么分两遍：整表要「全局一致」的调色板（否则同一件衣服在不同帧会跳色），
   所以先降采样所有格 → buildPalette → 再逐格 quantize/upscale。

   块网格锚定在调用方给出的格内 (0,0)：320 和 460 都是 4 的整数倍，
   所以 4×4 块在整个 5440×920 精灵表上也是对齐的。
   ========================================================================== */

const { Image } = require('./image');

/**
 * k×k 面积平均降采样（alpha 加权）。
 * 覆盖率 < alphaCut 的块直接透明 —— 这一步就是「硬边像素」的来源：
 * 半透明噪点被整体丢弃，而不是留成 1~254 的脏边。
 */
function downsample(img, k = 4, alphaCut = 0.5) {
  const W = img.width;
  const H = img.height;
  const bw = Math.max(1, Math.floor(W / k));
  const bh = Math.max(1, Math.floor(H / k));
  const out = new Image(bw, bh);
  const src = img.data;
  const dst = out.data;
  const n = k * k;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let y = 0; y < k; y++) {
        const row = (by * k + y) * W;
        for (let x = 0; x < k; x++) {
          const o = (row + bx * k + x) * 4;
          const a = src[o + 3];
          if (a === 0) continue;
          sr += src[o] * a;
          sg += src[o + 1] * a;
          sb += src[o + 2] * a;
          sa += a;
        }
      }
      if (sa <= 0 || sa / (n * 255) < alphaCut) continue;
      const o = (by * bw + bx) * 4;
      dst[o] = Math.round(sr / sa);
      dst[o + 1] = Math.round(sg / sa);
      dst[o + 2] = Math.round(sb / sa);
      dst[o + 3] = 255;
    }
  }
  return out;
}

/** 收集所有不透明采样色（展平成 r,g,b 三元组，便于 median-cut 排序） */
function collectSamples(images) {
  const flat = [];
  for (const im of images) {
    const d = im.data;
    for (let o = 0; o < d.length; o += 4) {
      if (d[o + 3] !== 255) continue;
      flat.push(d[o], d[o + 1], d[o + 2]);
    }
  }
  return flat;
}

/** 最近调色板项（RGB 欧氏距离，平局按索引小者，保证确定性） */
function nearest(palette, r, g, b) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = r - p[0];
    const dg = g - p[1];
    const db = b - p[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = i;
      if (d === 0) break;
    }
  }
  return best;
}

/**
 * median-cut 调色板 + k-means 精修。
 * @param {Image[]} images 已降采样的低分辨率图（硬 alpha）
 * @param {number} maxColors 目标色数
 */
function buildPalette(images, maxColors = 48, kmeansIters = 2) {
  const flat = collectSamples(images);
  const count = flat.length / 3;
  if (!count) return [[0, 0, 0]];

  let idx = new Int32Array(count);
  for (let i = 0; i < count; i++) idx[i] = i;
  let boxes = [idx];
  const target = Math.min(Math.max(1, maxColors), count);

  const rangeOf = (box) => {
    let best = 0;
    let axis = 0;
    for (let c = 0; c < 3; c++) {
      let mn = 255;
      let mx = 0;
      for (let i = 0; i < box.length; i++) {
        const v = flat[box[i] * 3 + c];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (mx - mn > best) {
        best = mx - mn;
        axis = c;
      }
    }
    return { best, axis };
  };

  while (boxes.length < target) {
    let pick = -1;
    let pickRange = 0;
    let pickAxis = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      const { best, axis } = rangeOf(boxes[i]);
      if (best > pickRange) {
        pickRange = best;
        pick = i;
        pickAxis = axis;
      }
    }
    if (pick < 0 || pickRange <= 0) break;
    const box = boxes[pick].sort((a, b) => flat[a * 3 + pickAxis] - flat[b * 3 + pickAxis]);
    const mid = box.length >> 1;
    boxes.splice(pick, 1, box.subarray(0, mid), box.subarray(mid));
  }

  let palette = boxes.map((box) => {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < box.length; i++) {
      const o = box[i] * 3;
      r += flat[o];
      g += flat[o + 1];
      b += flat[o + 2];
    }
    return [Math.round(r / box.length), Math.round(g / box.length), Math.round(b / box.length)];
  });

  // k-means 精修：把中位切割的箱子往真实簇心挪一点（固定 2 轮，确定性）
  for (let it = 0; it < kmeansIters && palette.length > 1; it++) {
    const sum = palette.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const k = nearest(palette, flat[o], flat[o + 1], flat[o + 2]);
      sum[k][0] += flat[o];
      sum[k][1] += flat[o + 1];
      sum[k][2] += flat[o + 2];
      sum[k][3]++;
    }
    const next = palette.map((p, i) =>
      sum[i][3] ? [Math.round(sum[i][0] / sum[i][3]), Math.round(sum[i][1] / sum[i][3]), Math.round(sum[i][2] / sum[i][3])] : p
    );
    let moved = 0;
    for (let i = 0; i < next.length; i++) {
      moved += Math.abs(next[i][0] - palette[i][0]) + Math.abs(next[i][1] - palette[i][1]) + Math.abs(next[i][2] - palette[i][2]);
    }
    palette = next;
    if (!moved) break;
  }

  // 去掉重复色（k-means 可能合并），保持稳定顺序
  const seen = new Set();
  const uniq = [];
  for (const p of palette) {
    const key = (p[0] << 16) | (p[1] << 8) | p[2];
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(p);
  }
  return uniq;
}

/** 把低分辨率图映射到调色板（每格取最近色，alpha 保持硬 0/255） */
function quantize(low, palette) {
  const out = new Image(low.width, low.height);
  const s = low.data;
  const d = out.data;
  const cache = new Map();
  for (let o = 0; o < s.length; o += 4) {
    if (s[o + 3] !== 255) continue;
    const key = (s[o] << 16) | (s[o + 1] << 8) | s[o + 2];
    let p = cache.get(key);
    if (p === undefined) {
      p = palette[nearest(palette, s[o], s[o + 1], s[o + 2])];
      cache.set(key, p);
    }
    d[o] = p[0];
    d[o + 1] = p[1];
    d[o + 2] = p[2];
    d[o + 3] = 255;
  }
  return out;
}

/** 最近邻 ×k 放大（块内 16 个像素完全同色 → k×k 块对齐率 1.0） */
function upscale(low, k, W, H) {
  const out = new Image(W, H);
  const s = low.data;
  const d = out.data;
  const lw = low.width;
  for (let y = 0; y < H; y++) {
    const ly = Math.min(low.height - 1, Math.floor(y / k));
    for (let x = 0; x < W; x++) {
      const lx = Math.min(lw - 1, Math.floor(x / k));
      const so = (ly * lw + lx) * 4;
      if (s[so + 3] === 0) continue;
      const o = (y * W + x) * 4;
      d[o] = s[so];
      d[o + 1] = s[so + 1];
      d[o + 2] = s[so + 2];
      d[o + 3] = 255;
    }
  }
  return out;
}

/** 一步到位：降采样 → 调色板量化 → 最近邻放大（输出尺寸 = 输入尺寸） */
function pixelize(img, palette, k = 4, alphaCut = 0.5) {
  const low = downsample(img, k, alphaCut);
  return upscale(quantize(low, palette), k, img.width, img.height);
}

/* --------------------------------------------------------- 层感知块合并 --- */
/**
 * 层感知块合并（缺陷 G 的修法）。
 *
 * 普通「先合成再块平均」会把**细的顶层特征**（鞋舌/鞋口、描边、发丝）和它身后
 * 的大块深色（裤脚）混成一色 → 观感像「裤脚盖住鞋、鞋顶被削平」。
 * 这里改成：块内从最顶层往下找第一个覆盖 ≥ topCut 的图层，直接用它在该块内的
 * alpha 加权色（硬 alpha 255）；都不够就退回普通块平均（=原口径，保证整体风格不变）。
 *
 * @param {Image[]} layers 自底向上的图层（已按合成顺序排好，含 flip 已应用）
 * @param {Image} flat     同格「普通合成」后的整图，用于兜底块
 * @param {number} k       块大小
 * @param {object} options {alphaCut, topCut}
 */
function downsampleLayered(layers, flat, k = 4, options = {}) {
  const alphaCut = options.alphaCut === undefined ? 0.5 : options.alphaCut;
  const topCut = options.topCut === undefined ? 0.25 : options.topCut;
  const W = layers[0].width;
  const H = layers[0].height;
  const bw = Math.max(1, Math.floor(W / k));
  const bh = Math.max(1, Math.floor(H / k));
  const n = k * k;
  const out = new Image(bw, bh);
  const dst = out.data;
  const flatLow = downsample(flat, k, alphaCut);
  const fd = flatLow.data;
  const L = layers.length;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let r = -1;
      let g = -1;
      let b = -1;
      // 顶层优先
      for (let li = L - 1; li >= 0; li--) {
        const d = layers[li].data;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let sa = 0;
        for (let y = 0; y < k; y++) {
          const row = (by * k + y) * W;
          for (let x = 0; x < k; x++) {
            const o = (row + bx * k + x) * 4;
            const a = d[o + 3];
            if (a === 0) continue;
            sr += d[o] * a;
            sg += d[o + 1] * a;
            sb += d[o + 2] * a;
            sa += a;
          }
        }
        if (sa > 0 && sa / (n * 255) >= topCut) {
          r = sr / sa;
          g = sg / sa;
          b = sb / sa;
          break;
        }
      }
      const o = (by * bw + bx) * 4;
      if (r >= 0) {
        dst[o] = Math.round(r);
        dst[o + 1] = Math.round(g);
        dst[o + 2] = Math.round(b);
        dst[o + 3] = 255;
      } else {
        // 兜底：普通块平均（含 alphaCut 二值化）
        dst[o] = fd[o];
        dst[o + 1] = fd[o + 1];
        dst[o + 2] = fd[o + 2];
        dst[o + 3] = fd[o + 3];
      }
    }
  }
  return out;
}

module.exports = { downsample, downsampleLayered, quantize, upscale, buildPalette, nearest, pixelize };
