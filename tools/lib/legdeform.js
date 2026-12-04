'use strict';
/* ==========================================================================
   腿部 IK + 贴图蒙皮变形（纯 JS，零依赖）

   两根骨链：髋(hip) → 膝(knee) → 踝(ankle)，骨长取缩放后的静止距离。
   每帧按「脚靶」解 2 骨 IK（解析解，复用 skin.solveTwoBone），然后做蒙皮：

   **单次采样蒙皮**（关键）：对每个目标像素，先用两个逆变换分别求它在静止图里的
   位置，再按沿腿轴的 C1 权重把「源坐标」混合，最后对源图做**一次**双线性采样。
   不做「两次 warp 后加权平均」——那会产生双重边缘、色差，并在膝部留下横向台阶。
   两个刚体变换在膝点处完全重合（kneeRest→IKknee），所以膝带内混合连续且准确；
   离膝点超过 band 的像素权重饱和到 0/1，只用一个逆变换，不会把小腿拉向大腿。

   角度约定：一律用 skin.js 的 rot(v,t) = (x cos t − y sin t, x sin t + y cos t)。
   绝不能用 affine.getRotationMatrix2D：那是 OpenCV 约定 [[a,b],[−b,a]] = rot(−t)，
   符号相反，会把整条腿反向旋转、裤腿甩到离鞋 20~27px 处（= 孤立鞋/悬空裤腿碎片）。

   近/远腿：近腿 = leg_r（红条纹腿），必须先画远腿(leg_l)再画近腿(leg_r)，
   不得依赖 flip 修遮挡顺序。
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

/** 绕 (cx,cy) 旋转 rad 弧度的 2x3 矩阵，约定与 skin.js 的 rot() 一致 */
function rotAbout(cx, cy, rad) {
  const a = Math.cos(rad);
  const b = Math.sin(rad);
  return [a, -b, cx - a * cx + b * cy, b, a, cy - b * cx - a * cy];
}

/** 2x3 仿射求逆 */
function invert2x3(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 0, 1, 0];
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

