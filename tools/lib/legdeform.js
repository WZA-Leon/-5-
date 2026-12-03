'use strict';
/* ==========================================================================
   腿部 IK + 贴图蒙皮变形（纯 JS，零依赖）

   两根骨链：髋(hip) → 膝(knee) → 踝(ankle)，骨长取缩放后的静止距离。
   每帧按「脚靶」解 2 骨 IK（解析解，复用 skin.solveTwoBone），然后：
     1) 在**静止空间**按沿腿轴距离给每个像素算大腿/小腿权重（smoothstep 羽化带）；
     2) 拆成两张「权重已乘进 alpha」的图，各自做一次刚体仿射 warp
        （大腿=绕髋转 θ1；小腿=绕静止膝转 (θ1+θ2) 再平移到 IK 膝点）；
     3) 两张 warp 结果按预乘 alpha 叠回直通 alpha。
   这样每个静止像素只被它所属的骨骼按权重带走，膝弯再大也不会被另一个
   逆映射拉偏 —— 裤脚与鞋永远在同一条腿上。

   角度约定（重要）：一律用 skin.js 的 rot(v,t) = (x cos t − y sin t, x sin t + y cos t)。
   绝不能用 affine.getRotationMatrix2D：那是 OpenCV 约定 [[a,b],[−b,a]] = rot(−t)，
   符号相反，会把整条腿反向旋转、裤腿甩到离鞋 20~27px 处（= 孤立鞋/悬空裤腿碎片）。
   ========================================================================== */

const { Image, pyRound } = require('./image');
const { warpAffine } = require('./affine');
const { solveTwoBone } = require('./skin');

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

const smoothstep = (t) => {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return x * x * (3 - 2 * x);
};

/**
 * 绕 (cx,cy) 旋转 rad 弧度的 2x3 矩阵，约定与 skin.js 的 rot() 一致。
 * （rot(v,t) = (x cos t − y sin t, x sin t + y cos t)）
 */
function rotAbout(cx, cy, rad) {
  const a = Math.cos(rad);
  const b = Math.sin(rad);
  return [a, -b, cx - a * cx + b * cy, b, a, cy - b * cx - a * cy];
}

/**
 * 静止空间按膝部权重拆分（LBS 的逐像素精确形式）。
 * 返回两张 RGBA：a=大腿份、b=小腿份；alpha 已乘权重，a.alpha+b.alpha = 原 alpha。
 * @param {Image} src   静止位置上的整条腿图
 * @param {number} hipY 静止髋点 y
 * @param {number} sgn  腿轴方向（y 向下 = +1）
 * @param {number} L1   大腿骨长
 * @param {number} band 膝部羽化半宽（px）
 */
function splitByKneeWeight(src, hipY, sgn, L1, band) {
  const W = src.width;
  const H = src.height;
  const a = new Image(W, H);
  const b = new Image(W, H);
  const sd = src.data;
  const ad = a.data;
  const bd = b.data;
  const lo = L1 - band;
  const span = 2 * band;

  for (let y = 0; y < H; y++) {
    const d = (y + 0.5 - hipY) * sgn;
    const wb = smoothstep((d - lo) / span);
    const wa = 1 - wb;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const al = sd[o + 3];
      if (al === 0) continue;
      ad[o] = sd[o];
      ad[o + 1] = sd[o + 1];
      ad[o + 2] = sd[o + 2];
      ad[o + 3] = Math.round(al * wa);
      if (wb > 0) {
        bd[o] = sd[o];
        bd[o + 1] = sd[o + 1];
        bd[o + 2] = sd[o + 2];
        bd[o + 3] = Math.round(al * wb);
      }
    }
  }
  return { a, b };
}

/** 两张「权重已乘进 alpha」的图叠回直通 alpha（权重和为 1，不会溢出） */
function overPremul(a, b) {
  const W = a.width;
  const H = a.height;
  const out = new Image(W, H);
  const ad = a.data;
  const bd = b.data;
  const od = out.data;
  for (let o = 0; o < ad.length; o += 4) {
    const aa = ad[o + 3] / 255;
    const ab = bd[o + 3] / 255;
    const av = aa * (1 - ab);
    const total = av + ab;
    if (total <= 1e-6) continue;
    od[o] = Math.round((ad[o] * av + bd[o] * ab) / total);
    od[o + 1] = Math.round((ad[o + 1] * av + bd[o + 1] * ab) / total);
    od[o + 2] = Math.round((ad[o + 2] * av + bd[o + 2] * ab) / total);
    od[o + 3] = Math.round(total * 255);
  }
  return out;
}

