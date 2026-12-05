'use strict';
/* ==========================================================================
   课间十分钟 · Service Worker（零依赖，纯 JS）

   目标：PWA 六端离线可玩，同时不让更新卡死。
   - 导航请求：network-first，失败回落缓存里的 index.html（离线仍能进游戏）。
   - 静态资源：stale-while-revalidate，先秒开旧缓存再后台换新。
   - 只处理同源 GET；跨域、POST、Range 一律直连，避免污染缓存。
   - 所有 URL 用相对 scope 计算，不写死域名 / 盘符 / 子路径，
     因此放在 /、/app/ 或 Tauri 的自定义协议下都能工作。

   版本号变更会清掉旧缓存（见 activate）。
   ========================================================================== */

const VERSION = 'v11';
const SHELL_CACHE = `corridor-shell-${VERSION}`;
const ASSET_CACHE = `corridor-assets-${VERSION}`;

/** 预缓存清单：全部相对于 SW 自身位置（scope 根） */
const SHELL_FILES = [
  './',
  './index.html',
  './css/style.css',
  './css/home.css',
  './js/game.js',
  './js/home.js',
  // 内联图集数据（file:// 下 fetch 被拦时的唯一来源；由 tools/gen_atlas_data.js 生成）
  './js/atlas-data.js',
  './manifest.webmanifest',
  // 像素 UI 资产：内置 Unifont 子集 + 9-slice/图标图集（otf 后备 5.3MB 不预缓存）
  './assets/fonts/unifont-subset.woff2',
  './assets/ui/atlas.png',
  './assets/ui/atlas.json',
  // 每片独立 slice PNG（9-slice border-image 用；file:// 直接可加载，无需裁图）
  './assets/ui/slices/panel.png',
  './assets/ui/slices/panel_dark.png',
  './assets/ui/slices/panel_inset.png',
  './assets/ui/slices/button.png',
  './assets/ui/slices/button_hover.png',
  './assets/ui/slices/button_active.png',
  './assets/ui/slices/button_primary.png',
  './assets/ui/slices/button_primary_active.png',
  './assets/ui/slices/button_danger.png',
  './assets/ui/slices/keycap.png',
  './assets/ui/slices/toast.png',
  './assets/ui/slices/bar_track.png',
  './assets/ui/slices/bar_fill.png',
  './assets/ui/slices/scrollbar_track.png',
  './assets/ui/slices/scrollbar_thumb.png',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

/** 体积大、可后补的资源：装不上不算失败 */
const OPTIONAL_FILES = [
  './assets/hero.webp',
  './assets/hero.png',
  './assets/hero4.webp',
  './assets/hero4.png',
  './assets/hero_preview.png',
  // 地图像素瓦片（atlas.png + atlas.json 一一对应，缺一个就整体降级为占位色块）
  './assets/tiles/atlas.png',
  './assets/tiles/atlas.json',
  // 场景道具精灵图集（门/窗/楼梯/篮球架/单杠/器材室/盆栽/柜/钟/开关/消防栓/牌/黑板）
  './assets/props/atlas.png',
  './assets/props/atlas.json',
  // 5 段固定像素天空（上午/午后/黄昏/日落/夜）
  './assets/sky/sky_0.png',
  './assets/sky/sky_1.png',
  './assets/sky/sky_2.png',
  './assets/sky/sky_3.png',
  './assets/sky/sky_4.png',
];

const OFFLINE_URL = new URL('./index.html', self.location).href;

/** 解析成绝对 URL，保留 query（版本号）用于区分资源 */
function absUrl(path) {
  return new URL(path, self.location).href;
}

/* ------------------------------------------------------------- install --- */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      // 逐个 add：某个文件缺失只记警告，不整体失败
      await Promise.all(
        SHELL_FILES.map(async (file) => {
          try {
            await shell.add(new Request(absUrl(file), { cache: 'reload' }));
          } catch (err) {
            console.warn('[sw] 预缓存失败:', file, err && err.message);
          }
        })
      );

      const assets = await caches.open(ASSET_CACHE);
      await Promise.all(
        OPTIONAL_FILES.map(async (file) => {
          try {
            await assets.add(new Request(absUrl(file), { cache: 'reload' }));
          } catch (err) {
            console.warn('[sw] 可选资源跳过:', file, err && err.message);
          }
        })
      );

      // 新 SW 立即接管，配合页面侧 controllerchange 提示刷新
      await self.skipWaiting();
    })()
  );
});

/* ------------------------------------------------------------ activate --- */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith('corridor-') && !keep.has(n)).map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

/* --------------------------------------------------------------- fetch --- */
self.addEventListener('fetch', (event) => {
  const req = event.request;

  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigation(req));
    return;
  }

  event.respondWith(staleWhileRevalidate(req));
});

/** 导航：先网络（拿新 HTML），断网回落缓存 */
async function handleNavigation(req) {
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(absUrl('./index.html'), fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const cached = (await cache.match(absUrl('./index.html'))) || (await cache.match(OFFLINE_URL));
    if (cached) return cached;
    return new Response('离线，且没有缓存副本。', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

/** 静态资源：缓存优先 + 后台更新 */
async function staleWhileRevalidate(req) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(req, { ignoreSearch: false });

  const network = fetch(req)
    .then((res) => {
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => null);

  if (cached) return cached;

  const res = await network;
  if (res) return res;

  // 资源缓存里没有，再看 shell 缓存（css/js/icons 在这里）
  const shell = await caches.open(SHELL_CACHE);
  const fallback = await shell.match(req);
  if (fallback) return fallback;

  return new Response('', { status: 504, statusText: 'Gateway Timeout' });
}

/* ------------------------------------------------------------- message --- */
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'PING' && event.source) {
    event.source.postMessage({ type: 'PONG', version: VERSION });
  }
});
