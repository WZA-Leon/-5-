'use strict';
/**
 * tools/lib/skin.js
 * 腿部 2 骨 IK + 贴图蒙皮变形 + 像素化（纯 JS，无依赖）
 *
 * 坐标约定：画布 y 向下；腿的静止方向 = 由髋指向脚踝（u0）。
 * 旋转：rot(v,θ) = (x cosθ - y sinθ,  x sinθ + y cosθ)
 *       带符号夹角 signedAngle(a,b) = atan2(cross(a,b), dot(a,b))
 *       且 rot(a, signedAngle(a,b)) 与 b 同向（可验证）。
 */

const { Image } = require('./image');

const EPS = 1e-6;
const rot = (v, t) => {
  const c = Math.cos(t), s = Math.sin(t);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
};
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = (v) => Math.hypot(v[0], v[1]);
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/* ------------------------------------------------------------- 2 骨 IK --- */
/**
 * 解析解。返回 {thigh, shin, knee, ankle}
 * thigh/shin 为相对「静止方向 u0」的绝对角 / 相对角（shin 为相对大腿）。
 */
function solveTwoBone(hip, target, L1, L2, options = {}) {
  const u0 = options.u0 || [0, 1];
  const kneeForward = options.kneeForward === undefined ? 1 : options.kneeForward;

  // 骨长为 0 / NaN 会让余弦定理除零 → acos(NaN) → 整帧透明且不报错，必须早失败
  for (const [name, val] of [['L1', L1], ['L2', L2]]) {
    if (!Number.isFinite(val) || val <= 0) {
      throw new Error(`solveTwoBone: ${name} 非法（${val}），需要 >0 的有限值`);
    }
  }
  if (!Array.isArray(hip) || !Array.isArray(target)) throw new Error('solveTwoBone: hip/target 必须是 [x,y]');

  let v = sub(target, hip);
  let d = len(v);
  if (!Number.isFinite(d)) throw new Error(`solveTwoBone: 髋→靶距离非有限值（${d}）`);
  if (d < EPS) { v = mul(u0, EPS); d = EPS; }

  const Lmax = L1 + L2;
  // 完全伸直（含不可达）：两骨共线，膝弯严格为 0。静止帧 amp=0 时 d 恰好等于 Lmax，
  // 走这条分支才能得到恒等变换（否则 clamp 的 1e-3 会带来 0.4° 级假膝弯）。
  if (d >= Lmax - 1e-6) {
    const phiStraight = Math.atan2(cross(u0, v), dot(u0, v));
    const u1s = rot(u0, phiStraight);
    return {
      thigh: phiStraight,
      shin: 0,
      knee: add(hip, mul(u1s, L1)),
      ankle: add(hip, mul(u1s, Lmax)),
      reach: d / Lmax,
    };
  }

  const dMin = Math.abs(L1 - L2) + 1e-3;
  const dMax = Lmax - 1e-3;
  if (!(dMin < dMax)) throw new Error(`solveTwoBone: 骨长组合退化（dMin=${dMin} >= dMax=${dMax}）`);
  const dc = clamp(d, dMin, dMax);
  if (dc !== d) { v = mul(mul(v, 1 / d), dc); d = dc; }

  const phi = Math.atan2(cross(u0, v), dot(u0, v));
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  if (!Number.isFinite(cosA)) throw new Error(`solveTwoBone: 余弦非法（${cosA}）`);
  const A = Math.acos(cosA);

  // 两个解里选膝盖朝向前方(normal 侧)的那个
  const pick = (sign) => {
    const th = phi + sign * A;
    const knee = add(hip, mul(rot(u0, th), L1));
    return { th, knee };
  };
  const c1 = pick(+1);
  const c2 = pick(-1);
  const nrm = [-u0[1], u0[0]]; // u0 的左手法线
  const s1 = dot(sub(c1.knee, hip), nrm);
  const s2 = dot(sub(c2.knee, hip), nrm);
  const useSign = kneeForward >= 0 ? (s1 >= s2 ? +1 : -1) : (s1 <= s2 ? +1 : -1);

  const { th: thigh, knee } = useSign > 0 ? c1 : c2;
  const u1 = rot(u0, thigh);
  const u2dir = sub(add(hip, v), knee);
  const shin = Math.atan2(cross(u1, u2dir), dot(u1, u2dir));

  return { thigh, shin, knee, ankle: add(hip, v), reach: d / (L1 + L2) };
}