/**
 * @param {object} opts
 * @param {object} opts.layers  rig 图层表（leg_l/leg_r/shoe_l/shoe_r，含 .img/.pivot）
 * @param {object} opts.anchors rig 锚点表（hip_l/hip_r/ankle_dy）
 * @param {object} opts.cfg     角色配置（stage、leg.amp、ik.*、shoe.*）
 */
function createLegDeform(opts) {
  const { layers, anchors, cfg } = opts;
  const W = cfg.stage.w;
  const H = cfg.stage.h;
  const legAmp = cfg.leg && typeof cfg.leg.amp === 'number' ? cfg.leg.amp : 10;

  const ik = Object.assign(
    {
      thighRatio: 0.52, // 大腿骨占总骨长比例
      lift: 10, // 摆动相抬脚高度（px，作用在脚靶上，绝不二次叠加到鞋）
      liftSkew: 0.8, // 抬脚相位提前量（rad）——打破 sin 的 π 对称，让 16 帧各不相同
      band: 7, // 膝部羽化半宽（px）
      kneeForward: -1, // +1 = 膝盖朝 −x；−1 = 朝 +x（画布朝右时的「前」）
      footAngle: 0, // 鞋跟随小腿角的比例（0 = 鞋底永远水平，保证着地行恒定）
      strideScale: 1,
    },
    (cfg && cfg.ik) || {}
  );

  /* ---- 静态几何 + 断言（骨长为 0 会让 IK 除零出 NaN，必须早失败） ---- */
  const dy = anchors.ankle_dy;
  if (!Number.isFinite(dy) || dy <= 0) {
    throw new Error(`ankle_dy 非法（${dy}）：需要正的「髋→踝」静止距离`);
  }
  const ratio = ik.thighRatio;
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    throw new Error(`ik.thighRatio 非法（${ratio}）：必须在 (0,1) 之间`);
  }
  const Ltotal = Math.abs(dy);
  const L1 = Ltotal * ratio;
  const L2 = Ltotal - L1;
  if (!(L1 > 1 && L2 > 1)) {
    throw new Error(`骨长过短（L1=${L1.toFixed(2)}, L2=${L2.toFixed(2)}）：需 >1px，检查 ankle_dy / thighRatio`);
  }
  const band = Math.max(1, ik.band);

  const blank = () => new Image(W, H);

  const sides = {};
  for (const side of ['l', 'r']) {
    const layer = layers[`leg_${side}`];
    if (!layer) throw new Error(`缺少图层 leg_${side}`);
    const hip = side === 'l' ? anchors.hip_l : anchors.hip_r;
    const sgn = dy >= 0 ? 1 : -1;
    const rest = blank();
    rest.pasteOver(layer.img, pyRound(hip[0] - layer.pivot[0]), pyRound(hip[1] - layer.pivot[1]));
    sides[side] = {
      side,
      layer,
      hip,
      sgn,
      Ltotal,
      L1,
      L2,
      rest,
      u0: [0, sgn],
      kneeRest: [hip[0], hip[1] + sgn * L1],
      ankleRest: [hip[0], hip[1] + dy],
      // 权重只跟静止几何有关 → 每条腿只算一次
      split: splitByKneeWeight(rest, hip[1], sgn, L1, band),
    };
  }

  /** 某条腿在某个相位的骨骼解与变换矩阵 */
  function poseSide(side, phase, ampPx) {
    const s = sides[side];
    const ampRad = ampPx * D2R;
    const v = ampRad * Math.sin(phase);
    // 抬脚比例：ampPx=0（静止帧）时抬脚量为 0，保证站立帧双脚着地
    const liftScale = legAmp > 1e-6 ? Math.min(1, Math.abs(ampPx) / legAmp) : 0;
    const lift = ik.lift * liftScale * Math.max(0, Math.sin(phase + ik.liftSkew));

    // 脚靶：水平 = 绕髋刚性摆动的等效位移；纵向 = 抬脚（作用在靶点上，只此一次）
    const tx = s.hip[0] + s.Ltotal * Math.sin(v) * ik.strideScale;
    const ty = s.hip[1] + s.sgn * s.Ltotal * Math.cos(v) - lift;

    const sol = solveTwoBone(s.hip, [tx, ty], s.L1, s.L2, {
      u0: s.u0,
      kneeForward: ik.kneeForward,
    });

    const thighRad = sol.thigh;
    const shinRad = sol.thigh + sol.shin;

    const mThigh = rotAbout(s.hip[0], s.hip[1], thighRad);
    const rot = rotAbout(s.kneeRest[0], s.kneeRest[1], shinRad);
    // 小腿：绕静止膝转 (θ1+θ2) 后平移到 IK 膝点 → 静止踝点精确落到 IK 踝点
    const mShin = [
      rot[0],
      rot[1],
      rot[2] + (sol.knee[0] - s.kneeRest[0]),
      rot[3],
      rot[4],
      rot[5] + (sol.knee[1] - s.kneeRest[1]),
    ];

    return {
      side,
      thighDeg: thighRad * R2D,
      shinDeg: shinRad * R2D,
      kneeFlexDeg: sol.shin * R2D,
      knee: sol.knee,
      ankle: sol.ankle,
      reach: sol.reach,
      lift,
      target: [tx, ty],
      mThigh,
      mShin,
    };
  }

  /** 双腿姿态（不栅格化）：左腿比右腿落后半个周期 */
  function pose(phase, ampPx) {
    const poses = {};
    for (const side of ['l', 'r']) {
      poses[side] = poseSide(side, phase + (side === 'l' ? Math.PI : 0), ampPx);
    }
    return poses;
  }

  /** 渲染双腿：远腿 l 先画，近腿 r 压上 */
  function renderLegs(phase, ampPx) {
    const poses = pose(phase, ampPx);
    const out = blank();
    for (const side of ['l', 'r']) {
      const s = sides[side];
      const p = poses[side];
      const A = warpAffine(s.split.a, p.mThigh, W, H);
      const B = warpAffine(s.split.b, p.mShin, W, H);
      out.pasteOver(overPremul(A, B), 0, 0);
    }
    return { img: out, poses };
  }

  /** 镜像鞋图层（mirrorFront 用） */
  function mirrorLayer(layer) {
    const img = layer.img.flipH();
    return { img, pivot: [img.width - layer.pivot[0], layer.pivot[1]], name: layer.name };
  }

  /**
   * 渲染鞋：每只鞋只跟自己的 IK 踝点（同一相位、同一条腿的解），
   * 鞋口锚点对齐该踝点；抬脚量已经含在 IK 踝点里，这里不再叠加。
   */
  function renderShoes(phase, ampPx, opts2 = {}) {
    const swapOrder = !!opts2.swapOrder;
    const mirrorFront = !!opts2.mirrorFront;
    const poses = pose(phase, ampPx);
    const sh = cfg.shoe || {};
    const align = sh.align_dx || { l: 0, r: 0 };
    const dyCfg = sh.dy || { l: 0, r: 0 };
    const forwardDx = sh.forward_dx || 0;

    const out = blank();
    const order = swapOrder ? ['r', 'l'] : ['l', 'r'];
    for (const side of order) {
      const s = sides[side];
      const p = poses[side];
      let shoe = layers[`shoe_${side}`];
      if (!shoe) throw new Error(`缺少图层 shoe_${side}`);
      if (mirrorFront) {
        const frontIsLeft = swapOrder;
        if ((frontIsLeft && side === 'l') || (!frontIsLeft && side === 'r')) {
          shoe = mirrorLayer(shoe);
        }
      }
      const dx = (align[side] || 0) + forwardDx;
      const dyOff = dyCfg[side] || 0;
      const A0 = s.ankleRest;
      const A1 = p.ankle;

      const tmp = blank();
      tmp.pasteOver(shoe.img, pyRound(A0[0] + dx - shoe.pivot[0]), pyRound(A0[1] + dyOff - shoe.pivot[1]));
      const rot = rotAbout(A0[0], A0[1], p.shinDeg * D2R * ik.footAngle);
      const m = [rot[0], rot[1], rot[2] + (A1[0] - A0[0]), rot[3], rot[4], rot[5] + (A1[1] - A0[1])];
      out.pasteOver(warpAffine(tmp, m, W, H), 0, 0);
    }
    return { img: out, poses };
  }

  return { renderLegs, renderShoes, pose, ik, sides, L1, L2, Ltotal, band };
}

module.exports = { createLegDeform };