/** 直通 alpha 的预乘加权双线性采样（避免暗边） */
function sampleBilinear(src, x, y) {
  const { width: w, height: h, data: d } = src;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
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

/**
 * 单次采样蒙皮：每个目标像素取「两个逆变换的加权源坐标」，只采样一次。
 * @param {Image} src 静止位置整条腿图（stage 尺寸）
 * @param {number[]} mThigh 大腿刚体变换（rest→posed）
 * @param {number[]} mShin  小腿刚体变换
 * @param {number[]} kneePosed 膝点在目标空间的位置
 * @param {number[]} dir 膝部权重轴的（单位）方向
 * @param {number} band 羽化半宽（px）
 */
function warpSkinned(src, mThigh, mShin, kneePosed, dir, band) {
  const W = src.width;
  const H = src.height;
  // 恒等变换快路径（静止帧 amp=0）：直接返回原图，保证与未做 IK 的 rest 图逐像素一致
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  if (
    near(mThigh[0], 1) && near(mThigh[1], 0) && near(mThigh[2], 0) &&
    near(mThigh[3], 0) && near(mThigh[4], 1) && near(mThigh[5], 0) &&
    near(mShin[0], 1) && near(mShin[1], 0) && near(mShin[2], 0) &&
    near(mShin[3], 0) && near(mShin[4], 1) && near(mShin[5], 0)
  ) {
    return src;
  }
  const out = new Image(W, H);
  const od = out.data;
  const it = invert2x3(mThigh);
  const is = invert2x3(mShin);
  const kax = kneePosed[0];
  const kay = kneePosed[1];
  const dx = dir[0];
  const dy = dir[1];
  const span = 2 * band;

  for (let y = 0; y < H; y++) {
    const py = y + 0.5;
    for (let x = 0; x < W; x++) {
      const px = x + 0.5;
      // 沿腿轴的有符号距离（膝点两侧），C1 权重
      const s = (px - (kax + 0.5)) * dx + (py - (kay + 0.5)) * dy;
      const wS = smoothstep((s + band) / span); // 0=大腿, 1=小腿
      const wT = 1 - wS;
      const qtx = it[0] * px + it[1] * py + it[2];
      const qty = it[3] * px + it[4] * py + it[5];
      const qsx = is[0] * px + is[1] * py + is[2];
      const qsy = is[3] * px + is[4] * py + is[5];
      const qx = qtx * wT + qsx * wS;
      const qy = qty * wT + qsy * wS;
      // warpAffine 约定：连续坐标 = 像素索引 + 0.5 → 采样前减回 0.5
      const sx = qx - 0.5;
      const sy = qy - 0.5;
      if (sx < -1 || sy < -1 || sx > W || sy > H) continue;
      const c = sampleBilinear(src, sx, sy);
      if (c[3] <= 0.5) continue;
      const o = (y * W + x) * 4;
      od[o] = Math.round(c[0]);
      od[o + 1] = Math.round(c[1]);
      od[o + 2] = Math.round(c[2]);
      od[o + 3] = Math.round(c[3]);
    }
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
      band: 16, // 膝部羽化半宽（px），≥0.25·L1，避免膝部台阶
      // 膝向：canonical 画布朝**左**（row0「朝左」用不翻转的 legsonly），所以前方 = −x。
      // +1 → 膝朝 −x（前）；−1 → 膝朝 +x（后）。不要用「把 legsonly 整层 flip」来修膝向。
      kneeForward: 1,
      footAngle: 0.9, // 鞋跟随小腿绝对角的比例
      footRoll: 12, // 脚掌滚动幅度（度）：摆动前段 +toe-off / 后段 −heel-strike
      footClamp: 16, // 净脚角上限（度）：保证抬脚(≥lift)大于旋转造成的下沉量，不穿地
      hipBob: 2, // 髋部起伏（px，1× 频率）：只移动 IK 髋点，脚靶仍贴地，头不上下跳
      easing: 0.35, // 步态时序缓动：接触相慢、摆动相快（相位扭曲 φ + e·sin2φ，单调）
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
  // 羽化带至少 0.25·L1，否则膝部会出现横向台阶（缺陷 E）
  const band = Math.max(1, ik.band, Math.ceil(0.25 * L1));

  // 鞋绕「鞋口锚点」旋转时的力臂（stage 像素）：鞋尖/脚跟到锚点的水平距离
  const shoeRef = layers.shoe_l || layers.shoe_r;
  const shoeToe = Math.max(1, shoeRef.img.width - shoeRef.pivot[0]);
  const shoeHeel = Math.max(1, shoeRef.pivot[0]);

  const blank = () => new Image(W, H);

  const sides = {};
  for (const side of ['l', 'r']) {
    const layer = layers[`leg_${side}`];
    if (!layer) throw new Error(`缺少图层 leg_${side}`);
    const hip = side === 'l' ? anchors.hip_l : anchors.hip_r;
    const sgn = dy >= 0 ? 1 : -1;
    const rest = blank();
    rest.pasteOver(layer.img, pyRound(hip[0] - layer.pivot[0]), pyRound(hip[1] - layer.pivot[1]));
    // 裤脚加长 cuffExtend：鞋层在腿层之上，加长的这段被鞋完全遮住，
    // 但能保证「裤脚-鞋口」在像素块化后仍是一个连通体（不会被块覆盖率切断）。
    const cuffExtend = ik.cuffExtend === undefined ? 8 : ik.cuffExtend;
    if (cuffExtend > 0) rest.pasteOver(layer.img, pyRound(hip[0] - layer.pivot[0]), pyRound(hip[1] - layer.pivot[1] + cuffExtend));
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
    };
  }

  /**
   * 某条腿在某个相位的骨骼解与变换矩阵。
   *
   * 运动学（缺陷 H/I 的修法）：脚靶固定在**地面线**上（ty = 静止踝点 y − 抬脚），
   * 不再沿「绕髋圆弧」走。腿张开时髋→脚距离会超过骨长，这部分由**髋点下移**
   * （stanceDrop = L·(1−cos v)）吸收：于是站立脚恒在 452 行、头部不动、整帧高度恒定
   * （像素块行锁定稳定），同时步幅可以放大（amp 14）。
   * @param {number} bobDown 髋部起伏下移量（px，1× 频率，全局量，已含幅值缩放）
   */
  function poseSide(side, phase, ampPx, bobDown = 0) {
    const s = sides[side];
    const ampRad = ampPx * D2R;
    const v = ampRad * Math.sin(phase);
    // ampPx=0（静止帧）时抬脚/髋起伏/脚角全部归零，保证站立帧恒等
    const liftScale = legAmp > 1e-6 ? Math.min(1, Math.abs(ampPx) / legAmp) : 0;
    const swingS = Math.sin(phase + ik.liftSkew);
    const lift = ik.lift * liftScale * Math.max(0, swingS);

    // 地面线脚靶（纵向只有抬脚）
    const tx = s.ankleRest[0] + s.Ltotal * Math.sin(v) * ik.strideScale;
    const ty = s.ankleRest[1] - lift;

    // 腿张开时的可达性补偿：髋下沉 rise；摆动相已有抬脚，不需要下沉
    const rise = s.Ltotal * (1 - Math.cos(v));
    const stanceDrop = rise * (1 - Math.min(1, lift / Math.max(1e-6, rise)));
    const hipX = s.hip[0];
    const hipY = s.hip[1] + stanceDrop + bobDown;

    // O) 膝弯上限：按余弦定理把「knee=maxKneeDeg」反推成最短可达距离 dMin，
    // 若脚靶比它更近，就沿「髋→靶」方向把靶**外推**到 dMin 再解 IK。
    // 这样膝弯严格 ≤ 上限，而且不会出现「截断角度导致骨长不一致」。
    // 注意 dMin 必然 < Ltotal（= 地面线距离），所以外推只会把脚往地面方向挪、
    // 不会穿到地面以下。
    let txClamped = tx;
    let tyClamped = ty;
    const maxKnee = ik.maxKneeDeg;
    if (Number.isFinite(maxKnee) && maxKnee > 0 && maxKnee < 180) {
      // 膝弯 = 偏离伸直的角度；对应**内角** = π − 膝弯，
      // 故 dMin² = L1² + L2² − 2·L1·L2·cos(π − 膝弯) = L1² + L2² + 2·L1·L2·cos(膝弯)
      const cosInterior = -Math.cos(maxKnee * D2R);
      const dMin = Math.sqrt(Math.max(0, s.L1 * s.L1 + s.L2 * s.L2 - 2 * s.L1 * s.L2 * cosInterior));
      const dx = tx - hipX;
      const dy = ty - hipY;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6 && d < dMin) {
        const k = dMin / d;
        txClamped = hipX + dx * k;
        tyClamped = hipY + dy * k;
      }
    }

    const sol = solveTwoBone([hipX, hipY], [txClamped, tyClamped], s.L1, s.L2, {
      u0: s.u0,
      kneeForward: ik.kneeForward,
    });

    const thighRad = sol.thigh;
    const shinRad = sol.thigh + sol.shin;
    const shinDeg = shinRad * R2D;

    const mThigh = rotAbout(hipX, hipY, thighRad);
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

    // 脚掌净旋转角（度）：摆动相跟随小腿 + 脚掌滚动；支撑相归零 → 鞋底平贴地面
    //   gate: 摆动相渐变（支撑相严格 0，保证脚底行不变）
    //   follow: 跟随小腿绝对角（footAngle 比例）
    //   roll: +toe-off（脚跟抬/脚尖压）→ 摆动前段；−heel-strike（脚尖翘）→ 摆动后段
    const swingGate = swingS <= 0 ? 0 : Math.min(1, swingS / 0.35);
    const follow = ik.footAngle * shinDeg;
    const cosR = Math.cos(phase + ik.liftSkew);
    const sharp = ik.rollSharp || 4;
    const roll = ik.footRoll * (Math.tanh(sharp * cosR) / Math.tanh(sharp));
    let footDeg = liftScale * swingGate * (follow + roll);
    // 安全钳制：绕踝点旋转时鞋尖/脚跟最多只能转到刚好贴地（抬多少 → 最多能转多少），
    // 保证低抬脚时鞋底不会压到地面以下（footY 恒为 451）。
    const capToe = Math.asin(Math.min(1, Math.max(0, lift) / shoeToe)) * R2D;
    const capHeel = Math.asin(Math.min(1, Math.max(0, lift) / shoeHeel)) * R2D;
    if (footDeg > capToe) footDeg = capToe;
    if (footDeg < -capHeel) footDeg = -capHeel;
    const fc = ik.footClamp;
    if (footDeg > fc) footDeg = fc;
    if (footDeg < -fc) footDeg = -fc;

    // 权重轴：两骨方向的角平分线（直腿时就是腿轴方向）
    const dirT = [Math.sin(thighRad), s.sgn * Math.cos(thighRad)];
    const dirS = [Math.sin(shinRad), s.sgn * Math.cos(shinRad)];
    let bx = dirT[0] + dirS[0];
    let by = dirT[1] + dirS[1];
    const bl = Math.hypot(bx, by);
    if (bl < 1e-6) {
      bx = dirS[0];
      by = dirS[1];
    } else {
      bx /= bl;
      by /= bl;
    }

    return {
      side,
      bobDown,
      stanceDrop,
      thighDeg: thighRad * R2D,
      shinDeg,
      kneeFlexDeg: sol.shin * R2D,
      footDeg, // 鞋绕 IK 踝点的净旋转角（度）
      knee: sol.knee,
      ankle: sol.ankle,
      restAnkle: s.ankleRest,
      reach: sol.reach,
      lift,
      target: [tx, ty],
      mThigh,
      mShin,
      dir: [bx, by],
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

  /**
   * 双腿姿态（不栅格化）。
   *  · 左右腿相差半周期；
   *  · 相位做「步态时序缓动」：接触相慢、摆动相快（easing>0）；
   *  · 髋部起伏按 1× 频率（同时给两条腿），只移动 IK 髋点，脚靶仍贴地。
   */
  function pose(phase, ampPx) {
    const ampScale = legAmp > 1e-6 ? Math.min(1, Math.abs(ampPx) / legAmp) : 0;
    // 髋部起伏：1× 频率、只向下（保证脚靶始终可达，不会把脚顶离地面）
    const bobDown = ((ik.hipBob || 0) * ampScale * (1 - Math.cos(phase))) / 2;
    const e = ik.easing || 0;
    const poses = {};
    for (const side of ['l', 'r']) {
      const raw = phase + (side === 'l' ? Math.PI : 0);
      const warped = raw + e * Math.sin(2 * raw); // 单调相位扭曲：φ 处快、π 处慢
      poses[side] = poseSide(side, warped, ampPx, bobDown);
    }
    return poses;
  }

  /** 渲染单侧腿（诊断用） */
  function renderSide(side, phase, ampPx) {
    const s = sides[side];
    const poses = pose(phase, ampPx);
    const p = poses[side];
    return { img: warpSkinned(s.rest, p.mThigh, p.mShin, p.knee, p.dir, band), pose: p };
  }

  /** 渲染双腿：先画远腿 leg_l，再画近腿 leg_r（近腿 = 红条纹腿，必须压在上面） */
  function renderLegs(phase, ampPx) {
    const poses = pose(phase, ampPx);
    // 以远腿为基底再叠近腿：不要先 pasteOver 到空画布，否则半透明边会被乘黑
    const far = warpSkinned(sides.l.rest, poses.l.mThigh, poses.l.mShin, poses.l.knee, poses.l.dir, band);
    const out = far.clone();
    out.pasteOver(
      warpSkinned(sides.r.rest, poses.r.mThigh, poses.r.mShin, poses.r.knee, poses.r.dir, band),
      0,
      0
    );
    return { img: out, poses };
  }

  /** 镜像鞋图层（mirrorFront 用） */
  function mirrorLayer(layer) {
    const img = layer.img.flipH();
    return { img, pivot: [img.width - layer.pivot[0], layer.pivot[1]], name: layer.name };
  }

  /**
   * 渲染**单只鞋**（诊断 / K 自检用）。
   *
   * 严格刚性绑定（缺陷 K）：鞋的位置只由该腿的 IK 踝点决定，
   *   T_shoe = Translate(ankle_IK − ankle_rest) ∘ Rotate(netAngle, around ankle_rest)
   * 不叠加任何「跟随裤脚」的位移；连通性由裤脚加长（cuffExtend）兜底。
   * @returns {{img, pose, ankleRef: number[]}} ankleRef = 锚点 ankle_rest 经 T_shoe 的落点（应 ≡ ankle_IK）
   */
  function renderShoeSide(side, phase, ampPx, points = {}) {
    const s = sides[side];
    const poses = pose(phase, ampPx);
    const p = poses[side];
    let shoe = layers[`shoe_${side}`];
    if (!shoe) throw new Error(`缺少图层 shoe_${side}`);
    if (points.mirror) shoe = mirrorLayer(shoe);
    const dx = (points.dx === undefined ? 0 : points.dx) + (cfg.shoe && cfg.shoe.forward_dx ? cfg.shoe.forward_dx : 0);
    const dyOff = points.dy === undefined ? 0 : points.dy;
    const A0 = s.ankleRest;
    const A1 = p.ankle;
    const tmp = blank();
    tmp.pasteOver(shoe.img, pyRound(A0[0] + dx - shoe.pivot[0]), pyRound(A0[1] + dyOff - shoe.pivot[1]));
    // 严格刚性：绕静止踝点转 net 角，再平移到 IK 踝点
    const rot = rotAbout(A0[0], A0[1], p.footDeg * D2R);
    const m = [rot[0], rot[1], rot[2] + (A1[0] - A0[0]), rot[3], rot[4], rot[5] + (A1[1] - A0[1])];
    // 锚点经 T_shoe 的落点（自检用，理论上精确等于 A1）
    const ankleRef = [
      m[0] * A0[0] + m[1] * A0[1] + m[2],
      m[3] * A0[0] + m[4] * A0[1] + m[5],
    ];
    return { img: warpAffine(tmp, m, W, H), pose: p, ankleRef };
  }

  /**
   * 深度顺序 = **屏幕侧**规则（用户确认）：
   *   row0（朝左）里，屏幕**左边**的鞋在最上层；row1 = row0 逐像素镜像自动满足。
   * row0 合成时 shoes 层整体水平翻转，所以「canonical x 越大 → 屏幕 x 越小」：
   * 按 canonical x 升序绘制即可。这里把顺序抽成独立函数，便于让 c0 复用 c1 的顺序（缺陷 M）。
   * @returns {string[]} 绘制顺序（先→后，最后的在最上层）
   */
  function shoeOrder(phase, ampPx, opts2 = {}) {
    const swapPlacement = !!opts2.swapOrder;
    const align = (cfg.shoe && cfg.shoe.align_dx) || { l: 0, r: 0 };
    const xs = ['l', 'r'].map((side) => {
      const placeSide = swapPlacement ? (side === 'l' ? 'r' : 'l') : side;
      const p = pose(phase, ampPx)[side];
      return { side, x: p.ankle[0] + (align[placeSide] || 0) };
    });
    xs.sort((a, b) => a.x - b.x);
    return xs.map((v) => v.side);
  }

  /**
   * 渲染鞋（双腿）。
   *
   * 深度顺序默认按屏幕侧规则动态判定；opts2.order 可**强制**指定绘制顺序
   * （缺陷 M：静止帧 c0 必须与走路第 1 帧 c1 的前后关系一致）。
   * `swapOrder` 只交换左右**摆放偏移**（align_dx/dy），不参与深度判定。
   * @returns {{img, order, poses}} order 为实际绘制顺序
   */
  function renderShoes(phase, ampPx, opts2 = {}) {
    const swapPlacement = !!opts2.swapOrder;
    const mirrorFront = !!opts2.mirrorFront;
    const sh = cfg.shoe || {};
    const align = sh.align_dx || { l: 0, r: 0 };
    const dyCfg = sh.dy || { l: 0, r: 0 };

    const draw = opts2.order && opts2.order.length === 2 ? opts2.order.slice() : shoeOrder(phase, ampPx, opts2);
    const imgOf = {};
    for (const side of ['l', 'r']) {
      const other = side === 'l' ? 'r' : 'l';
      const placeSide = swapPlacement ? other : side;
      imgOf[side] = renderShoeSide(side, phase, ampPx, {
        dx: align[placeSide] || 0,
        dy: dyCfg[placeSide] || 0,
        mirror: mirrorFront && side === 'r',
      }).img;
    }

    const out = imgOf[draw[0]].clone();
    for (let i = 1; i < draw.length; i++) out.pasteOver(imgOf[draw[i]], 0, 0);
    return { img: out, order: draw, poses: pose(phase, ampPx) };
  }

  return {
    renderLegs,
    renderShoes,
    renderShoeSide,
    renderSide,
    shoeOrder,
    pose,
    ik,
    sides,
    L1,
    L2,
    Ltotal,
    band,
  };
}

module.exports = { createLegDeform, rotAbout, invert2x3 };
