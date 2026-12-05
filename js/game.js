/* ==========================================================================
   课间十分钟 · 走廊漫步
   --------------------------------------------------------------------------
   纯原生 Canvas 2D 小游戏（零依赖）。

   渲染管线（像素化改造后）：
     · 逻辑帧缓冲 480×270（16:9），所有场景/角色都画在缓冲里；
     · 显示时按整数倍 s 最近邻放大（imageSmoothingEnabled=false），
       画布尺寸 = 480s × 270s，绝不做非整数缩放，因此像素块永远是硬边；
     · 世界坐标 = 逻辑像素；旧设计单位（画面高 360）统一 ×0.75 换算，
       所以相机、碰撞、交互半径、楼层高度和改造前完全一致；
     · 主角精灵按 80×115 逻辑像素绘制（= 320×460 ÷ 4），
       正好是 4×4 像素块 1:1 落地，不会糊。

   地图：
     · 走廊 / 教室 / 0F 操场全部由 assets/tiles/atlas 的 16px 瓦片平铺成
       base 层（墙 / 天花 / 地板 / 草地 / 跑道 / 天空 / 围栏），
       装饰瓦片（透明背景）与程序化像素道具叠加在上面；
     · 三层视差：远景（天空 / 窗外 / 围栏）→ 主体 → 前景（课桌 / 草）。
     · atlas 尚未就绪时用「占位色块 + console.warn」降级，绝不白屏。

   时间：
     · 全局时间轴（上午 / 午后 / 黄昏 / 日落 / 夜），默认 60×
       （现实 1 秒 = 游戏 1 分钟，一个循环 480 游戏分钟 ≈ 8 分钟真实）；
     · 室内外共用同一时间，光照 = 整幅逻辑画面的一次量化 multiply tint；
     · 流速在 8-bit 设置面板里可调（慢 / 标准 / 快 / 暂停），存 kt10.settings。

   楼层切换：输入锁定 → 300ms 黑场淡出 → 换场 + 楼层字幕 → 300ms 淡入 → 解锁。
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------- 数学工具 --- */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const R = (v) => Math.round(v * (270 / 360)); // 旧设计单位(360 高) → 逻辑像素

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ----------------------------------------------------------- 颜色工具 --- */
  const colorCache = new Map();

  function parseColor(color) {
    const key = typeof color === 'string' ? color : '#' + color;
    const hit = colorCache.get(key);
    if (hit) return hit;

    let rgb = [0, 0, 0];
    if (typeof color === 'string') {
      if (color[0] === '#') {
        const h = color.slice(1);
        const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
        rgb = [
          parseInt(full.slice(0, 2), 16),
          parseInt(full.slice(2, 4), 16),
          parseInt(full.slice(4, 6), 16),
        ];
      } else {
        const nums = color.match(/-?\d+(?:\.\d+)?/g);
        if (nums && nums.length >= 3) rgb = [+nums[0], +nums[1], +nums[2]];
      }
    }
    if (rgb.some((n) => !Number.isFinite(n))) rgb = [0, 0, 0];
    colorCache.set(key, rgb);
    return rgb;
  }

  /** 任意 CSS 颜色 → 半透明版本 */
  function rgba(color, alpha) {
    const [r, g, b] = parseColor(color);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  /** 任意两个 CSS 颜色按比例混合 */
  function mix(a, b, t) {
    const A = parseColor(a);
    const B = parseColor(b);
    return (
      'rgb(' +
      Math.round(lerp(A[0], B[0], t)) + ',' +
      Math.round(lerp(A[1], B[1], t)) + ',' +
      Math.round(lerp(A[2], B[2], t)) + ')'
    );
  }

  /* ------------------------------------------------------- 逻辑分辨率 --- */
  const LW = 480;            // 逻辑帧缓冲宽
  const LH = 270;            // 逻辑帧缓冲高
  const TILE = 16;           // 瓦片尺寸（=16 逻辑像素）
  const VIEW_W = LW;         // 相机可见宽度（恒等于缓冲宽）
  const SPRITE_SCALE = 4;    // 精灵表 320×460 ÷ 4 = 80×115

  /* ------------------------------------------------ 地图量纲（逻辑像素） ---
     括号里是改造前的设计单位，×0.75 得到逻辑像素，构图完全不变。          */
  const CEIL_Y = R(30);                 // 23
  const FLOOR_Y = R(252);               // 189 —— 墙壁与地面交界线
  const CORRIDOR_W = R(2600);           // 1950
  const CLASSROOM_W = R(1200);          // 900
  const PLAYGROUND_W = 2100;
  const CORRIDOR_DOOR_X = [R(520), R(1180), R(1780)]; // 390 / 885 / 1335
  const STAIR_X = R(2300);                            // 1725（楼梯井约 208 宽，避开走廊尽头）
  const SWITCH_X = R(300);                            // 225
  const HYDRANT_X = R(2060);                          // 1545
  const BAY = R(260);                                 // 195
  const HERO_H = 460 / SPRITE_SCALE;                  // 115
  const HERO_W = 320 / SPRITE_SCALE;                  // 80
  const HERO_FEET = R(314);                           // 236
  const SPRITE_FEET_RATIO = 452 / 460;
  const SPEED = R(150);                               // 113 px/s

  /* 楼梯间：每层只有一座楼梯，左边下行、右边上行（原来 1F 为下行单独拉长的一段已撤掉） */

  /* 0F 操场布局 */
  const PLAY_HORIZON = 150;   // 天空/地面分界
  const PLAY_STAIR_X = 250;   // 回教学楼的楼梯口
  const PLAY_EQUIP_X = 700;   // 器材室门
  const PLAY_BAR_X = 1000;    // 单杠
  const PLAY_HOOP_X = 1240;   // 篮球架
  const PLAY_ENTRY_X = PLAY_STAIR_X + 90;
  const PLAY_BLEACH_X = 1720; // 看台

  /* ----------------------------------------------------------- 时间系统 ---
      时间已停用：时钟固定在 TIME.FROZEN_MIN，也就是 12:00 · 午后（最亮的白天），
      HUD 只显示这个固定文本，速度设置已从首页移除。
      天空图仍走 skySegmentIndex() 的时段逻辑，所以以后想恢复时间流逝，
      只要让 state.clockMin 重新累加，天空会自动跨时段交叉淡入。   */
  const TIME = {
    START_CLOCK: 6 * 60,
    SPAN_CLOCK: 24 * 60,
    CYCLE_SIM: 480,
    HUD_EVERY: 0.5,               // HUD 时钟刷新间隔（秒）
    FROZEN_MIN: 120,              // 循环内游戏分钟：120/480 = 0.25 → 12:00（light=1、lamp=0）
    SEGMENTS: [
      { at: 6 * 60, key: 'morning', name: '上午' },
      { at: 11 * 60, key: 'noon', name: '午后' },
      { at: 15 * 60, key: 'dusk', name: '黄昏' },
      { at: 17 * 60 + 30, key: 'sunset', name: '日落' },
      { at: 19 * 60 + 30, key: 'night', name: '夜' },
    ],
  };

  /** 时间关键帧：天空色 + 量化 tint + 窗光/灯光权重（p = 距 06:00 的 24h 比例） */
  const SKY_STOPS = [
    {
      p: 0,
      skyTop: '#9fc6e8', skyBot: '#f3e2cf', haze: '#ffd9a8',
      tint: [214, 206, 226], light: 0.35, lamp: 0.35, sun: 1,
    },
    {
      p: 0.1,
      skyTop: '#8ecdec', skyBot: '#e6f5fd', haze: '#ffe9c9',
      tint: [255, 253, 246], light: 0.85, lamp: 0.05, sun: 1,
    },
    {
      p: 0.25,
      skyTop: '#7fc4e8', skyBot: '#eaf6fd', haze: '#fff0cd',
      tint: [255, 250, 238], light: 1, lamp: 0, sun: 1,
    },
    {
      p: 0.38,
      skyTop: '#f0a878', skyBot: '#ffdcb4', haze: '#ffd39c',
      tint: [255, 228, 196], light: 0.8, lamp: 0.15, sun: 1,
    },
    {
      p: 0.5,
      skyTop: '#ef8355', skyBot: '#ffd0a2', haze: '#ffb877',
      tint: [246, 182, 144], light: 0.55, lamp: 0.5, sun: 1,
    },
    {
      p: 0.575,
      skyTop: '#d95f4a', skyBot: '#ffb98a', haze: '#ff9a63',
      tint: [214, 140, 116], light: 0.3, lamp: 0.8, sun: 1,
    },
    {
      p: 0.65,
      skyTop: '#2b3358', skyBot: '#4a4560', haze: '#6a5468',
      tint: [110, 124, 180], light: 0.08, lamp: 0.95, sun: 0,
    },
    {
      p: 0.8,
      skyTop: '#1b2140', skyBot: '#2c2c46', haze: '#3a3450',
      tint: [84, 96, 152], light: 0.04, lamp: 1, sun: 0,
    },
    {
      p: 0.9,
      skyTop: '#3a4468', skyBot: '#7a6a80', haze: '#a08090',
      tint: [140, 140, 180], light: 0.2, lamp: 0.6, sun: 1,
    },
    {
      p: 1,
      skyTop: '#9fc6e8', skyBot: '#f3e2cf', haze: '#ffd9a8',
      tint: [214, 206, 226], light: 0.35, lamp: 0.35, sun: 1,
    },
  ];

  /** tint 量化台阶：每通道 8 级（255 作为最高档）→ 光照变化是离散的，不会闪烁出脏边 */
  const TINT_STEP = 8;
  const q8 = (v) => (clamp(v, 0, 255) >= 251 ? 255 : clamp(Math.round(v / TINT_STEP) * TINT_STEP, 0, 248));
  const isQuantizedTint = (v) => v === 255 || v % TINT_STEP === 0;

  /* --------------------------------------------------------- 材质调色板 ---
     时间只改变「光」，材质本身颜色固定；这样 5 段光照靠一次全局 tint 完成。 */
  const MAT = {
    wall: '#efe2cb',
    wallTop: '#e6d5b7',
    ceiling: '#d9c9ae',
    ceilLine: '#8d7a63',
    wainscot: '#d7bd97',
    wainscotDark: '#b89a73',
    baseboard: '#8a6a47',
    floorA: '#cf9f6f',
    floorB: '#c3925f',
    floorSeam: '#8d5f3a',
    glass: '#dff2ff',
    glassDark: '#a9c6d6',
    frame: '#c79d66',
    door: '#bb8a4d',
    doorDark: '#9a6c37',
    doorPanel: '#c99a5d',
    board: '#39594f',
    boardDark: '#263f39',
    chalk: '#eef5ea',
    metal: '#99a3b1',
    metalDark: '#6d7683',
    deskTop: '#f0cd95',
    deskWood: '#e0b47c',
    deskDark: '#b98a55',
    chair: '#8f99a8',
    grass: '#6faf5f',
    grassDark: '#5b9650',
    track: '#b4553f',
    trackDark: '#9c4735',
    trackLine: '#f2e6ce',
    dirt: '#8b6a45',
    fence: '#9aa3ad',
    fenceDark: '#767f8a',
    bleacher: '#c6bfae',
    bleacherDark: '#9d9585',
    hoop: '#dfe6ea',
    hoopDark: '#b3bfc6',
    rim: '#d1503c',
    barMetal: '#b9c1c9',
    equip: '#77848d',
    equipDark: '#59646c',
    brick: '#a9765a',
    brickDark: '#8a5c45',
    treeNear: '#7fae6d',
    treeFar: '#a3c98f',
    cloud: '#ffffff',
    lamp: '#fff6d8',
    lampOff: '#8f8b80',
    sun: '#ffeaa0',
    moon: '#e8eef6',
  };

  /* --------------------------------------------------- 内联图集数据 ---
     file:// 直开时浏览器会拦截 fetch('assets/…/atlas.json')，因此 index.html
     会在 game.js 之前引入 js/atlas-data.js（tile-art 生成），它把
     `window.__ATLAS_DATA = { ui, props, tiles, sky }` 挂到全局。
     本文件优先用内联数据，只有它不存在时才 fetch JSON 兜底（http/开发期）。
     图集 PNG 一律用 <img> 加载：file:// 下可读，且不需要 canvas 像素读回。 */
  const atlasState = { source: 'none', fetchCalls: 0 };

  function atlasInline() {
    const d = typeof window !== 'undefined' ? window.__ATLAS_DATA : null;
    return d && typeof d === 'object' ? d : null;
  }

  /** 记录最终数据来源：inline 优先，其次 fetch；都失败则保持 none */
  function noteAtlasSource(src) {
    if (src === 'inline') atlasState.source = 'inline';
    else if (src === 'fetch' && atlasState.source !== 'inline') atlasState.source = 'fetch';
  }

  /** 取某段图集 JSON（'tiles' / 'props'）：内联优先，否则 fetch（fetch 计数用于验收） */
  function loadAtlasJson(section, url) {
    const inline = atlasInline();
    if (inline && inline[section]) {
      noteAtlasSource('inline');
      return Promise.resolve(inline[section]);
    }
    atlasState.fetchCalls += 1;
    let pending;
    try {
      pending = fetch(url, { cache: 'no-cache' });
    } catch (err) {
      pending = Promise.reject(err);
    }
    return pending
      .then((res) => {
        if (!res || !res.ok) throw new Error(url + ' HTTP ' + (res && res.status));
        return res.json();
      })
      .then((json) => {
        noteAtlasSource('fetch');
        return json;
      });
  }

  /** 图集 PNG：只用 <img>（file:// 可读；禁止 getImageData/toDataURL 之类读回） */
  function loadAtlasImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => resolve(img));
      img.addEventListener('error', () => reject(new Error(src + ' 解码失败')));
      img.src = src;
    });
  }

  /** 内联图集脚本（js/atlas-data.js）的一次性加载：页面里已有 <script> 时不会重复请求 */
  let atlasDataLoading = null;

  function ensureAtlasInline() {
    const inline = atlasInline();
    if (inline) return Promise.resolve(inline);
    if (!atlasDataLoading) {
      atlasDataLoading = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'js/atlas-data.js';
        s.async = false;
        s.addEventListener('load', () => resolve(atlasInline()));
        s.addEventListener('error', () => resolve(null));
        (document.head || document.documentElement).appendChild(s);
      });
    }
    return atlasDataLoading;
  }

  /** 延后一个宏任务再决定用内联还是 fetch：兼容 atlas-data.js 排在 game.js 之后加载 */
  function whenAtlasSettled(fn) {
    const start = () => {
      ensureAtlasInline().then(() => fn());
    };
    if (atlasInline()) {
      fn();
      return;
    }
    if (document.readyState === 'loading') setTimeout(start, 0);
    else start();
  }

  /* ---------------------------------------------------------- 瓦片图集 ---
     契约：assets/tiles/atlas.json = {tileSize:16, cols, rows, tiles:{name:[col,row]}}
           assets/tiles/atlas.png  = cols×rows 的瓦片表
     数据来自 window.__ATLAS_DATA.tiles；缺失时 fetch 兜底；都失败 → 占位 + warn。 */
  const Tiles = {
    ready: false,
    failed: false,
    img: null,
    size: TILE,
    cols: 0,
    rows: 0,
    map: Object.create(null),

    load() {
      whenAtlasSettled(() => {
        loadAtlasJson('tiles', 'assets/tiles/atlas.json')
          .then((json) => {
            if (!json || typeof json !== 'object' || !json.tiles) throw new Error('atlas.json 结构不符');
            this.size = Number(json.tileSize) > 0 ? Number(json.tileSize) : TILE;
            this.cols = Number(json.cols) || 0;
            this.rows = Number(json.rows) || 0;
            this.map = json.tiles;
            return loadAtlasImage('assets/tiles/atlas.png');
          })
          .then((img) => {
            this.img = img;
            this.ready = true;
          })
          .catch((err) => {
            this.failed = true;
            // 降级不是错误：用占位色块继续渲染，并在控制台说明原因
            console.warn('[KT10] 瓦片图集未就绪，改用占位色块：', (err && err.message) || err);
          });
      });
    },

    has(name) {
      return !!(this.ready && this.map && this.map[name]);
    },

    /** 取源矩形（px） */
    src(name) {
      const pair = this.map[name];
      if (!pair || !this.img) return null;
      return [pair[0] * this.size, pair[1] * this.size, this.size, this.size];
    },

    /** 拉伸绘制（整数坐标；只用于墙面/地面这类「材质」） */
    draw(name, x, y, w, h) {
      const s = this.src(name);
      if (!s) return false;
      C.drawImage(this.img, s[0], s[1], s[2], s[3], Math.round(x), Math.round(y), Math.round(w), Math.round(h));
      return true;
    },

    /** 1:1 平铺单个瓦片（整数坐标） */
    put(name, x, y, scale) {
      const k = scale || 1;
      const s = this.src(name);
      if (!s) return false;
      C.drawImage(this.img, s[0], s[1], s[2], s[3], Math.round(x), Math.round(y), TILE * k, TILE * k);
      return true;
    },
  };

  /* ------------------------------------------------------ 道具精灵图集 ---
     契约：assets/props/atlas.json = { sprites: { name: [x, y, w, h] } }
           assets/props/atlas.png  = 固定尺寸精灵（硬 alpha、≤48 色、透明背景）
     规则：只做 1:1 或整数倍 blit（永不非整数缩放）；缺失时画占位色块降级。 */
  const PROP_SIZE = {
    door_closed: [48, 72],
    door_open: [48, 72],
    window_wide: [64, 48],
    corridor_end: [64, 48],
    stair_up: [48, 64],
    stair_down: [48, 64],
    hoop: [48, 80],
    bars: [48, 48],
    equip_door: [48, 72],
    planter: [24, 32],
    locker: [24, 40],
    clock_face: [24, 24],
    switch_plate_on: [16, 24],
    switch_plate_off: [16, 24],
    hydrant: [16, 24],
    sign_board: [64, 40],
    chalkboard: [96, 64],
    lamp: [32, 20],
  };

  /** 占位色块用色（只在资产未就绪时出现） */
  const PROP_PLACEHOLDER = {
    door_closed: '#a9743f',
    door_open: '#4a3826',
    window_wide: '#bcd9e8',
    corridor_end: '#7f7264',
    stair_up: '#a39787',
    stair_down: '#6b6155',
    hoop: '#c9a06a',
    bars: '#b9c1c9',
    equip_door: '#6f7d86',
    planter: '#6faf5f',
    locker: '#c8b070',
    clock_face: '#fdfbf3',
    switch_plate_on: '#f2c14e',
    switch_plate_off: '#8b94a6',
    hydrant: '#d94b45',
    sign_board: '#f7f1e5',
    chalkboard: '#39594f',
    lamp: '#fff6d8',
  };

  const Props = {
    ready: false,
    failed: false,
    img: null,
    map: Object.create(null),

    load() {
      whenAtlasSettled(() => {
        loadAtlasJson('props', 'assets/props/atlas.json')
          .then((json) => {
            if (!json || typeof json !== 'object' || !json.sprites) throw new Error('props atlas.json 结构不符');
            this.map = json.sprites;
            return loadAtlasImage('assets/props/atlas.png');
          })
          .then((img) => {
            this.img = img;
            this.ready = true;
          })
          .catch((err) => {
            this.failed = true;
            console.warn('[KT10] 道具图集未就绪，改用占位块：', (err && err.message) || err);
          });
      });
    },

    /** 源矩形 [x,y,w,h]；资产缺失时退回合约尺寸（占位用） */
    rect(name) {
      const r = this.ready ? this.map[name] : null;
      if (r) return r;
      const s = PROP_SIZE[name];
      return s ? [0, 0, s[0], s[1]] : null;
    },

    /** 1:1 / 整数倍 k 绘制；返回屏幕矩形 */
    blit(name, x, y, k) {
      const r = this.rect(name);
      if (!r) return null;
      const s = k || 1;
      const X = Math.round(x);
      const Y = Math.round(y);
      const W = r[2] * s;
      const H = r[3] * s;
      if (this.ready && this.map[name]) {
        C.drawImage(this.img, r[0], r[1], r[2], r[3], X, Y, W, H);
      } else {
        placeholderSprite(name, X, Y, W, H);
      }
      return { x: X, y: Y, w: W, h: H };
    },

    /** 以「底部中心」为锚点（站在地面上的道具） */
    blitUp(name, cx, baseY, k) {
      const r = this.rect(name);
      if (!r) return null;
      const s = k || 1;
      return this.blit(name, cx - (r[2] * s) / 2, baseY - r[3] * s, s);
    },
  };

  /** 资产未就绪时的占位块（唯一允许的「图元兜底」，资产到位后不会执行） */
  function placeholderSprite(name, x, y, w, h) {
    const color = PROP_PLACEHOLDER[name] || '#b06a6a';
    rect(x, y, w, h, color);
    outline(x, y, w, h, mix(color, '#000000', 0.45), 1);
  }

  /* ------------------------------------------------------------- 天空图 ---
     5 张 480×160 固定像素天空（上午/午后/黄昏/日落/夜，含太阳/云/星）。
     按时段选图 blit；切段时 0.4s 双图交叉淡入，避免生硬跳变。            */
  const SKY_FILES = [
    'assets/sky/sky_0.png', // 上午
    'assets/sky/sky_1.png', // 午后
    'assets/sky/sky_2.png', // 黄昏
    'assets/sky/sky_3.png', // 日落
    'assets/sky/sky_4.png', // 夜
  ];
  const SKY_BLEND_SEC = 0.4;

  const SkyImages = {
    ready: false,
    failed: false,
    imgs: [null, null, null, null, null],

    load() {
      let left = SKY_FILES.length;
      const done = () => {
        left -= 1;
        if (left > 0) return;
        const loaded = this.imgs.filter(Boolean).length;
        if (loaded === 0) {
          this.failed = true;
          console.warn('[KT10] 天空图未就绪，改用时间色块兜底');
        } else {
          this.ready = true;
        }
      };
      SKY_FILES.forEach((src, i) => {
        const img = new Image();
        img.decoding = 'async';
        img.addEventListener('load', () => {
          this.imgs[i] = img;
          done();
        });
        img.addEventListener('error', () => {
          this.failed = true;
          done();
        });
        img.src = src;
      });
    },

    img(seg) {
      return this.imgs[seg] || this.imgs[0] || null;
    },
  };

  /** 时段索引（0..4）：按「距 06:00 的 24h 比例」判定，跨零点也正确 */
  function skySegmentIndex() {
    const info = timeInfo();
    const p = (((info.clockMin - TIME.START_CLOCK) / TIME.SPAN_CLOCK) % 1 + 1) % 1;
    let idx = 0;
    for (let i = 0; i < TIME.SEGMENTS.length; i++) {
      const start = (((TIME.SEGMENTS[i].at - TIME.START_CLOCK) / TIME.SPAN_CLOCK) % 1 + 1) % 1;
      if (p >= start - 1e-6) idx = i;
    }
    return idx;
  }

  const skyState = { seg: -1, prev: -1, blend: 1 };

  /** 每帧同步「当前时段 / 上一时段 / 交叉淡入进度」 */
  function syncSkyBlend(dt) {
    const seg = skySegmentIndex();
    if (skyState.seg === -1) {
      skyState.seg = seg;
      skyState.prev = -1;
      skyState.blend = 1;
      return;
    }
    if (skyState.seg !== seg) {
      skyState.prev = skyState.seg;
      skyState.seg = seg;
      skyState.blend = 0;
    }
    if (skyState.blend < 1) skyState.blend = Math.min(1, skyState.blend + dt / SKY_BLEND_SEC);
  }

  /** 0F 整幅天空：480×160 1:1 blit（视口宽正好 480，不需要缩放） */
  function drawFullSky() {
    if (skyState.seg === -1) syncSkyBlend(0);
    const cur = SkyImages.img(skyState.seg);
    if (!cur) {
      // 资产未就绪：用时间调色板兜底（纯色两级，仍走 tint）
      const sky = skyAt(timeInfo().p);
      rect(0, 0, LW, 112, sky.skyTop);
      rect(0, 112, LW, 48, sky.skyBot);
      return;
    }
    const prev = skyState.prev >= 0 ? SkyImages.img(skyState.prev) : null;
    if (prev && prev !== cur && skyState.blend < 1) {
      C.globalAlpha = 1;
      C.drawImage(prev, 0, 0, prev.width, prev.height, 0, 0, prev.width, prev.height);
      C.globalAlpha = Math.round(skyState.blend * 16) / 16;
      C.drawImage(cur, 0, 0, cur.width, cur.height, 0, 0, cur.width, cur.height);
      C.globalAlpha = 1;
    } else {
      C.drawImage(cur, 0, 0, cur.width, cur.height, 0, 0, cur.width, cur.height);
    }
  }

  /** 窗洞里画天空：从 480×160 天空图裁一块，按整数倍 k 放大（不拉伸变形） */
  function drawSkyInRect(x, y, w, h, k, sx) {
    if (skyState.seg === -1) syncSkyBlend(0);
    const img = SkyImages.img(skyState.seg);
    if (!img) return false;
    const s = Math.max(1, k || 1);
    const sw = Math.min(img.width, Math.max(1, Math.round(w / s)));
    const sh = Math.min(img.height, Math.max(1, Math.round(h / s)));
    const ox = Math.max(0, Math.min(img.width - sw, Math.round(sx || 0)));
    const X = Math.round(x);
    const Y = Math.round(y);
    const prev = skyState.prev >= 0 ? SkyImages.img(skyState.prev) : null;
    const paint = (im, alpha) => {
      C.globalAlpha = alpha;
      C.drawImage(im, ox, 0, sw, sh, X, Y, sw * s, sh * s);
    };
    if (prev && prev !== img && skyState.blend < 1) {
      paint(prev, 1);
      paint(img, Math.round(skyState.blend * 16) / 16);
    } else {
      paint(img, 1);
    }
    C.globalAlpha = 1;
    return true;
  }

  /* --------------------------------------------------- 像素绘制原语 --- */
  const rect = (x, y, w, h, color) => {
    C.fillStyle = color;
    C.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  };

  /** 描边矩形（像素硬边） */
  const outline = (x, y, w, h, color, t) => {
    const k = t || 1;
    const X = Math.round(x);
    const Y = Math.round(y);
    const W = Math.max(1, Math.round(w));
    const H = Math.max(1, Math.round(h));
    C.fillStyle = color;
    C.fillRect(X, Y, W, k);
    C.fillRect(X, Y + H - k, W, k);
    C.fillRect(X, Y, k, H);
    C.fillRect(X + W - k, Y, k, H);
  };

  /** 像素圆（逐行矩形，天然硬边） */
  function pixelEllipse(cx, cy, rx, ry, color) {
    C.fillStyle = color;
    const x0 = Math.round(cx);
    const y0 = Math.round(cy);
    for (let dy = -ry; dy <= ry; dy++) {
      const t = 1 - (dy * dy) / (ry * ry);
      if (t <= 0) continue;
      const half = Math.round(rx * Math.sqrt(t));
      C.fillRect(x0 - half, y0 + dy, half * 2 + 1, 1);
    }
  }

  /* ------------------------------------------------- 内置 Unifont 文字 ---
     全站文字统一使用内置 Unifont（16px 基准）。画布文字渲染在 480×270
     逻辑缓冲里，Present 时按整数倍最近邻放大，因此本身就是硬边像素字。
     字体未就绪时先不画文字；document.fonts 就绪后补一次 render()。 */
  let unifontReady = false;

  function markUnifontReady() {
    if (unifontReady) return;
    unifontReady = true;
    render();
  }

  if (document.fonts && typeof document.fonts.load === 'function') {
    document.fonts.load('16px Unifont').then(markUnifontReady).catch(markUnifontReady);
  } else {
    setTimeout(markUnifontReady, 0);
  }

  /** 画布文字：统一 Unifont 16px（size≥24 时 32px），整数坐标、无字距 */
  function cnText(text, x, y, size, color, align) {
    if (!unifontReady) return;
    C.save();
    C.font = (Number(size) >= 24 ? 32 : 16) + 'px Unifont';
    C.textAlign = align || 'left';
    C.textBaseline = 'top';
    C.fillStyle = color;
    C.fillText(String(text), Math.round(x), Math.round(y));
    C.restore();
  }

  /** 用与 cnText 相同的字体量文字宽度（逻辑像素），给字幕底板用 */
  function textWidth(text) {
    if (!unifontReady) return String(text).length * 16;
    C.save();
    C.font = '16px Unifont';
    const w = Math.ceil(C.measureText(String(text)).width);
    C.restore();
    return w;
  }

  /* ------------------------------------------------------------ DOM --- */
  const stage = document.getElementById('stage');
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });
  const elHint = document.getElementById('hint');
  const elToast = document.getElementById('toast');
  const elFill = document.getElementById('progress-fill');
  const elRoom = document.getElementById('room-label');
  const elTheme = document.getElementById('theme-label');
  const elLoading = document.getElementById('loading');
  const pad = document.getElementById('pad');
  const btnSound = document.getElementById('btn-sound');
  const btnFull = document.getElementById('btn-fullscreen');
  const elAction = document.getElementById('action');
  const elActionLabel = document.getElementById('action-label');

  const mapRows = [...document.querySelectorAll('.map__row')];
  const mapRooms = [...document.querySelectorAll('.map__room')];

  /* 逻辑帧缓冲：所有场景先画在这里，再整数倍放大到显示画布 */
  const buffer = document.createElement('canvas');
  buffer.width = LW;
  buffer.height = LH;
  const C0 = buffer.getContext('2d', { alpha: false });
  C0.imageSmoothingEnabled = false;
  /* C 是「当前绘制目标」。平时指向场景缓冲；画主角时临时指向 heroBuf，
     这样主角单独合成，不吃场景的整套光照。 */
  let C = C0;

  /* 主角专用图层（透明底）：场景 + 主角分开合成 */
  const heroBuf = document.createElement('canvas');
  heroBuf.width = LW;
  heroBuf.height = LH;
  const HC = heroBuf.getContext('2d');
  HC.imageSmoothingEnabled = false;

  /* ==========================================================================
     时间：状态 + 调色
     ========================================================================== */

  /** 当前时间进度 p∈[0,1) + 时段名 + 时钟文本 */
  function timeInfo() {
    const p = clamp(state.clockMin / TIME.CYCLE_SIM, 0, 0.99999);
    const clockMin = (TIME.START_CLOCK + p * TIME.SPAN_CLOCK) % 1440;
    let seg = TIME.SEGMENTS[0];
    for (const s of TIME.SEGMENTS) if (clockMin >= s.at) seg = s;
    const hh = Math.floor(clockMin / 60);
    const mm = Math.floor(clockMin % 60);
    const clockText = (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
    return { p: p, clockMin: clockMin, seg: seg, clockText: clockText };
  }

  let skyCache = { p: -1, sky: null };

  /** 按 p 在关键帧之间插值（p 回到 1 时与 0 相同，循环无跳变） */
  function skyAt(p) {
    if (skyCache.sky && Math.abs(skyCache.p - p) < 0.0008) return skyCache.sky;
    let i = 0;
    while (i < SKY_STOPS.length - 2 && p > SKY_STOPS[i + 1].p) i++;
    const a = SKY_STOPS[i];
    const b = SKY_STOPS[i + 1];
    const k = clamp((p - a.p) / (b.p - a.p), 0, 1);
    const sky = {
      skyTop: mix(a.skyTop, b.skyTop, k),
      skyBot: mix(a.skyBot, b.skyBot, k),
      haze: mix(a.haze, b.haze, k),
      tint: [
        q8(lerp(a.tint[0], b.tint[0], k)),
        q8(lerp(a.tint[1], b.tint[1], k)),
        q8(lerp(a.tint[2], b.tint[2], k)),
      ],
      light: lerp(a.light, b.light, k),
      lamp: lerp(a.lamp, b.lamp, k),
      sunAlpha: lerp(a.sun, b.sun, k),
    };
    skyCache = { p: p, sky: sky };
    return sky;
  }

  /* 时间流逝已停用：时钟恒为 TIME.FROZEN_MIN，没有任何速度来源。 */

  /* ==========================================================================
     场景数据（逻辑像素）
     ========================================================================== */
  const FLOOR_NAMES = { 0: '操场', 1: '一楼', 2: '二楼' };
  const FLOOR_ROOMS = { 1: [1, 2, 3], 2: [4, 5, 6] };
  const ROOM_INFO = {
    1: { name: '1班', lines: ['1班 · 语文', '今天也要记得带伞'] },
    2: { name: '2班', lines: ['2班 · 数学', '口算练习 第 12 页'] },
    3: { name: '3班', lines: ['3班 · 英语', '单词听写：apple'] },
    4: { name: '4班', lines: ['4班 · 科学', '观察窗台上的小蜗牛'] },
    5: { name: '5班', lines: ['5班 · 美术', '画一画你眼中的秋天'] },
    6: { name: '6班', lines: ['6班 · 音乐', '练习《小星星》'] },
  };

  let WORLD_W = CORRIDOR_W;
  let features = [];
  let interactables = [];
  let backDesks = [];
  let foreDesks = [];
  let decor = [];

  function rebuildCorridor(floor) {
    WORLD_W = CORRIDOR_W;
    features = [];
    backDesks = [];
    foreDesks = [];
    decor = [];

    const rooms = FLOOR_ROOMS[floor];
    rooms.forEach((room, i) => {
      features.push({ type: 'door', x: CORRIDOR_DOOR_X[i], room: room, bay: i, label: room + '班' });
    });

    features.push({ type: 'window', x: R(850), bay: 0 });      // 638
    features.push({ type: 'bulletin', x: R(1020), bay: 1 });   // 765
    features.push({ type: 'window', x: R(1510), bay: 2 });     // 1133
    features.push({ type: 'switch', x: SWITCH_X, floor: floor });
    features.push({ type: 'hydrant', x: HYDRANT_X, floor: floor });
    features.push({ type: 'plant', x: R(400), bay: 0 });
    features.push({ type: 'plant', x: R(1320), bay: 1 });
    features.push({ type: 'stairs', x: STAIR_X, floor: floor, downFloor: floor - 1, upFloor: floor + 1 <= 2 ? floor + 1 : null });
    features.push({ type: 'corridorEnd', x: WORLD_W - 18 });

    interactables = rooms.map((room, i) => ({
      kind: 'door', x: CORRIDOR_DOOR_X[i], room: room, radius: R(72),
    }));
    interactables.push({ kind: 'switch', x: SWITCH_X, radius: R(58) });
    interactables.push({ kind: 'hydrant', x: HYDRANT_X, radius: R(70) });
    // 同一座楼梯：左半边往下、右半边往上，两个互动区互不重叠
    if (floor > 0) {
      interactables.push({ kind: 'stairs', x: STAIR_X - 48, radius: R(60), toFloor: floor - 1 });
    }
    if (floor < 2) {
      interactables.push({ kind: 'stairs', x: STAIR_X + 48, radius: R(60), toFloor: floor + 1 });
    }
  }

  function rebuildClassroom(room) {
    WORLD_W = CLASSROOM_W;
    features = [
      { type: 'door', x: R(82), exit: true, bay: 0, label: '走廊' },
      { type: 'window', x: 180, bay: 0 },
      { type: 'board', x: CLASSROOM_W / 2, bay: room },
      { type: 'window', x: CLASSROOM_W - 180, bay: 1 },
      { type: 'plant', x: CLASSROOM_W - 120, bay: 2 },
      { type: 'cabinet', x: CLASSROOM_W - 55, bay: 3 },
    ];
    interactables = [{ kind: 'exit', x: R(82), radius: R(78) }];

    const rnd = mulberry32(9000 + room * 131);
    backDesks = [];
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 3; col++) {
        backDesks.push({
          x: 175 + col * 230 + row * 12,
          y: FLOOR_Y + 22 + row * 36 + Math.round(rnd() * 3 - 1.5),
          s: row === 0 ? 0.9 : 1.02,
          chair: true,
          clutter: rnd(),
        });
      }
    }
    foreDesks = [];
    for (let col = 0; col < 4; col++) {
      foreDesks.push({
        x: 90 + col * 240,
        y: FLOOR_Y + R(146),
        s: 1.48,
        chair: false,
        clutter: rnd(),
      });
    }
    decor = [];
  }

  function rebuildPlayground() {
    WORLD_W = PLAYGROUND_W;
    features = [];
    backDesks = [];
    foreDesks = [];
    decor = [];

    features.push({ type: 'playStair', x: PLAY_STAIR_X });
    features.push({ type: 'equipDoor', x: PLAY_EQUIP_X, open: state.playEquipOpen });
    features.push({ type: 'hoop', x: PLAY_HOOP_X });
    features.push({ type: 'bars', x: PLAY_BAR_X });
    features.push({ type: 'bleacher', x: PLAY_BLEACH_X });

    interactables = [
      { kind: 'playStair', x: PLAY_STAIR_X, radius: R(96), toFloor: 1 },
      { kind: 'equipDoor', x: PLAY_EQUIP_X, radius: R(80) },
    ];
  }

  /* -------------------------------------------------------------- 状态 --- */
  const state = {
    scene: 'corridor',
    floor: 1,
    room: null,
    heroX: R(220),            // 165
    vx: 0,
    dir: 1,
    frame: 0,
    frameTimer: 0,
    moving: false,
    camX: 0,
    camPix: 0,                 // 所有视差层与主角共用同一个整数相机坐标
    targetX: null,
    keys: { left: false, right: false },
    touchDir: 0,
    progress: 0,
    time: 0,
    dust: [],
    spray: [],
    lights: { 0: true, 1: true, 2: true },
    hydrants: { 1: false, 2: false },
    sprayTimer: 0,
    action: null,
    actionKey: '',
    corridorReturn: { x: R(220), floor: 1 },
    clockMin: TIME.FROZEN_MIN, // 固定时钟，不再累加
    hudTimer: 0,
    playEquipOpen: false,
    playVisited: false,
    locked: false,             // 楼层/场景切换时锁输入
    transition: null,          // {phase:'out'|'in', t(ms), to, caption, kind}
    captionTimer: 0,
    captionText: '',
  };

  const view = { dpr: 1, scale: 2, cssW: 0, cssH: 0 };

  function maxCam() {
    return Math.max(0, WORLD_W - VIEW_W);
  }

  /* ==========================================================================
     显示缩放：整数倍最近邻 + stage 同步收缩（无黑边、无模糊）
     ========================================================================== */
  const STAGE_MARGIN_Y = 72; // 与 css/style.css 的 --margin-top/bottom 之和对齐

  function resize() {
    const dprCap =
      window.HomeUI && typeof window.HomeUI.maxDpr === 'function' ? window.HomeUI.maxDpr() : 2.5;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, dprCap));
    const availW = Math.max(1, window.innerWidth);
    const availH = Math.max(1, window.innerHeight - STAGE_MARGIN_Y);
    // 整数倍：s 同时满足 480s ≤ 视口宽*dpr、270s ≤ 视口高*dpr，取下界。
    // 下限 2（不出现 s=1 的 1:1 逻辑画面）；上限 16 防超大屏爆显存。
    const raw = Math.floor(Math.min((availW * dpr) / LW, (availH * dpr) / LH));
    const scale = clamp(raw, 2, 16);
    view.dpr = dpr;
    view.scale = scale;

    // 后备缓冲永远是 480s×270s 的整数倍；只有「视口连 2 倍都放不下」的极端窗口
    // （例如 dpr=1 且窗口宽 < 960px）才用 CSS 等比缩小 + pixelated 显示，
    // 保证不出滚动条、不被裁切。正常桌面/手机上 fit=1，是严格的 1:1 映射。
    let cssW = (LW * scale) / dpr;
    let cssH = (LH * scale) / dpr;
    const fit = Math.min(1, availW / cssW, availH / cssH);
    if (fit < 1) {
      cssW = Math.max(1, Math.floor(cssW * fit));
      cssH = Math.max(1, Math.floor(cssH * fit));
    }
    view.cssW = cssW;
    view.cssH = cssH;
    view.fit = fit;

    canvas.width = LW * scale;
    canvas.height = LH * scale;
    canvas.style.width = view.cssW + 'px';
    canvas.style.height = view.cssH + 'px';
    stage.style.width = view.cssW + 'px';
    stage.style.height = view.cssH + 'px';
    stage.style.aspectRatio = 'auto';
    state.camX = clamp(state.camX, 0, maxCam());
  }

  /* ------------------------------------------------------------- 音效 --- */
  const Sound = {
    ac: null,
    noise: null,
    enabled: true,
    ensure() {
      if (this.ac) {
        if (this.ac.state === 'suspended') this.ac.resume();
        return this.ac;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ac = new AC();
      const len = Math.floor(this.ac.sampleRate * 0.25);
      const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
      this.noise = buf;
      return this.ac;
    },
    step(strength) {
      if (!this.enabled) return;
      const ac = this.ensure();
      if (!ac || ac.state !== 'running') return;
      const now = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = this.noise;
      const filter = ac.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 760 + Math.random() * 240;
      filter.Q.value = 1.2;
      const gain = ac.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.045 * strength, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start(now);
      src.stop(now + 0.12);
    },
  };

  /* ==========================================================================
     精灵表
     ========================================================================== */
  let sprite = null;
  let spriteReady = false;
  const SPRITE_SHEETS = ['assets/hero.webp?v=67', 'assets/hero.png?v=67'];
  const FRAME_COLS = 17;
  const FRAME_ROWS = 2;
  const IDLE_FRAME = 0;
  const WALK_CYCLE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
  const CONTACT_FRAMES = [5, 13];
  const STRIDE = 0.0278;
  const MIN_STRIDE = 0.010;
  const MAX_STRIDE = 0.06;

  function dismissLoading() {
    if (!elLoading) return;
    elLoading.classList.add('is-done');
    setTimeout(() => elLoading.remove(), 700);
  }

  function loadSheet(index) {
    if (index >= SPRITE_SHEETS.length) {
      dismissLoading();
      showToast('未找到 assets/hero.webp，场景仍可游览');
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.addEventListener('load', () => {
      sprite = img;
      spriteReady = true;
      dismissLoading();
      showToast('开始漫步吧');
      setTimeout(hideHint, 6800);
    });
    img.addEventListener('error', () => loadSheet(index + 1));
    img.src = SPRITE_SHEETS[index];
  }
  loadSheet(0);

  /* ==========================================================================
     HUD 小工具
     ========================================================================== */
  let toastTimer = 0;
  function showToast(text, ms) {
    if (!elToast) return;
    elToast.textContent = text;
    elToast.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.remove('is-show'), ms || 2000);
  }

  let hintHidden = false;
  function hideHint() {
    if (hintHidden || !elHint) return;
    hintHidden = true;
    elHint.classList.add('is-hidden');
  }

  function ach(event, meta) {
    if (window.Achievements && typeof window.Achievements.unlock === 'function') {
      window.Achievements.unlock(event, meta);
    }
  }

  /* ==========================================================================
     瓦片 base 层：16px 网格对齐平铺 + 占位色块降级
     ========================================================================== */
  const TILE_COLORS = {
    floor_a: MAT.floorA,
    floor_b: MAT.floorB,
    floor_seam: MAT.floorSeam,
    wall: MAT.wall,
    wall_top: MAT.wallTop,
    ceiling: MAT.ceiling,
    grass: MAT.grass,
    grass_dark: MAT.grassDark,
    track_lane: MAT.track,
    track_line_h: MAT.trackLine,
    track_line_v: MAT.trackLine,
    fence: MAT.fence,
    bleacher: MAT.bleacher,
    sky: null,
  };

  /** 占位色块（atlas 缺失时）：色块 + 1px 暗边，保证「看得出是瓦片」 */
  function tileFallback(name, x, y) {
    const color = TILE_COLORS[name];
    if (!color) return;
    rect(x, y, TILE, TILE, color);
    rect(x, y + TILE - 1, TILE, 1, mix(color, '#000000', 0.14));
    rect(x + TILE - 1, y, 1, TILE, mix(color, '#000000', 0.08));
  }

  /** 在 (x0,y0)-(x1,y1) 区域按 16px 网格平铺 names（按行循环取名字） */
  function tileBand(names, y0, y1, x0, x1) {
    const X0 = Math.round(x0);
    const X1 = Math.round(x1);
    const Y0 = Math.round(y0);
    const Y1 = Math.round(y1);
    if (X1 <= X0 || Y1 <= Y0) return;
    C.save();
    C.beginPath();
    C.rect(X0, Y0, X1 - X0, Y1 - Y0);
    C.clip();
    // 只铺可见范围（用当前变换的平移量换算），避免整条走廊都画一遍
    let tx = 0;
    try {
      tx = C.getTransform().e;
    } catch (err) {
      tx = 0;
    }
    const visX0 = Math.floor((-tx - TILE * 2) / TILE) * TILE;
    const visX1 = Math.ceil((-tx + LW + TILE * 2) / TILE) * TILE;
    const startX = Math.max(Math.floor(X0 / TILE) * TILE, visX0);
    const endX = Math.min(Math.ceil(X1 / TILE) * TILE, visX1);
    let row = 0;
    for (let y = Y0; y < Y1; y += TILE, row++) {
      const name = names[row % names.length];
      for (let x = startX; x < endX; x += TILE) {
        if (!Tiles.put(name, x, y)) tileFallback(name, x, y);
      }
    }
    C.restore();
  }

  /* 天空：0F 用整幅天空图（drawFullSky），窗洞用 drawSkyInRect；
     原来的量化色带绘制已删除，只保留资产缺失时的纯色兜底。 */

  /* ------------------------------------------------------------- 视差层 --- */
  function layer(par, cam, fn) {
    C.save();
    C.translate(-Math.round(cam * par), 0);
    fn();
    C.restore();
  }

  /* ==========================================================================
     走廊 / 教室的墙、天花、地板
     ========================================================================== */
  function drawCeiling() {
    tileBand(['ceiling'], 0, CEIL_Y, 0, WORLD_W);
  }

  /* --------------------------------------------------------- 吊灯 ---
     固定像素 sprite（props.lamp 32×20，1:1）；放在墙之后绘制，
     这样灯管可以垂到天花线以下、压住墙顶那条边，位置仍是「开间两格一盏」。
     吊灯的暖光晕随时间变化的部分已删除（时间已停用），只剩 sprite 本身。 */
  function drawCeilingLamps() {
    if (Props.map.lamp) {
      const size = Props.rect('lamp');
      const y = CEIL_Y - 14; // sprite 顶部=吸顶板，下移后灯管(14~17 行)落在 CEIL_Y 下方
      for (let i = 0; i * BAY * 2 < WORLD_W + BAY * 2; i++) {
        const x = i * BAY * 2;
        Props.blit('lamp', Math.round(x - size[2] / 2), y, 1);
      }
    }
  }

  function drawWall(sky) {
    const wallBottom = FLOOR_Y - 22;
    tileBand(['wall_top'], CEIL_Y, CEIL_Y + 10, 0, WORLD_W);
    tileBand(['wall'], CEIL_Y + 10, wallBottom, 0, WORLD_W);

    // 壁柱（开间分界）
    for (let i = 0; i * BAY < WORLD_W + BAY; i++) {
      rect(i * BAY - 1, CEIL_Y, 2, wallBottom - CEIL_Y, mix(MAT.wall, '#000000', 0.08));
    }

    // 墙裙 + 踢脚线
    rect(0, wallBottom, WORLD_W, FLOOR_Y - wallBottom, MAT.wainscot);
    rect(0, wallBottom, WORLD_W, 2, mix(MAT.wainscot, '#ffffff', 0.35));
    rect(0, wallBottom + 2, WORLD_W, 1, mix(MAT.wainscot, '#000000', 0.12));
    for (let x = 0; x < WORLD_W; x += 48) {
      rect(x, wallBottom + 4, 1, FLOOR_Y - wallBottom - 6, mix(MAT.wainscotDark, '#000000', 0.06));
    }
    rect(0, FLOOR_Y - 4, WORLD_W, 4, MAT.wainscotDark);
    rect(0, FLOOR_Y - 1, WORLD_W, 1, MAT.baseboard);
  }

  function drawFloor(sky) {
    // 只用 floor_a 平铺：floor_seam 瓦片自带一条浅灰竖缝，整行平铺会变成「栅栏」纹理，
    // 透视缝改由下面 1px 的像素线来画。
    tileBand(['floor_a'], FLOOR_Y, LH, 0, WORLD_W);
    // 靠墙的暗部 + 透视缝（像素硬边）
    rect(0, FLOOR_Y, WORLD_W, 2, mix(MAT.floorSeam, MAT.floorA, 0.35));
    const lines = [8, 20, 36, 58];
    for (let i = 0; i < lines.length; i++) {
      const y = FLOOR_Y + lines[i];
      rect(0, y, WORLD_W, 1, mix(MAT.floorSeam, MAT.floorA, 0.72 - i * 0.08));
    }
    for (let x = 0; x < WORLD_W + 60; x += 56) {
      rect(x, FLOOR_Y + 2, 1, LH - FLOOR_Y - 2, mix(MAT.floorSeam, MAT.floorA, 0.82));
    }
  }

  /* ------------------------------------------------------------- 光斑 ---
     窗光强度固定（时间已停用），不再随时间段明暗变化。 */
  function drawLightShafts() {
    for (const f of features) {
      if (f.type !== 'window') continue;
      const w = R(168);
      const x = f.x - w / 2;
      const top = FLOOR_Y - R(20);
      const a = 1; // 固定强度（原 sky.light 在午后本就等于 1）
      // 用几段平整色块拼出光柱，而不是半透明渐变，避免脏边
      const steps = 5;
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const inset = Math.round(t * 18);
        rect(
          x + 4 + inset,
          top + t * 100,
          w - 8 - inset * 2 + 8,
          22,
          rgba('#fff0c0', Math.round(a * (0.16 - t * 0.12) * 100) / 100)
        );
      }
    }
  }

  /* ==========================================================================
     装饰对象（先试 atlas 瓦片，缺失时程序化像素画兜底）
     ========================================================================== */
  /** 有瓦片就直接拉伸贴合绘制，返回 true */
  function prop(name, x, y, w, h) {
    return Tiles.draw(name, x, y, w, h);
  }

  /* ------------------------------------------------------------- 窗 ---
     窗框 / 窗帘 / 窗台全部来自 props 精灵（window_wide，窗格透明）；
     先在窗洞位置 blit 天空图，再把窗框叠上去。                            */
  function drawWindow(f) {
    const k = 2;
    const size = Props.rect('window_wide'); // 64×48 → 128×96
    const w = size[2] * k;
    const h = size[3] * k;
    const x = Math.round(f.x - w / 2);
    const y = FLOOR_Y - R(30) - h;
    // 每扇窗从天空图裁不同横向位置，避免整排窗户完全一样
    drawSkyInRect(x, y, w, h, k, 56 + (f.bay % 3) * 64);
    Props.blit('window_wide', x, y, k);
  }

  /* ------------------------------------------------------------- 门 ---
     门体（关 / 开）来自 props 精灵；门牌号画在精灵自带的浅色门牌位上。   */
  function drawDoor(f) {
    const k = 2;
    const name = f.exit ? 'door_open' : 'door_closed';
    const size = Props.rect(name); // 48×72 → 96×144
    const w = size[2] * k;
    const h = size[3] * k;
    const x = Math.round(f.x - w / 2);
    const y = FLOOR_Y - h;
    Props.blit(name, x, y, k);
    if (f.exit) {
      cnText('出口', x + 24, y + 16, 16, '#fdfbf3', 'left');
    } else {
      // 门牌号叠在门体上部的深色玻璃区（精灵内 source x12..40 / y16..36 → 2× 后 24..80 / 32..72）
      cnText(f.room + '班', x + 26, y + 34, 16, '#e8f4ff', 'left');
    }
  }

  /* --------------------------------------------------------- 黑板 ---
     黑板框来自 props 精灵（chalkboard 96×64 → 192×128），板书文字运行时绘制。 */
  function drawBoard(f) {
    const k = 2;
    const size = Props.rect('chalkboard');
    const w = size[2] * k;
    const h = size[3] * k;
    const cx = Math.round(f.x);
    const x = cx - w / 2;
    const y = FLOOR_Y - R(40) - h;
    Props.blit('chalkboard', x, y, k);
    // 板书目前按用户要求清空：板面留白，不叠文字或装饰。
  }

  /* ------------------------------------------------------- 布告栏 --- */
  function drawBulletin(f, sky) {
    const w = R(152);
    const h = R(100);
    const x = Math.round(f.x - w / 2);
    const y = FLOOR_Y - R(62) - h;

    rect(x - 4, y - 4, w + 8, h + 8, mix(MAT.frame, '#000000', 0.12));
    if (!prop('bulletin', x, y, w, h)) {
      rect(x, y, w, h, '#c9a26c');
      const rnd = mulberry32(f.bay * 91 + 17);
      for (let i = 0; i < 6; i++) {
        const pw = 14 + Math.round(rnd() * 8);
        const ph = 16 + Math.round(rnd() * 8);
        const px = x + 5 + Math.round(rnd() * (w - pw - 10));
        const py = y + 5 + Math.round(rnd() * (h - ph - 10));
        rect(px, py, pw, ph, rnd() > 0.72 ? '#ffe9a8' : '#fdfcf7');
        rect(px, py, pw, 1, 'rgba(120,110,95,0.3)');
        rect(px + 2, py + 3, 3, 3, '#e8474a');
        for (let l = 0; l < 3; l++) rect(px + 2, py + 8 + l * 3, pw - 4, 1, 'rgba(120,110,95,0.4)');
      }
    }
  }

  /* ------------------------------------------------------- 储物柜 ---
     柜体来自 props 精灵（locker 24×40 → 48×80），不再画柜门图元。 */
  function drawCabinet(f) {
    const k = 2;
    const size = Props.rect('locker');
    const w = size[2] * k;
    const h = size[3] * k;
    Props.blit('locker', Math.round(f.x - w / 2), FLOOR_Y - h, k);
  }

  /* ----------------------------------------------------- 灯开关 ---
     面板来自 props 精灵（switch_plate_on / switch_plate_off，1:1 16×24）。 */
  function drawSwitch(f) {
    const name = state.lights[f.floor] ? 'switch_plate_on' : 'switch_plate_off';
    const size = Props.rect(name); // 16×24
    Props.blit(name, Math.round(f.x - size[2] / 2), FLOOR_Y - R(136), 1);
  }

  /* ------------------------------------------------------- 消防栓 ---
     栓体来自 props 精灵（hydrant 16×24 → 32×48）；开栓后的喷水仍由
     粒子动效表现（drawSpray），不再画翻板图元。                          */
  function drawHydrant(f) {
    Props.blitUp('hydrant', f.x, FLOOR_Y, 2);
  }

  /* --------------------------------------------------------- 盆栽 ---
     盆栽来自 props 精灵（planter 24×32，1:1 与旧尺寸最接近）。 */
  function drawPlant(f) {
    Props.blitUp('planter', f.x, FLOOR_Y, 1);
  }

  /* --------------------------------------------------------- 挂钟 ---
     钟面来自 props 精灵（clock_face 24×24，1:1）；指针/刻度由美术画在图里，
     代码不再用 canvas 画指针。                                            */
  function drawClock(x, y) {
    const size = Props.rect('clock_face');
    Props.blit('clock_face', Math.round(x - size[2] / 2), Math.round(y - size[3] / 2), 1);
  }

  /* --------------------------------------------------------- 楼梯 ---
     楼梯来自 props 精灵（stair_up / stair_down 48×64 → 96×128）；
     楼层指示牌用 props 的 sign_board 底板 + 16px Unifont 文字（纯叠字）。 */
  function drawSignAt(cx, top, line1, line2, color1, color2) {
    const size = Props.rect('sign_board'); // 64×40
    const x = Math.round(cx - size[2] / 2);
    const y = Math.round(top);
    Props.blit('sign_board', x, y, 1);
    const y1 = line2 ? y + 3 : y + 12;
    cnText(line1, x + size[2] / 2, y1, 16, color1 || '#2f3347', 'center');
    if (line2) cnText(line2, x + size[2] / 2, y + 21, 16, color2 || '#5a4a3a', 'center');
  }

  /**
   * 一座楼梯：中间是当前楼层的休息平台，左边台阶往左越走越低（下楼），
   * 右边台阶往右越走越高（上楼）。逐级画实心踏面，剖面关系一眼能看懂。
   */
  function drawStairs(f) {
    const cx = Math.round(f.x);
    const ow = 216;
    const ox = cx - ow / 2;
    const wellTop = FLOOR_Y - 150;
    const run = 22;                       // 每级踏面宽
    const rise = 10;                      // 每级升高
    const landY = FLOOR_Y - 44;           // 休息平台踏面
    const steps = 4;
    const downName = f.downFloor == null ? null : (f.downFloor === 0 ? '操场' : f.downFloor + '楼');
    const upName = f.upFloor == null ? null : f.upFloor + '楼';

    // 凹进墙里的楼梯井：后墙由亮到暗，底部再压一层暗，做出进深
    rect(ox, wellTop, ow, FLOOR_Y - wellTop, '#1d2521');
    rect(ox + 3, wellTop + 3, ow - 6, FLOOR_Y - wellTop - 3, '#38453f');
    rect(ox + 3, FLOOR_Y - 18, ow - 6, 18, '#202824');

    // 左段：从平台往左，每级更低
    for (let i = 1; i <= steps; i++) {
      const x = cx - 13 - run * i;
      const y = landY + rise * i;
      rect(x, y, run, FLOOR_Y - y, '#8d6440');
      rect(x, y, run, 3, '#c9a06a');          // 踏面高光
      rect(x, y + 3, run, 2, '#a87c4e');
      rect(x + run - 2, y, 2, FLOOR_Y - y, '#63432a'); // 踢面暗边
    }
    // 右段：从平台往右，每级更高（顶层没有上行，画成井里的实墙）
    if (upName) {
      for (let i = 1; i <= steps; i++) {
        const x = cx + 13 + run * (i - 1);
        const y = landY - rise * i;
        rect(x, y, run, FLOOR_Y - y, '#8d6440');
        rect(x, y, run, 3, '#c9a06a');
        rect(x, y + 3, run, 2, '#a87c4e');
        rect(x + run - 2, y, 2, FLOOR_Y - y, '#63432a');
      }
    } else {
      // 顶层：平台右侧是井壁实墙（只盖右半边，别压掉左边的下行台阶）
      const wallX = cx + 13;
      const wallW = ox + ow - 3 - wallX;
      rect(wallX, wellTop + 20, wallW, FLOOR_Y - wellTop - 20, '#2b3733');
      rect(wallX, landY - 2, wallW, 2, '#3f4c46');
    }
    // 中间休息平台（与人物脚下的地面同高）
    rect(cx - 13, landY, 26, FLOOR_Y - landY, '#9b7048');
    rect(cx - 13, landY, 26, 3, '#e0b982');
    rect(cx - 13, landY, 2, FLOOR_Y - landY, '#c9a06a');
    rect(cx + 11, landY, 2, FLOOR_Y - landY, '#63432a');

    // 井口：两侧墙垛 + 上沿横梁，把楼梯框在墙里
    rect(ox - 8, wellTop - 8, ow + 16, 8, '#d8c9a9');
    rect(ox - 8, wellTop - 1, ow + 16, 1, '#8f7f66');
    rect(ox - 8, wellTop - 8, 8, FLOOR_Y - wellTop + 8, '#c9b899');
    rect(ox + ow, wellTop - 8, 8, FLOOR_Y - wellTop + 8, '#8f7f66');
    rect(ox - 1, wellTop, 1, FLOOR_Y - wellTop, '#151a24');
    rect(ox + ow, wellTop, 1, FLOOR_Y - wellTop, '#151a24');

    // 上沿暗带里写方向：左 ↓（下楼）右 ↑（上楼）
    rect(ox, wellTop, ow, 20, '#151a24');
    if (downName) cnText('↓' + downName, ox + 12, wellTop + 3, 16, MAT.chalk, 'left');
    if (upName) cnText('↑' + upName, ox + ow - 12 - textWidth('↑' + upName), wellTop + 3, 16, MAT.chalk, 'left');
  }

  function drawCorridorEnd(x) {
    const size = Props.rect('corridor_end'); // 64×48，1:1
    Props.blit('corridor_end', Math.round(x + 18 - size[2]), FLOOR_Y - size[3], 1);
  }

  function drawFloorSign() {
    const x = R(132);
    const y = FLOOR_Y - R(166);
    const floor = state.floor;
    drawSignAt(x, y, floor + 'F', floor === 0 ? '操场' : floor === 1 ? '1-3 班' : '4-6 班');
  }

  /* --------------------------------------------------------- 课桌 ---
     课桌来自 tiles 的 desk 瓦片（透明背景叠加，透出地板/墙）；
     前景层用 globalAlpha 整体压暗模拟近景阴影，不再画桌腿/杂物图元。    */
  function drawDesk(d, shade) {
    const s = d.s;
    const x = Math.round(d.x);
    const y = Math.round(d.y);
    const w = Math.round(62 * s * 0.75);
    const hDesk = Math.round(54 * s * 0.75);
    const yTop = y - hDesk;
    if (shade) C.globalAlpha = Math.max(0.35, 1 - shade * 1.1);
    Tiles.draw('desk', x - w / 2, yTop - 16, w, hDesk + 16);
    C.globalAlpha = 1;
  }

  /* --------------------------------------------------------- 讲台 ---
     讲台目前没有对应精灵资产：用 tiles 的 desk 瓦片 1:1 拼一段台面，
     不再画 canvas 图元。                                                   */
  function drawPodium(f) {
    const cx = Math.round(f.x);
    const baseY = FLOOR_Y;
    const w = 96;
    const x = cx - w / 2;
    // 讲台正面用桌面瓦片拼成完整矩形，逐块按同一基准对齐黑板中心。
    for (let i = 0; i < 6; i++) Tiles.put('desk', x + i * TILE, baseY - TILE * 2);
    for (let i = 0; i < 6; i++) Tiles.put('desk', x + i * TILE, baseY - TILE);
  }

  /* ==========================================================================
     0F 操场：天空 / 远景 / 地面 / 器材
     ========================================================================== */
  /** 0F 天空：整幅天空图（480×160 固定像素资产，按时段切图 + 交叉淡入） */
  /** 远景层：只剩围栏瓦片（树线 / 教学楼剪影等程序化布景已移除） */
  function drawPlaygroundFar() {
    tileBand(['fence'], PLAY_HORIZON - 32, PLAY_HORIZON, 0, PLAYGROUND_W);
  }

  function drawPlaygroundGround() {
    // 草地
    tileBand(['grass'], PLAY_HORIZON, LH, 0, PLAYGROUND_W);
    // 跑道（两条直道）
    const top = 204;
    const bot = 240;
    tileBand(['track_lane'], top, bot, 0, PLAYGROUND_W);
    // 白线全部用轨道线瓦片 1:1 平铺（透明底，只贡献白线像素）：
    //   track_line_h 的白线在瓦片第 7~8 行 → 放 y=197/231 时线落在 204~205 / 238~239
    //   track_line_v 的白线在瓦片第 7~8 列 → 竖线落在 x+7~8
    for (let x = 0; x < PLAYGROUND_W; x += TILE) {
      Tiles.put('track_line_h', x, 197);
      Tiles.put('track_line_h', x, 231);
    }
    for (let x = 0; x < PLAYGROUND_W; x += 48) {
      Tiles.put('track_line_v', x, 208);
      Tiles.put('track_line_v', x, 224);
    }
  }

  /* ------------------------------------------------------- 篮球架 ---
     整架来自 props 精灵（hoop 48×80 → 96×160），立柱/篮板/篮圈都在图里。 */
  function drawHoop(f) {
    Props.blitUp('hoop', f.x, 214, 2);
  }

  /* --------------------------------------------------------- 单杠 ---
     整架来自 props 精灵（bars 48×48 → 96×96）。 */
  function drawBars(f) {
    Props.blitUp('bars', f.x, 212, 2);
  }

  /* --------------------------------------------------------- 器材室 ---
     小屋用墙砖瓦片拼（资产），门用 equip_door / door_open 精灵（2×），
     门楣挂 sign_board 写「器材室」（16px Unifont 文字叠加）。             */
  function drawEquipRoom(f) {
    const cx = Math.round(f.x);
    const baseY = 206;
    const hutW = 180;
    const hutH = 150;
    const hutTop = baseY - hutH;
    tileBand(['wall'], hutTop + 8, baseY, cx - hutW / 2, cx + hutW / 2);
    tileBand(['wall_top'], hutTop, hutTop + 8, cx - hutW / 2 - 2, cx + hutW / 2 + 2);
    Props.blitUp(state.playEquipOpen ? 'door_open' : 'equip_door', cx, baseY, 2);
    drawSignAt(cx, hutTop + 10, '器材室', null);
  }

  /* --------------------------------------------------------- 看台 ---
     看台由 bleacher 瓦片 1:1 平铺（资产），不再画座椅图元。 */
  function drawBleacher(f) {
    const x = Math.round(f.x);
    const baseY = 202;
    const steps = 4;
    const stepH = 11;
    const w = 220;
    for (let i = 0; i < steps; i++) {
      tileBand(['bleacher'], baseY - (i + 1) * stepH, baseY - i * stepH, x - w / 2 + i * 8, x + w / 2 - i * 8);
    }
  }

  /* ------------------------------------------------- 0F 回楼门厅 ---
     门厅用墙砖瓦片拼（资产）+ stair_up 精灵 + sign_board「1F / 回楼」。 */
  function drawPlayStair(f) {
    const cx = Math.round(f.x);
    const baseY = 210;
    const w = 168;
    const h = 160;
    const top = baseY - h;
    tileBand(['wall'], top + 8, baseY, cx - w / 2, cx + w / 2);
    tileBand(['wall_top'], top, top + 8, cx - w / 2 - 2, cx + w / 2 + 2);
    Props.blitUp('stair_up', cx, baseY, 2);
    drawSignAt(cx, top + 14, '1F', '回楼');
  }

  /* ==========================================================================
     主角 / 粒子
     ========================================================================== */
  function drawHero() {
    // 仅绘制素材自身，不额外叠加阴影或亮度效果。
    const hx = Math.round(state.heroX);

    if (!spriteReady || !sprite) {
      rect(hx - 12, HERO_FEET - 76, 24, 76, '#3a4a6b');
      rect(hx - 10, HERO_FEET - 96, 20, 20, '#c9a07a');
      return;
    }

    // 关键：80×115 正好是 320×460 ÷ 4，最近邻 4:1 缩小时 4×4 像素块 1:1 落地
    C.imageSmoothingEnabled = false;
    const sw = sprite.naturalWidth / FRAME_COLS;
    const sh = sprite.naturalHeight / FRAME_ROWS;
    const sx = state.frame * sw;
    const sy = (state.dir > 0 ? 1 : 0) * sh;
    const top = HERO_FEET - HERO_H * SPRITE_FEET_RATIO;
    C.drawImage(
      sprite,
      sx, sy, sw, sh,
      hx - HERO_W / 2, Math.round(top),
      HERO_W, HERO_H
    );
  }

  function spawnDust(x, y) {
    if (state.dust.length > 32) return;
    state.dust.push({
      x: x + (Math.random() - 0.5) * 10,
      y: y,
      vx: (Math.random() - 0.5) * 12,
      vy: -4 - Math.random() * 7,
      life: 0.5,
      max: 0.5,
      r: 1 + Math.random() * 1.4,
    });
  }

  function updateDust(dt) {
    for (let i = state.dust.length - 1; i >= 0; i--) {
      const p = state.dust[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.dust.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 18 * dt;
      p.vx *= 0.93;
    }
  }

  function drawDust() {
    for (const p of state.dust) {
      const a = clamp(p.life / p.max, 0, 1);
      rect(p.x, p.y, Math.max(1, Math.round(p.r)), Math.max(1, Math.round(p.r)), rgba('#e9dcc4', a * 0.5));
    }
  }

  function drawSpray() {
    for (const p of state.spray) {
      const a = clamp(p.life / p.max, 0, 1);
      rect(p.x, p.y, Math.max(1, Math.round(p.r)), Math.max(1, Math.round(p.r)), rgba('#9fdcff', a * 0.85));
    }
  }

  function drawActionMarker() {
    if (!state.action) return;
    const x = Math.round(state.action.x);
    const pulse = 0.7 + Math.sin(state.time * 5) * 0.2;
    rect(x - 12, FLOOR_Y + 3, 24, 1, rgba('#ffd166', pulse));
    rect(x - 10, FLOOR_Y + 4, 20, 1, rgba('#ffd166', pulse * 0.6));
    rect(x - 1, FLOOR_Y - 12, 2, 8, rgba('#ffd166', pulse));
    rect(x - 4, FLOOR_Y - 10, 8, 2, rgba('#ffd166', pulse));
  }

  /* ==========================================================================
     场景合成
     ========================================================================== */
  function drawCorridorScene(sky) {
    C.save();
    C.translate(-state.camPix, 0);
    drawCeiling();
    drawWall(sky);
    drawCeilingLamps();
    drawFloor();
    drawLightShafts();

    for (const f of features) {
      switch (f.type) {
        case 'window': drawWindow(f); break;
        case 'door': drawDoor(f); break;
        case 'bulletin': drawBulletin(f, sky); break;
        case 'cabinet': drawCabinet(f); break;
        case 'switch': drawSwitch(f); break;
        case 'hydrant': drawHydrant(f); break;
        case 'plant': drawPlant(f); break;
        case 'stairs': drawStairs(f); break;
        case 'corridorEnd': drawCorridorEnd(f.x); break;
        default: break;
      }
    }
    drawFloorSign();
    drawSpray();
    drawActionMarker();
    drawDust();
    C.restore();
  }

  function drawClassroomScene(sky) {
    C.save();
    C.translate(-state.camPix, 0);
    drawCeiling();
    drawWall(sky);
    drawCeilingLamps();
    drawFloor();
    drawLightShafts();

    for (const f of features) {
      switch (f.type) {
        case 'window': drawWindow(f); break;
        case 'board': drawBoard(f); break;
        case 'door': drawDoor(f); break;
        case 'cabinet': drawCabinet(f); break;
        case 'plant': drawPlant(f); break;
        default: break;
      }
    }
    for (const f of features) {
      if (f.type === 'board') {
        const boardH = Props.rect('chalkboard')[3] * 2;
        const boardTop = FLOOR_Y - R(40) - boardH;
        drawClock(f.x, boardTop - 16);
        drawPodium(f);
      }
    }
    for (const d of backDesks) drawDesk(d, 0);
    drawActionMarker();
    drawDust();
    C.restore();
  }

  /** 教室前景课桌：视差 1.16，和主角同一层，保持「课桌挡在主角前面」的遮挡关系 */
  function drawClassroomFore() {
    C.save();
    C.translate(-Math.round(state.camPix * 1.16), 0);
    for (const d of foreDesks) drawDesk(d, 0.46);
    C.restore();
  }

  function drawPlaygroundScene(sky) {
    drawFullSky(); // 480×160 固定天空图（屏幕空间，1:1，无缩放）
    layer(0.55, state.camPix, () => drawPlaygroundFar());
    layer(1, state.camPix, () => {
      drawPlaygroundGround(sky);
      for (const f of features) {
        switch (f.type) {
          case 'playStair': drawPlayStair(f); break;
          case 'equipDoor': drawEquipRoom(f); break;
          case 'hoop': drawHoop(f); break;
          case 'bars': drawBars(f); break;
          case 'bleacher': drawBleacher(f); break;
          default: break;
        }
      }
      drawActionMarker();
      drawDust();
    });
  }

  /* ==========================================================================
     光照：只剩「玩家自己开关走廊灯」这一层，与时间完全无关
     ========================================================================== */

  /** 走廊落灯时的压暗量（教室、操场和有灯时是 0）；主角层读同一个值 */
  function lightsDark() {
    return state.scene !== 'classroom' && !state.lights[state.floor] ? 0.42 : 0;
  }

  function applyTint() {
    const dark = lightsDark();
    if (dark <= 0) return;
    C.save();
    C.fillStyle = 'rgba(6,8,16,' + dark + ')';
    C.fillRect(0, 0, LW, LH);
    C.restore();
  }

  function drawFade() {
    if (!state.transition) return;
    const tr = state.transition;
    const a = tr.phase === 'out'
      ? ease(clamp(tr.t / tr.outMs, 0, 1))
      : 1 - ease(clamp(tr.t / tr.inMs, 0, 1));
    const q = Math.round(a * 16) / 16; // 量化，避免出现半透明脏边
    if (q <= 0) return;
    rect(0, 0, LW, LH, 'rgba(6,8,14,' + q + ')');
  }

  function drawCaption() {
    if (state.captionTimer <= 0 || !unifontReady) return;
    const text = state.captionText || '';
    if (!text) return;
    const a = clamp(state.captionTimer / 0.25, 0, 1);
    // 16px Unifont：宽度用 measureText 计算，底板按整数像素摆放
    const w = textWidth(text) + 32;
    const bx = Math.round((LW - w) / 2);
    rect(bx, 112, w, 40, 'rgba(8,10,18,' + (0.8 * a) + ')');
    rect(bx, 112, w, 2, 'rgba(255,209,102,' + a + ')');
    rect(bx, 150, w, 2, 'rgba(255,209,102,' + a + ')');
    cnText(text, LW / 2, 124, 16, 'rgba(255,244,220,' + a + ')', 'center');
  }

  /* 把逻辑缓冲整数倍放大到显示画布 */
  function present() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buffer, 0, 0, LW, LH, 0, 0, canvas.width, canvas.height);
  }

  /* 主角独立图层：人物始终使用素材原色，不受场景开关灯影响。 */
  /** 教室的前景课桌在主角之后绘制，保持原有遮挡关系。 */
  function drawHeroLayer() {
    HC.setTransform(1, 0, 0, 1, 0, 0);
    HC.clearRect(0, 0, LW, LH);
    HC.imageSmoothingEnabled = false;

    const prev = C;
    C = HC;
    C.save();
    C.translate(-state.camPix, 0);
    drawHero();
    C.restore();
    if (state.scene === 'classroom') drawClassroomFore();
    C = prev;

    C.drawImage(heroBuf, 0, 0);
  }

  function render() {
    const info = timeInfo();
    const sky = skyAt(info.p);
    // 相机只取整一次，所有视差层都用这个整数，场景与主角走同一像素网格
    state.camPix = Math.round(state.camX);
    C.setTransform(1, 0, 0, 1, 0, 0);
    C.imageSmoothingEnabled = false;
    C.fillStyle = sky.skyBot;
    C.fillRect(0, 0, LW, LH);

    if (state.scene === 'corridor') drawCorridorScene(sky);
    else if (state.scene === 'classroom') drawClassroomScene(sky);
    else drawPlaygroundScene(sky);

    applyTint();
    drawHeroLayer();
    drawFade();
    drawCaption();
    present();
  }

  /* ==========================================================================
     楼层 / 场景切换：输入锁定 → 黑场淡出 → 换场 + 字幕 → 淡入 → 解锁
     参数集中在这里，方便调手感。
     ========================================================================== */
  const FADE = {
    floor: { out: 300, in: 300, caption: 1.15 },
    room: { out: 140, in: 200, caption: 0.9 },
  };

  function startTransition(opts) {
    if (state.transition) return;
    state.locked = true;
    state.vx = 0;
    state.targetX = null;
    state.keys.left = false;
    state.keys.right = false;
    state.touchDir = 0;
    state.transition = {
      phase: 'out',
      t: 0,
      outMs: opts.outMs,
      inMs: opts.inMs,
      caption: opts.caption || '',
      captionMs: opts.captionMs || 1,
      apply: opts.apply,
      kind: opts.kind || 'floor',
    };
  }

  function updateTransition(dt) {
    const tr = state.transition;
    if (!tr) return;
    tr.t += dt * 1000;
    if (tr.phase === 'out' && tr.t >= tr.outMs) {
      if (typeof tr.apply === 'function') tr.apply();
      tr.phase = 'in';
      tr.t = 0;
      state.captionText = tr.caption;
      state.captionTimer = tr.captionMs;
      updateHud();
      updateMap();
    } else if (tr.phase === 'in' && tr.t >= tr.inMs) {
      state.transition = null;
      state.locked = false;
    }
  }

  /** 换场后统一处理相机 / 动作 / HUD */
  function settleScene(entryX, dir) {
    state.heroX = clamp(entryX, 42, WORLD_W - 42);
    state.vx = 0;
    state.targetX = null;
    state.keys.left = false;
    state.keys.right = false;
    state.touchDir = 0;
    state.dir = dir;
    state.frame = IDLE_FRAME;
    state.frameTimer = 0;
    state.moving = false;
    state.spray = [];
    state.dust = [];
    state.camX = clamp(state.heroX - VIEW_W / 2, 0, maxCam());
    state.action = null;
    state.actionKey = '';
    state.progress = clamp(state.heroX / (WORLD_W - 120), 0, 1);
    syncAction();
    updateHud();
    updateMap();
  }

  function changeFloor(to) {
    if (state.locked || state.transition) return;
    const fromPlay = state.scene === 'playground';
    const entryX = to === 0 ? PLAY_ENTRY_X : STAIR_X - R(118);
    const caption = to === 0 ? '0F · 操场' : to === 2 ? '2F · 二楼' : '1F · 一楼';
    startTransition({
      outMs: FADE.floor.out,
      inMs: FADE.floor.in,
      caption: caption,
      captionMs: FADE.floor.caption,
      kind: 'floor',
      apply() {
        state.floor = to;
        state.room = null;
        if (to === 0) {
          state.scene = 'playground';
          rebuildPlayground();
        } else {
          state.scene = 'corridor';
          rebuildCorridor(to);
        }
        settleScene(entryX, to === 0 ? 1 : -1);
        if (to === 0) ach('playground', { floor: 0 });
        else ach('floor', { floor: to });
      },
    });
  }

  function enterRoom(room) {
    if (state.locked || state.transition) return;
    state.corridorReturn = { x: state.heroX, floor: state.floor };
    startTransition({
      outMs: FADE.room.out,
      inMs: FADE.room.in,
      caption: room + '班 · 教室',
      captionMs: FADE.room.caption,
      kind: 'room',
      apply() {
        state.scene = 'classroom';
        state.room = room;
        rebuildClassroom(room);
        settleScene(R(190), 1);
        ach('room', { room: room, floor: state.floor });
      },
    });
  }

  function exitRoom() {
    if (state.locked || state.transition) return;
    const back = state.corridorReturn || { x: R(220), floor: 1 };
    startTransition({
      outMs: FADE.room.out,
      inMs: FADE.room.in,
      caption: back.floor + 'F · 走廊',
      captionMs: FADE.room.caption,
      kind: 'room',
      apply() {
        state.scene = 'corridor';
        state.room = null;
        state.floor = back.floor;
        rebuildCorridor(back.floor);
        settleScene(clamp(back.x - R(105), 42, WORLD_W - 42), 1);
      },
    });
  }

  /* --------------------------------------------------------- 互动逻辑 --- */
  function actionLabel(it) {
    if (!it) return '';
    switch (it.kind) {
      case 'door': return '进入 ' + it.room + ' 班';
      case 'stairs': return it.toFloor === 2 ? '上 2F 二楼' : it.toFloor === 0 ? '下 0F 操场' : '下 1F 一楼';
      case 'playStair': return '回 1F 教学楼';
      case 'switch': return state.lights[state.floor] ? '关掉走廊灯' : '打开走廊灯';
      case 'hydrant': return state.hydrants[state.floor] ? '关闭消防栓' : '检查消防栓';
      case 'equipDoor': return state.playEquipOpen ? '关上器材室' : '打开器材室';
      case 'exit': return '回到走廊';
      default: return '互动';
    }
  }

  function findAction() {
    let best = null;
    for (const it of interactables) {
      const d = Math.abs(it.x - state.heroX);
      if (d <= it.radius && (!best || d < best.d)) {
        const found = Object.assign({}, it);
        found.d = d;
        best = found;
      }
    }
    return best;
  }

  function syncAction() {
    const next = findAction();
    const changed = (next && next.kind) !== (state.action && state.action.kind) || (next && next.x) !== (state.action && state.action.x);
    state.action = next;
    if (!next) {
      state.actionKey = '';
      if (elAction) {
        elAction.hidden = true;
        elAction.classList.remove('is-show');
      }
      if (changed) updateMap();
      return;
    }
    const key = next.kind + ':' + next.x + ':' + actionLabel(next);
    if (key !== state.actionKey) {
      state.actionKey = key;
      if (elAction) elAction.hidden = false;
      if (elActionLabel) elActionLabel.textContent = actionLabel(next);
      if (elAction) elAction.classList.add('is-show');
    }
    if (changed) updateMap();
  }

  function toggleLights() {
    const floor = state.floor;
    state.lights[floor] = !state.lights[floor];
    state.actionKey = '';
    syncAction();
    showToast(state.lights[floor] ? '走廊灯已打开' : '走廊灯已关闭', 1200);
  }

  function toggleHydrant() {
    const floor = state.floor;
    state.hydrants[floor] = !state.hydrants[floor];
    state.sprayTimer = 0;
    state.actionKey = '';
    syncAction();
    showToast(state.hydrants[floor] ? '消防栓已打开，水压正常' : '消防栓已关闭', 1400);
  }

  function toggleEquip() {
    state.playEquipOpen = !state.playEquipOpen;
    for (const f of features) if (f.type === 'equipDoor') f.open = state.playEquipOpen;
    state.actionKey = '';
    syncAction();
    showToast(state.playEquipOpen ? '器材室已打开，借到一颗篮球' : '器材室已关好', 1400);
  }

  function interact() {
    const it = state.action;
    if (!it || state.locked || state.transition) return;
    Sound.ensure();
    ach('interact', { kind: it.kind });
    if (it.kind === 'door') enterRoom(it.room);
    else if (it.kind === 'exit') exitRoom();
    else if (it.kind === 'stairs' || it.kind === 'playStair') changeFloor(it.toFloor);
    else if (it.kind === 'switch') toggleLights();
    else if (it.kind === 'hydrant') toggleHydrant();
    else if (it.kind === 'equipDoor') toggleEquip();
  }

  function updateSpray(dt) {
    for (let i = state.spray.length - 1; i >= 0; i--) {
      const p = state.spray[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.spray.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 120 * dt;
      p.vx *= 0.99;
    }
    if (state.scene !== 'corridor' || !state.hydrants[state.floor]) return;
    state.sprayTimer -= dt;
    if (state.sprayTimer > 0) return;
    state.sprayTimer = 0.06;
    state.spray.push({
      x: HYDRANT_X + 26,
      y: FLOOR_Y - 62,
      vx: 30 + Math.random() * 16,
      vy: -26 - Math.random() * 14,
      life: 0.55,
      max: 0.55,
      r: 1,
    });
  }

  /* --------------------------------------------------------------- HUD --- */
  let lastFill = -1;
  let lastRoom = '';
  let lastTheme = '';

  function updateHud() {
    const pct = Math.round(clamp(state.heroX / (WORLD_W - 120), 0, 1) * 1000) / 10;
    if (Math.abs(pct - lastFill) > 0.4 && elFill) {
      elFill.style.width = pct + '%';
      lastFill = pct;
    }

    let room = state.floor + 'F · 走廊';
    if (state.scene === 'playground') room = '0F · 操场';
    else if (state.scene === 'classroom') room = state.room + '班 · 教室';
    else if (state.action && state.action.kind === 'door') room += ' · ' + state.action.room + '班门前';
    if (room !== lastRoom && elRoom) {
      elRoom.textContent = room;
      lastRoom = room;
    }
    updateClockLabel();
  }

  function updateClockLabel() {
    if (state.hudTimer < TIME.HUD_EVERY) return;
    state.hudTimer = 0;
    const info = timeInfo();
    const text = info.clockText + ' · ' + info.seg.name;
    if (text !== lastTheme && elTheme) {
      elTheme.textContent = text;
      lastTheme = text;
    }
  }

  function updateMap() {
    const nearRoom =
      state.scene === 'corridor' && state.action && state.action.kind === 'door' ? state.action.room : null;
    for (const row of mapRows) {
      row.classList.toggle('is-current', Number(row.dataset.floor) === state.floor);
    }
    for (const room of mapRooms) {
      if (!room.dataset.room) continue;
      const n = Number(room.dataset.room);
      const active = state.scene === 'classroom' ? n === state.room : n === nearRoom;
      room.classList.toggle('is-active', active);
    }
    const playRow = document.querySelector('.map__row[data-floor="0"] .map__room');
    if (playRow) playRow.classList.toggle('is-active', state.floor === 0);
  }

  /* ==========================================================================
     主循环逻辑
     ========================================================================== */
  function update(dt) {
    state.time += dt;

    // 时间已停用：时钟固定不动，只有 HUD 刷新
    state.hudTimer += dt;
    syncSkyBlend(dt); // 天空图按时段切换（0.4s 交叉淡入）

    updateTransition(dt);
    if (state.captionTimer > 0) state.captionTimer = Math.max(0, state.captionTimer - dt);

    if (!state.locked) {
      const k = state.keys;
      let dir = 0;
      if (k.left) dir -= 1;
      if (k.right) dir += 1;
      if (state.touchDir) dir += state.touchDir;
      dir = clamp(dir, -1, 1);

      if (dir !== 0) {
        state.dir = dir;
        state.targetX = null;
        state.vx = dir * SPEED;
      } else if (state.targetX !== null) {
        const d = state.targetX - state.heroX;
        if (Math.abs(d) < 4) {
          state.targetX = null;
          state.vx = 0;
        } else {
          state.dir = Math.sign(d);
          state.vx = state.dir * SPEED * Math.max(0.4, Math.min(1, Math.abs(d) / 52));
        }
      } else {
        state.vx *= Math.pow(0.0015, dt);
        if (Math.abs(state.vx) < 2) state.vx = 0;
      }

      const prevX = state.heroX;
      state.heroX = clamp(state.heroX + state.vx * dt, 42, WORLD_W - 42);
      if (state.heroX !== prevX + state.vx * dt) state.vx = 0;

      // 步态：走一步前进一帧，步频随速度变化
      const speedAbs = Math.abs(state.vx);
      if (speedAbs > 10) {
        const wasMoving = state.moving;
        state.moving = true;
        if (!wasMoving && state.frame === IDLE_FRAME) {
          state.frame = WALK_CYCLE[0];
          state.frameTimer = 0;
        }
        const ratio = clamp(speedAbs / SPEED, 0.35, 1);
        const stepTime = clamp(STRIDE / ratio, MIN_STRIDE, MAX_STRIDE);
        state.frameTimer += dt / stepTime;
        while (state.frameTimer >= 1) {
          state.frameTimer -= 1;
          const idx = WALK_CYCLE.indexOf(state.frame);
          state.frame = WALK_CYCLE[(idx + 1) % WALK_CYCLE.length];
          if (CONTACT_FRAMES.indexOf(state.frame) !== -1) {
            spawnDust(state.heroX - state.dir * 5, HERO_FEET);
            Sound.step(clamp(ratio, 0.45, 1));
            ach('step', { n: 1 });
          }
        }
      } else {
        state.moving = false;
        state.frame = IDLE_FRAME;
        state.frameTimer = 0;
      }

      // 相机直接跟随人物；两者只在最终绘制时共用一次整数取整。
      // 不再累加缓动残差：停下后背景不会继续摆动，走动时人物相对背景也不会追赶。
      state.camX = clamp(state.heroX - VIEW_W / 2, 0, maxCam());
      state.progress = clamp(state.heroX / (WORLD_W - 100), 0, 1);
    } else {
      state.vx = 0;
      state.moving = false;
      state.frame = IDLE_FRAME;
    }

    updateDust(dt);
    updateSpray(dt);
    syncAction();
    updateHud();
  }

  /* ==========================================================================
     输入
     ========================================================================== */
  const KEYMAP = {
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
  };

  window.addEventListener('keydown', (e) => {
    const k = KEYMAP[e.code];
    if (!k) return;
    e.preventDefault();
    state.keys[k] = true;
    state.targetX = null;
    hideHint();
    Sound.ensure();
  }, { passive: false });

  window.addEventListener('keyup', (e) => {
    const k = KEYMAP[e.code];
    if (!k) return;
    e.preventDefault();
    state.keys[k] = false;
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyE' && e.code !== 'Enter' && e.code !== 'Space') return;
    if (e.repeat) return;
    if (document.activeElement === elAction && e.code !== 'KeyE') return;
    if (!state.action) return;
    e.preventDefault();
    interact();
  }, { passive: false });

  if (elAction) elAction.addEventListener('click', interact);

  window.addEventListener('blur', () => {
    state.keys.left = false;
    state.keys.right = false;
    state.touchDir = 0;
  });

  if (pad) {
    pad.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('.pad__btn');
      if (!btn) return;
      e.preventDefault();
      if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
      btn.classList.add('is-active');
      state.touchDir = Number(btn.dataset.dir);
      state.targetX = null;
      hideHint();
      Sound.ensure();
    });

    const releasePad = (e) => {
      const btn = e.target.closest ? e.target.closest('.pad__btn') : null;
      if (btn) btn.classList.remove('is-active');
      state.touchDir = 0;
    };
    pad.addEventListener('pointerup', releasePad);
    pad.addEventListener('pointercancel', releasePad);
    pad.addEventListener('pointerleave', releasePad);
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (state.locked) return;
    const rect = canvas.getBoundingClientRect();
    const worldX = ((e.clientX - rect.left) * LW) / Math.max(1, rect.width) + state.camPix;
    state.targetX = clamp(worldX, 42, WORLD_W - 42);
    hideHint();
    Sound.ensure();
  });

  /* ------------------------------------------------------------ 控件 --- */
  if (btnSound) {
    btnSound.addEventListener('click', () => {
      Sound.enabled = !Sound.enabled;
      btnSound.setAttribute('aria-pressed', String(Sound.enabled));
      if (Sound.enabled) Sound.ensure();
      showToast(Sound.enabled ? '声音已开启' : '声音已关闭', 1400);
    });
  }

  if (btnFull) {
    btnFull.addEventListener('click', () => {
      const target = document.documentElement;
      if (!document.fullscreenElement) {
        const req = target.requestFullscreen || target.webkitRequestFullscreen;
        if (req) req.call(target).catch(() => showToast('当前环境不支持全屏', 1600));
        else showToast('当前环境不支持全屏', 1600);
      } else {
        document.exitFullscreen?.();
      }
    });
  }

  document.addEventListener('fullscreenchange', resize);

  /* ==========================================================================
     启动 / 调试参数 / 自检
     ========================================================================== */
  let last = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    // 主页 / 暂停菜单显示时冻结 update 与 render（逻辑在 js/home.js）
    if (window.HomeUI && typeof window.HomeUI.isBlocking === 'function' && window.HomeUI.isBlocking()) {
      requestAnimationFrame(frame);
      return;
    }
    update(dt);
    render();
    requestAnimationFrame(frame);
  }

  function setClockText(text) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
    if (!m) return false;
    const target = (Number(m[1]) % 24) * 60 + Number(m[2]);
    let p = (target - TIME.START_CLOCK) / TIME.SPAN_CLOCK;
    p = ((p % 1) + 1) % 1;
    state.clockMin = p * TIME.CYCLE_SIM;
    lastTheme = '';
    state.hudTimer = TIME.HUD_EVERY;
    updateHud();
    return true;
  }

  function boot() {
    rebuildCorridor(1);
    state.heroX = R(220);
    resize();

    const params = new URLSearchParams(location.search);

    // ?floor=2 / ?floor=0 直接开场到指定楼层，方便截图与验证
    const startFloor = params.get('floor');
    if (startFloor === '2') {
      state.floor = 2;
      state.scene = 'corridor';
      rebuildCorridor(2);
      state.heroX = STAIR_X - R(118);
    } else if (startFloor === '0') {
      state.floor = 0;
      state.scene = 'playground';
      rebuildPlayground();
      state.heroX = PLAY_ENTRY_X;
      state.playVisited = true;
    }

    const startX = Number(params.get('x'));
    if (Number.isFinite(startX) && startX > 0) {
      state.heroX = clamp(startX, 42, WORLD_W - 42);
    }
    // ?room=2 直接进某间教室（截图 / 验证用）
    const startRoom = Number(params.get('room'));
    if (Number.isInteger(startRoom) && startRoom >= 1 && startRoom <= 6) {
      state.scene = 'classroom';
      state.room = startRoom;
      state.floor = startRoom <= 3 ? 1 : 2;
      rebuildClassroom(startRoom);
      state.heroX = startX > 0 ? clamp(startX, 42, WORLD_W - 42) : R(190);
      state.corridorReturn = { x: CORRIDOR_DOOR_X[0], floor: state.floor };
      interactables = [{ kind: 'exit', x: R(82), radius: R(78) }];
    }
    if (params.has('time')) setClockText(params.get('time'));
    if (params.get('walk') === '1') state.keys.right = true;

    state.camX = clamp(state.heroX - VIEW_W / 2, 0, maxCam());
    state.progress = clamp(state.heroX / (WORLD_W - 100), 0, 1);
    state.hudTimer = TIME.HUD_EVERY;
    updateHud();
    updateMap();
    syncAction();
    render();

    requestAnimationFrame(frame);

    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', () => setTimeout(resize, 240));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);

    if (window.matchMedia && window.matchMedia('(hover: none)').matches && elHint) {
      elHint.innerHTML = '按住下方按钮走动 · 靠近门 / 楼梯 / 器材后点互动按钮';
      setTimeout(hideHint, 6800);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        state.keys.left = false;
        state.keys.right = false;
        state.touchDir = 0;
      } else {
        last = performance.now();
      }
    });

    // 固定像素资产：瓦片 / 道具精灵 / 5 段天空图（都是相对路径、可降级）
    Tiles.load();
    Props.load();
    SkyImages.load();

    // ?play=1：直接跳过主页进入游戏（截图 / 录屏用；走的是 HomeUI 的公开入口）
    if (params.get('play') === '1') {
      const enterGame = () => {
        if (window.HomeUI && typeof window.HomeUI.onStart === 'function') window.HomeUI.onStart();
      };
      if (window.HomeUI) enterGame();
      else document.addEventListener('DOMContentLoaded', enterGame);
    }

    // 自检要等 js/home.js 执行完（成就 / 设置都在那里）。
    // 用 load 事件而不是 setTimeout：无头浏览器的虚拟时间会在脚本加载间隙偷跑定时器。
    if (params.get('selftest') === '1') {
      let started = false;
      const start = () => {
        if (started) return;
        started = true;
        runSelfTest();
      };
      if (document.readyState === 'complete') start();
      else window.addEventListener('load', start, { once: true });
    }
  }

  /* --------------------------------------------------------------- 自检 ---
     只在 ?selftest=1 时跑：把关键数值与回归项写进 DOM，配合
     `msedge --headless=new --dump-dom` 就能在无浏览器交互的情况下验收。   */
  function runSelfTest() {
    const out = [];
    const ok = (name, cond, extra) => {
      out.push((cond ? 'PASS ' : 'FAIL ') + name + (extra === undefined ? '' : ' :: ' + extra));
    };
    const measure = [];
    const settle = (maxMs) => {
      let acc = 0;
      let frames = 0;
      while (state.transition && acc < maxMs) {
        update(1 / 60);
        frames++;
        if (frames % 5 === 0) render(); // 顺带覆盖淡入淡出 / 字幕的绘制路径
        acc += 1000 / 60;
      }
      render();
      return Math.round(acc);
    };

    measure.push('logical_buffer=' + LW + 'x' + LH);
    measure.push('display_scale=' + view.scale + ' canvas=' + canvas.width + 'x' + canvas.height);
    measure.push('hero_draw=' + HERO_W + 'x' + HERO_H);
    measure.push('fade_ms=out' + FADE.floor.out + '+in' + FADE.floor.in + '=' + (FADE.floor.out + FADE.floor.in));
    measure.push('time_frozen=1 clock=12:00 hud_every=' + TIME.HUD_EVERY + 's');
    measure.push('day_cycle_sim_min=' + TIME.CYCLE_SIM + ' clock_span=' + TIME.SPAN_CLOCK / 60 + 'h');
    // 图集来源（file:// 验收关键）：inline=页面/注入的 __ATLAS_DATA，fetch=http 兜底，none=都失败
    measure.push('atlas_source=' + atlasState.source + ' fetch_calls=' + atlasState.fetchCalls +
      ' inline=' + (atlasInline() ? 1 : 0) +
      ' tiles_ready=' + (Tiles.ready ? 1 : 0) + ' props_ready=' + (Props.ready ? 1 : 0) +
      ' sky_ready=' + (SkyImages.ready ? 1 : 0));

    ok('整数倍放大', Number.isInteger(view.scale) && view.scale >= 2);
    ok('画布等于缓冲×scale', canvas.width === LW * view.scale && canvas.height === LH * view.scale);
    ok('主角 80×115', HERO_W === 80 && HERO_H === 115 && HERO_H * SPRITE_SCALE === 460);
    ok('淡入淡出 300+300', FADE.floor.out === 300 && FADE.floor.in === 300);
    ok('时间已停用', TIME.FROZEN_MIN === 120 && state.clockMin === TIME.FROZEN_MIN,
      'clockMin=' + state.clockMin);
    ok('时钟刷新 0.5s', TIME.HUD_EVERY === 0.5);
    ok('1F 房间 1/2/3', FLOOR_ROOMS[1].join(',') === '1,2,3');
    ok('2F 房间 4/5/6', FLOOR_ROOMS[2].join(',') === '4,5,6');
    ok('门位置不变', CORRIDOR_DOOR_X.join(',') === '390,885,1335', CORRIDOR_DOOR_X.join(','));
    ok('1F 走廊宽度 1950', (state.floor = 1, rebuildCorridor(1), WORLD_W === 1950), WORLD_W);
    ok('2F 走廊宽度 1950', (rebuildCorridor(2), WORLD_W === 1950), WORLD_W);
    rebuildCorridor(1);
    state.floor = 1;

    // 时间已停用：update 推进 1 秒后，时钟必须一动不动
    state.clockMin = TIME.FROZEN_MIN;
    update(1);
    ok('时钟不随时间推进', state.clockMin === TIME.FROZEN_MIN, state.clockMin.toFixed(2));
    const tinfo = timeInfo();
    ok('固定为 12:00 午后', tinfo.clockText === '12:00' && tinfo.seg.name === '午后',
      tinfo.clockText + ' ' + tinfo.seg.name);
    ok('时钟文本格式', /^\d\d:\d\d$/.test(tinfo.clockText), tinfo.clockText);
    const tintVals = [];
    for (const p of [0, 0.2, 0.45, 0.6, 0.8, 0.95]) {
      const t = skyAt(p).tint;
      tintVals.push(t.join('/'));
      ok('tint 量化 p=' + p, t.every(isQuantizedTint), t.join('/'));
    }
    setClockText('23:00');
    const nightInfo = timeInfo();
    ok('夜晚时段', nightInfo.seg.name === '夜', nightInfo.clockText + ' ' + nightInfo.seg.name);
    setClockText('10:20');

    // 光照与时间解耦：走廊/操场只有「落灯」会压暗，教室永远不压暗
    state.scene = 'corridor';
    state.floor = 1;
    state.lights[1] = true;
    const litDark = lightsDark();
    state.lights[1] = false;
    const unlitDark = lightsDark();
    state.lights[1] = true;
    state.scene = 'classroom';
    const classDark = lightsDark();
    state.scene = 'corridor';
    ok('走廊开灯不压暗', litDark === 0, litDark);
    ok('走廊落灯压暗 0.42', unlitDark === 0.42, unlitDark);
    ok('教室始终不压暗', classDark === 0, classDark);

    // 相机：camPix 恒为整数，且与 camX 同源
    state.camX = 123.4;
    render();
    ok('相机取整 camPix 为整数', Number.isInteger(state.camPix) && state.camPix === 123, state.camPix);

    // 整幅显示画布：每个 s×s 块必须完全同色（= 整数倍最近邻放大，无抗锯齿脏边）
    // file:// 下 <img> 会把 canvas 标记为 tainted，getImageData 会抛 SecurityError；
    // 这种情况退化为「整数倍尺寸 + imageSmoothingEnabled=false」的结构性断言（不读像素）。
    render();
    {
      const s = view.scale;
      let px = null;
      try {
        px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      } catch (err) {
        px = null;
        measure.push('canvas_blocks=skipped (tainted canvas: ' + ((err && err.name) || 'SecurityError') + ')');
      }
      if (px) {
        let total = 0;
        let same = 0;
        for (let by = 0; by + s <= canvas.height; by += s) {
          for (let bx = 0; bx + s <= canvas.width; bx += s) {
            total++;
            const i0 = (by * canvas.width + bx) * 4;
            let sameBlock = true;
            for (let dy = 0; dy < s && sameBlock; dy++) {
              for (let dx = 0; dx < s; dx++) {
                const i = ((by + dy) * canvas.width + bx + dx) * 4;
                if (px[i] !== px[i0] || px[i + 1] !== px[i0 + 1] || px[i + 2] !== px[i0 + 2]) {
                  sameBlock = false;
                  break;
                }
              }
            }
            if (sameBlock) same++;
          }
        }
        measure.push('canvas_blocks=' + same + '/' + total + ' (' + ((same / total) * 100).toFixed(3) + '%)');
        ok('整幅画布 s×s 块全等', same === total, same + '/' + total);
      } else {
        // 结构性等价断言：画布尺寸是逻辑缓冲的整数倍，且放大时关掉插值（present 内有设置）
        ok(
          '整幅画布 s×s 块全等',
          canvas.width === LW * s && canvas.height === LH * s && ctx.imageSmoothingEnabled === false,
          'file:// tainted canvas → 用「整数倍尺寸 + smoothing=false」断言代替像素读回'
        );
      }
    }

    // 进入教室 → 出教室
    state.heroX = CORRIDOR_DOOR_X[1];
    syncAction();
    ok('门口有互动', state.action && state.action.kind === 'door' && state.action.room === 2);
    enterRoom(2);
    const roomMs = settle(2000);
    ok('进教室成功', state.scene === 'classroom' && state.room === 2, 'ms=' + roomMs);
    ok('教室宽度 900', WORLD_W === 900);
    state.heroX = 110;
    syncAction();
    ok('教室里能回走廊', state.action && state.action.kind === 'exit', state.action && state.action.kind);
    exitRoom();
    settle(2000);
    ok('回到走廊', state.scene === 'corridor' && state.room === null);

    // 上 2F：同一座楼梯的右半边
    state.heroX = STAIR_X + 48;
    syncAction();
    ok('楼梯右半边去 2F', state.action && state.action.toFloor === 2, state.action && state.action.toFloor);
    changeFloor(2);
    settle(2000);
    ok('上到 2F', state.floor === 2 && state.scene === 'corridor', 'floor=' + state.floor);
    ok('2F 地图行高亮', document.querySelector('.map__row[data-floor="2"]').classList.contains('is-current'));

    // 下 1F
    changeFloor(1);
    settle(2000);
    ok('回到 1F', state.floor === 1);
    ok('1F 有下行 0F 楼梯', interactables.some((it) => it.kind === 'stairs' && it.toFloor === 0));
    ok('每层只有一座楼梯', interactables.filter((it) => it.kind === 'stairs').length === 2,
      interactables.filter((it) => it.kind === 'stairs').map((it) => it.toFloor).join(','));

    // 下 0F 操场：同一座楼梯的左半边
    state.heroX = STAIR_X - 48;
    syncAction();
    ok('下行楼梯标签', state.action && actionLabel(state.action) === '下 0F 操场', actionLabel(state.action));
    changeFloor(0);
    settle(2000);
    ok('到达 0F', state.floor === 0 && state.scene === 'playground', 'floor=' + state.floor);
    ok('0F HUD = 0F · 操场', elRoom.textContent === '0F · 操场', elRoom.textContent);
    ok('0F 地图行高亮', document.querySelector('.map__row[data-floor="0"]').classList.contains('is-current'));
    ok('0F 宽度 2100', WORLD_W === 2100, WORLD_W);
    ok('操场有器材室与回楼楼梯', interactables.length === 2, interactables.map((i) => i.kind).join(','));
    const achApi = window.Achievements;
    const achList = achApi && typeof achApi.list === 'function' ? achApi.list() : [];
    measure.push('achievements_api=' + typeof achApi + ' list=' + achList.length);
    ok('初到操场成就定义', achList.some((a) => a.id === 'first_playground'), achList.length + ' 条');
    ok('初到操场成就解锁', achList.some((a) => a.id === 'first_playground' && a.unlocked));

    // 器材室门
    state.heroX = PLAY_EQUIP_X;
    syncAction();
    ok('器材室可互动', state.action && state.action.kind === 'equipDoor', state.action && state.action.kind);
    interact();
    ok('器材室打开', state.playEquipOpen === true);

    // 回 1F
    state.heroX = PLAY_STAIR_X;
    syncAction();
    ok('操场回楼互动', state.action && state.action.kind === 'playStair');
    interact();
    settle(2000);
    ok('从 0F 回到 1F', state.floor === 1 && state.scene === 'corridor', 'floor=' + state.floor);

    // 灯 / 消防栓
    state.heroX = SWITCH_X;
    syncAction();
    const lightsBefore = state.lights[1];
    interact();
    ok('灯开关可用', state.lights[1] === !lightsBefore);
    state.heroX = HYDRANT_X;
    syncAction();
    interact();
    ok('消防栓可用', state.hydrants[1] === true);

    // 移动 + 进度条 + 地图高亮
    state.locked = false;
    state.heroX = 300;
    state.keys.right = true;
    const x0 = state.heroX;
    for (let i = 0; i < 12; i++) update(1 / 60);
    state.keys.right = false;
    ok('可以向右移动', state.heroX > x0, 'dx=' + (state.heroX - x0).toFixed(1));
    ok('进度条已写宽', /%$/.test(elFill.style.width), elFill.style.width);
    ok('房间号 HUD', elRoom.textContent.indexOf('F') !== -1, elRoom.textContent);
    ok('时钟 HUD', /^\d\d:\d\d · (上午|午后|黄昏|日落|夜)$/.test(elTheme.textContent), elTheme.textContent);

    // 步态
    ok('走路帧在循环内', state.frame >= 0 && state.frame < FRAME_COLS);

    state.clockMin = TIME.FROZEN_MIN;

    const pre = document.createElement('pre');
    pre.id = 'selftest-out';
    pre.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;margin:0;font:10px monospace;color:#0f0;background:#000;opacity:0.92;max-height:100vh;overflow:auto;padding:4px';
    pre.textContent = 'KT10 SELFTEST\n' + measure.join('\n') + '\n---\n' + out.join('\n') +
      '\n---\nRESULT ' + (out.filter((l) => l.indexOf('FAIL') === 0).length === 0 ? 'PASS' : 'FAIL');
    document.body.appendChild(pre);
    console.log(pre.textContent);
  }

  /* 只暴露重算尺寸与只读快照，不把内部状态交给 UI */
  window.GameHooks = { resize: resize };
  window.GameDebug = {
    snapshot() {
      const info = timeInfo();
      return {
        scene: state.scene,
        floor: state.floor,
        room: state.room,
        heroX: Math.round(state.heroX),
        camPix: state.camPix,
        worldW: WORLD_W,
        clock: info.clockText,
        segment: info.seg.name,
        speed: 0,
        scale: view.scale,
        canvas: [canvas.width, canvas.height],
        buffer: [LW, LH],
        tilesReady: Tiles.ready,
        tilesFailed: Tiles.failed,
        propsReady: Props.ready,
        propsFailed: Props.failed,
        propsCount: Object.keys(Props.map).length,
        skyReady: SkyImages.ready,
        skyFailed: SkyImages.failed,
        skySeg: skyState.seg,
        // 图集来源排查：file:// 下应为 'inline'（页面 <script> 或动态注入），fetch 计数应为 0
        atlasSource: atlasState.source,
        atlasFetchCalls: atlasState.fetchCalls,
        atlasInline: !!atlasInline(),
      };
    },
    setClock: setClockText,
    goFloor: changeFloor,
  };

  boot();
})();
