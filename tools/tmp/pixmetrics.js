'use strict';
/* ==========================================================================
   像素化度量小工具（只读、零依赖，供 tools/tmp 下的验收脚本共用）

   提供：
     - blockStats(img, k, bbox)   : k x k 块完全一致（RGBA 全等）的比例统计
     - colorStats(img, bbox)      : 不同 RGB 颜色数 / 半透明像素 / mean alpha
     - dominantColors(img, bbox)  : 按像素数排序的主色列表（近似的“调色板”）

   约定（与 verify_hero_sheet.js 保持一致）：
     - “不透明像素” = alpha > 0
     - 块对齐以传入 bbox 的左上角为 (0,0)，即块网格贴着该区域的起点；
       调用方须自行保证 bbox 起点在整表里是 k 的整数倍，否则会出现“跨格缝块”。
   ========================================================================== */

/**
 * 在 bbox 区域内按 k x k 分块，统计“块内所有像素 RGBA 完全相等”的比例。
 * @param {{width:number,height:number,data:Uint8Array}} img
 * @param {number} k 块边长（>=1）
 * @param {{x0:number,y0:number,x1:number,y1:number}} bbox 含端点的闭区间
 * @returns {{k:number,blocks:number,consistent:number,consistentRatio:number,
 *            opaqueBlocks:number,opaqueConsistent:number,opaqueConsistentRatio:number}}
 */
function blockStats(img, k, bbox) {
  const { width, data } = img;
  const x0 = Math.max(0, bbox.x0);
  const y0 = Math.max(0, bbox.y0);
  const x1 = Math.min(img.width - 1, bbox.x1);
  const y1 = Math.min(img.height - 1, bbox.y1);

  let blocks = 0;
  let consistent = 0;
  let opaqueBlocks = 0;
  let opaqueConsistent = 0;

  for (let by = y0; by + k - 1 <= y1; by += k) {
    for (let bx = x0; bx + k - 1 <= x1; bx += k) {
      const i0 = (by * width + bx) * 4;
      const r0 = data[i0];
      const g0 = data[i0 + 1];
      const b0 = data[i0 + 2];
      const a0 = data[i0 + 3];

      let same = true;
      let hasOpaque = a0 > 0;

      for (let dy = 0; dy < k; dy++) {
        const row = (by + dy) * width;
        for (let dx = 0; dx < k; dx++) {
          const i = (row + bx + dx) * 4;
          const a = data[i + 3];
          if (a > 0) hasOpaque = true;
          if (
            same &&
            (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0 || a !== a0)
          ) {
            same = false;
          }
        }
      }

      blocks++;
      if (same) consistent++;
      if (hasOpaque) {
        opaqueBlocks++;
        if (same) opaqueConsistent++;
      }
    }
  }

  return {
    k,
    blocks,
    consistent,
    consistentRatio: blocks ? consistent / blocks : 0,
    opaqueBlocks,
    opaqueConsistent,
    opaqueConsistentRatio: opaqueBlocks ? opaqueConsistent / opaqueBlocks : 0,
  };
}

/**
 * 颜色/透明度统计（只统计 bbox 内的像素）。
 * @returns {{pixels:number,visible:number,semi:number,colors:number,
 *            semiRatioOfVisible:number,semiRatioOfAll:number,meanAlpha:number,
 *            colorsCapped:boolean}}
 */
function colorStats(img, bbox, colorCap = 1000000) {
  const { width, data } = img;
  const x0 = Math.max(0, bbox.x0);
  const y0 = Math.max(0, bbox.y0);
  const x1 = Math.min(img.width - 1, bbox.x1);
  const y1 = Math.min(img.height - 1, bbox.y1);

  const colors = new Set();
  let pixels = 0;
  let visible = 0;
  let semi = 0;
  let alphaSum = 0;
  let capped = false;

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const i = (row + x) * 4;
      const a = data[i + 3];
      pixels++;
      if (a === 0) continue;
      visible++;
      alphaSum += a;
      if (a < 255) semi++;
      if (!capped) {
        colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        if (colors.size > colorCap) capped = true;
      }
    }
  }

  return {
    pixels,
    visible,
    semi,
    colors: colors.size,
    colorsCapped: capped,
    semiRatioOfVisible: visible ? semi / visible : 0,
    semiRatioOfAll: pixels ? semi / pixels : 0,
    meanAlpha: visible ? alphaSum / visible : 0,
  };
}

/**
 * 主色（按像素数降序）。仅统计 alpha>0 的像素。
 * @returns {Array<{rgb:[number,number,number],hex:string,count:number,ratio:number}>}
 */
function dominantColors(img, bbox, topN = 8) {
  const { width, data } = img;
  const x0 = Math.max(0, bbox.x0);
  const y0 = Math.max(0, bbox.y0);
  const x1 = Math.min(img.width - 1, bbox.x1);
  const y1 = Math.min(img.height - 1, bbox.y1);

  const map = new Map();
  let visible = 0;

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const i = (row + x) * 4;
      if (data[i + 3] === 0) continue;
      visible++;
      const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      map.set(key, (map.get(key) || 0) + 1);
    }
  }

  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([key, count]) => {
      const r = (key >> 16) & 255;
      const g = (key >> 8) & 255;
      const b = key & 255;
      return {
        rgb: [r, g, b],
        hex: `#${((1 << 24) | key).toString(16).slice(1)}`,
        count,
        ratio: visible ? count / visible : 0,
      };
    });
}

/** 取整到整数并夹紧 */
function clampInt(v, lo, hi) {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

module.exports = { blockStats, colorStats, dominantColors, clampInt };