/* ------------------------------------------------------- 双线性采样 --- */
/** @deprecated 未使用（新实现在 legdeform.js）。直通道 alpha 的预乘加权双线性采样；返回 [r,g,b,a] */
function sampleBilinear(src, x, y) {
  const { width: w, height: h, data: d } = src;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  let sr = 0, sg = 0, sb = 0, sa = 0, sw = 0;
  for (let j = 0; j < 2; j++) {
    const yy = y0 + j;
    if (yy < 0 || yy >= h) continue;
    const wy = j ? fy : 1 - fy;
    if (wy === 0) continue;
    for (let i = 0; i < 2; i++) {
      const xx = x0 + i;
      if (xx < 0 || xx >= w) continue;
      const wx = i ? fx : 1 - fx;
      const wgt = wx * wy;
      if (wgt === 0) continue;
      const o = (yy * w + xx) * 4;
      const a = d[o + 3] / 255;
      sr += d[o] * a * wgt;
      sg += d[o + 1] * a * wgt;
      sb += d[o + 2] * a * wgt;
      sa += a * wgt;
      sw += wgt;
    }
  }
  if (sw <= 0 || sa <= 1e-9) return [0, 0, 0, 0];
  return [sr / sa, sg / sa, sb / sa, (sa / sw) * 255];
}

/* --------------------------------------------------- 三角形栅格化贴图 --- */
function rasterTriangle(dst, uv, source, p0, p1, p2, q0, q1, q2) {
  const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
  const maxX = Math.min(dst.width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
  const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
  const maxY = Math.min(dst.height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
  if (maxX < minX || maxY < minY) return;

  const area = cross(sub(p1, p0), sub(p2, p0));
  if (Math.abs(area) < 1e-9) return;
  const inv = 1 / area;
  const D = dst.data;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = [x + 0.5, y + 0.5];
      const w0 = cross(sub(p1, p), sub(p2, p)) * inv;
      const w1 = cross(sub(p2, p), sub(p0, p)) * inv;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.002 || w1 < -0.002 || w2 < -0.002) continue;

      const u = q0[0] * w0 + q1[0] * w1 + q2[0] * w2;
      const v = q0[1] * w0 + q1[1] * w1 + q2[1] * w2;
      const s = sampleBilinear(source, u, v);
      if (s[3] <= 0.5) continue;

      const o = (y * dst.width + x) * 4;
      const a = s[3] / 255;
      const da = D[o + 3] / 255;
      const oa = a + da * (1 - a);
      if (oa <= 1e-6) continue;
      D[o] = (s[0] * a + D[o] * da * (1 - a)) / oa;
      D[o + 1] = (s[1] * a + D[o + 1] * da * (1 - a)) / oa;
      D[o + 2] = (s[2] * a + D[o + 2] * da * (1 - a)) / oa;
      D[o + 3] = oa * 255;
    }
  }
}

/* ------------------------------------------------------------- 腿部蒙皮 --- */
/**
 * createLegSkin({ W,H, layers:{l,r}, hips:{l,r}, ankleDy, cfg, legAmp })
 *  - layers[side].img   : 已缩放的整条腿位图（裤腿）
 *  - layers[side].pivot : 该位图内「髋」的像素坐标
 *  - hips[side]         : 画布坐标髋点
 *  - ankleDy            : 静止时髋→踝的纵向偏移（画布像素）
 */
function createLegSkin(opts) {
  const { W, H, layers, hips, ankleDy } = opts;
  const cfg = opts.cfg || {};
  const ik = Object.assign(
    {
      thighRatio: 0.5,     // 大腿占总骨长比例
      stride: 26,          // 脚水平行程(px，单侧振幅)
      lift: 12,            // 抬脚高度(px)
      kneeBand: 0.16,      // 膝盖混合带（占总骨长）
      kneeForward: -1,     // 膝盖朝向：-1 = 朝 -x
      rows: 20,            // 网格纵向段数
      cols: 8,             // 网格横向段数
      footAngle: 0.5,      // 鞋跟随小腿角度的比例
      liftSkew: 0,         // 抬脚相位偏移
    },
    cfg.ik || {}
  );

  const D = ankleDy;
  const sgn = D >= 0 ? 1 : -1;
  const Ltotal = Math.abs(D);
  const L1 = Ltotal * ik.thighRatio;
  const L2 = Ltotal - L1;
  const band = Math.max(1, Ltotal * ik.kneeBand);

  // 每条腿预计算：位图包围盒、网格 UV、静止网格点
  const sides = {};
  for (const side of ['l', 'r']) {
    const layer = layers[side];
    const img = layer.img;
    const pivot = layer.pivot;
    const bb = img.bbox(0) || { x0: 0, y0: 0, x1: img.width - 1, y1: img.height - 1 };
    sides[side] = {
      img, pivot, bb,
      hip: hips[side],
      u0: [0, sgn],
    };
  }

  /** 骨骼姿态（含 LBS 网格顶点） */
  function poseSide(side, phase) {
    const s = sides[side];
    const hip = s.hip;
    const restAnkle = [hip[0], hip[1] + D];

    // 足端轨迹：水平正弦摆动 + 摆动相中段抬起
    const sp = Math.sin(phase);
    const cp = Math.cos(phase);
    const fx = hip[0] + ik.stride * sp;
    const liftAmt = Math.max(0, Math.cos(phase + ik.liftSkew));
    const fy = restAnkle[1] - ik.lift * liftAmt;

    const sol = solveTwoBone(hip, [fx, fy], L1, L2, {
      u0: s.u0,
      kneeForward: ik.kneeForward,
    });

    const thigh = sol.thigh;
    const shin = sol.shin;
    const kneeRest = add(hip, mul(s.u0, L1));
    const knee = sol.knee;

    // 网格顶点：静止 (bx,by) → 蒙皮后画布坐标
    const { bb, pivot } = s;
    const grid = [];
    for (let i = 0; i <= ik.rows; i++) {
      const row = [];
      const by = bb.y0 + ((bb.y1 - bb.y0) * i) / ik.rows;
      const d = (by - pivot[1]) * 1; // 静止时该像素相对髋的纵向距离
      for (let j = 0; j <= ik.cols; j++) {
        const bx = bb.x0 + ((bb.x1 - bb.x0) * j) / ik.cols;
        const q = [hip[0] + (bx - pivot[0]), hip[1] + (by - pivot[1])];

        // T1：绕髋整体旋转（大腿）
        const t1 = add(hip, rot(sub(q, hip), thigh));
        // T2：绕膝旋转（小腿，累计角 thigh+shin）
        const t2 = add(knee, rot(sub(q, kneeRest), thigh + shin));

        const w2 = smoothstep((d - (L1 - band)) / (2 * band));
        row.push({ uv: [bx, by], pos: lerp2(t1, t2, w2), d, w2 });
      }
      grid.push(row);
    }
    return {
      grid,
      ankle: sol.ankle,
      footAngle: (thigh + shin) * ik.footAngle,
      thigh,
      shin,
      reach: sol.reach,
    };
  }

  /** 渲染双腿（返回 {img, ankles, poses}） */
  function render(phase, ampPx) {
    const prevStride = ik.stride;
    if (typeof ampPx === 'number' && isFinite(ampPx) && ampPx > 0) ik.stride = ampPx;
    const out = new Image(W, H);
    const poses = {};
    const ankles = {};
    // 远腿先画（l 在里侧）
    for (const side of ['l', 'r']) {
      const p = poseSide(side, phase + (side === 'r' ? Math.PI : 0));
      poses[side] = p;
      ankles[side] = p.ankle;
      const g = p.grid;
      for (let i = 0; i < ik.rows; i++) {
        for (let j = 0; j < ik.cols; j++) {
          const a = g[i][j], b = g[i][j + 1], c = g[i + 1][j + 1], e = g[i + 1][j];
          rasterTriangle(out, null, sides[side].img, a.pos, b.pos, c.pos, a.uv, b.uv, c.uv);
          rasterTriangle(out, null, sides[side].img, a.pos, c.pos, e.pos, a.uv, c.uv, e.uv);
        }
      }
    }
    ik.stride = prevStride;
    return { img: out, ankles, poses };
  }

  /** 只求姿态（不栅格化），鞋子定位用 */
  function pose(phase, ampPx) {
    const prevStride = ik.stride;
    if (typeof ampPx === 'number' && isFinite(ampPx) && ampPx > 0) ik.stride = ampPx;
    const poses = {};
    const ankles = {};
    for (const side of ['l', 'r']) {
      const p = poseSide(side, phase + (side === 'r' ? Math.PI : 0));
      poses[side] = p;
      ankles[side] = p.ankle;
    }
    ik.stride = prevStride;
    return { ankles, poses };
  }

  return { render, pose, ik, Ltotal, L1, L2 };
}

/* ------------------------------------------------------------- 像素化 --- */
/**
 * 像素化：k×k 面积平均 → alpha 覆盖率阈值二值化 → 最近邻 ×k 还原。
 * 块网格锚定到 (0,0)，调用方保证 W/H 能被 k 整除或接受边缘裁剪。
 */
function pixelize(img, options = {}) {
  const k = Math.max(1, Math.round(options.k || 4));
  if (k <= 1) return img.clone();
  const W = img.width, H = img.height;
  const bw = Math.floor(W / k), bh = Math.floor(H / k);
  const cut = options.alphaCut === undefined ? 0.5 : options.alphaCut;
  const src = img.data;
  const out = new Image(W, H);
  const D = out.data;
  const n = k * k;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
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
      const cov = sa / (n * 255);
      if (cov < cut || sa <= 0) continue;
      const r = Math.round(sr / sa);
      const g = Math.round(sg / sa);
      const b = Math.round(sb / sa);
      for (let y = 0; y < k; y++) {
        const row = (by * k + y) * W;
        for (let x = 0; x < k; x++) {
          const o = (row + bx * k + x) * 4;
          D[o] = r; D[o + 1] = g; D[o + 2] = b; D[o + 3] = 255;
        }
      }
    }
  }
  return out;
}

module.exports = { solveTwoBone, createLegSkin, pixelize, sampleBilinear };