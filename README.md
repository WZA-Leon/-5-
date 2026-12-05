# 课间十分钟 · 走廊漫步

一个基于现实校园走廊制作的纯 JavaScript Canvas 小游戏。

- 运行时：原生 Canvas 2D + DOM，无框架、无构建、无第三方运行时依赖。
- 美术：`assets/hero.png`（17 列 × 2 行，320×460/格）、`assets/hero.webp`（可选，加载失败自动回退 PNG）。
- 工具链：`tools/` 下全部为 Node.js 纯 JS 脚本，已移除 Python / OpenCV / NumPy。
- 路径：全部从项目根目录推导，支持 Windows / macOS / Linux 的任意工作目录；为 Tauri / PWA 的六端打包预留。

## 运行

```bash
# Node.js >= 18；不需要 npm install
node tools/serve.js
# 打开 http://127.0.0.1:8123/
```

也可以用 `npm start`（`package.json` 没有任何依赖）。

## 地图与操作

- 出生点在一楼走廊；1 楼为 1-3 班，2 楼为 4-6 班。
- **每层只有一座楼梯**（`STAIR_X`，走廊最右端）：墙里凹进去一个楼梯井，中间是当前楼层的休息平台，
  **台阶全部向左下、向右上**（同一跑楼梯的剖面），靠近左半边 = 下楼、右半边 = 上楼，
  按 `E` / 点互动按钮生效。1F：左 `↓操场`、右 `↑2楼`；2F 是最上层，右侧画成井壁实墙，只有 `↓1楼`。
  楼梯井上沿的暗带里写着 `↓` / `↑` 方向文字。原来 1F 为「下行 0F」单独加长的那段走廊已撤掉，
  两层走廊都是 1950 宽。
- 走到对应教室门前按 `E` / 点击互动按钮进入教室；教室门旁按 `E` 返回走廊。
- 走廊右侧有消防栓，左侧有走廊灯开关；靠近后可交互，灯光会实时变暗/变亮，消防栓可开关并喷水。
- 0F 操场：草地 + 跑道（含分道线）+ 篮球架 + 单杠 + 看台/围栏 + 器材室（门可开关，`E` 互动），可左右自由走动。
- 右上角楼层地图会标记当前楼层与所在/门前教室（2F / 1F / 0F 三行，0F 行显示「操场」）。
- 进入游戏前会先看到 8-bit 主页（`css/home.css` + `js/home.js`）：`↑`/`↓`（或 `W`/`S`）选择，`Enter`/`Space` 确认，`Esc` 关闭子面板。
- 主页可打开「游戏设置」（声音 / 像素画质 / 操作提示 / 清除本地数据）与「成就」（8 个成就，进度存 `localStorage['kt10.achv']`）。
- 游戏中按 `Esc` 或点右上角菜单按钮打开暂停菜单：继续 / 返回主页；主页显示时主循环暂停 update。
- 设置持久化在 `localStorage['kt10.settings']`，页面加载时自动应用；声音与右上角声音按钮双向同步。

## 像素渲染管线

- **逻辑帧缓冲 480×270**（`LW`/`LH`）：所有场景、角色、粒子先画在离屏 canvas 里；
- 显示时按 **整数倍 s** 最近邻放大（`imageSmoothingEnabled = false`）：`s = clamp(floor(min(vw·dpr/480, vh·dpr/270)), 2, 16)`，
  画布尺寸 = `480s × 270s`，`#stage` 也同步收缩到同一尺寸，所以画面上没有黑边、像素块永远是硬边；
  1080p 下 s=3（1440×810），2K 下 s=5。
- **世界坐标 = 逻辑像素**：改造前「画面高 360 设计单位」的坐标统一 `×0.75`（`R()`），
  相机、碰撞、交互半径、楼层高度与改造前完全一致（1F/2F 的 1–6 班位置不变）。
- **主角 80×115 逻辑像素**（= 精灵表 320×460 ÷ 4），4×4 像素块 1:1 落地。
- 地图 = **16px 瓦片 base 层**（`assets/tiles/atlas.*`：墙 / 天花 / 地板 / 草地 / 跑道 / 围栏，1:1 平铺）
  \+ **场景道具精灵**（`assets/props/atlas.*`，透明背景、固定尺寸，按 1:1 或整数倍 blit）
  \+ 只在运行时叠加的**文字**（楼层牌 / 门牌号 / 楼梯上下标识，16px Unifont；黑板按要求留白，不叠板书）。
  代码里不再有门/窗/篮球架/单杠/器材室/盆栽/柜/钟/开关/消防栓/黑板框/楼层牌底板/吊灯/跑道白线/天空色带的 canvas 图元绘制，
  只有定位、整数倍 blit、动效（开合/开关灯/粒子的 rect）、文字与开关灯压暗。
  **楼梯是例外**：整跑楼梯（左下 / 右上 + 休息平台）按 `run`/`rise` 逐级画实心踏面，几何可控，
  `stair_up` / `stair_down` 两张精灵保留在道具图集里但走廊不再使用。
- 三层视差：远景（操场围栏 0.55×）→ 主体 1× → 前景（教室课桌 1.16×）。
- **图集数据来源**：瓦片 / 道具的 rect 数据优先取 `window.__ATLAS_DATA`（`js/atlas-data.js`，随页面脚本同步注入，**file:// 双击打开也能用**）；
  只有它不存在时才 `fetch('assets/tiles|props/atlas.json')` 兜底（http / 开发期）。图集 PNG 一律 `<img>` 加载 + `drawImage` 裁切，
  **不做 `getImageData` / `toDataURL`**（file:// 下会因 canvas taint 抛 SecurityError）。
- 数据与图片都缺失时（例如新资产还没生成）自动降级为占位色块 + 时间色天空，并 `console.warn`，不会白屏。

## 场景资产（固定像素素材）

- `assets/props/atlas.png` + `atlas.json` = `{ "sprites": { name: [x,y,w,h] } }`：
  `door_closed` 48×72 / `door_open` 48×72 / `window_wide` 64×48（窗格透明，后画天空）/
  `corridor_end` 64×48 / `stair_up` 48×64 / `stair_down` 48×64 / `hoop` 48×80 / `bars` 48×48 /
  `equip_door` 48×72 / `planter` 24×32 / `locker` 24×40 / `clock_face` 24×24 /
  `switch_plate_on|off` 16×24 / `hydrant` 16×24 / `sign_board` 64×40（空白底板）/ `chalkboard` 96×64 / `lamp` 32×20（吊杆+灯罩+灯管，顶部=吸顶板）。
  绘制规则：**只做 1:1 或整数倍 k∈{1,2,3}** 的 `drawImage(atlas, sx,sy,w,h, dx,dy,w·k,h·k)`，永不非整数缩放。
- `assets/sky/sky_0..4.png` = 480×160 固定像素天空（上午 / 午后 / 黄昏 / 日落 / 夜，含太阳/云/星），
  0F 整幅 1:1 blit；1F/2F 的窗洞从同一张图裁一块按整数倍放大。切换时段时 **0.4s 双图交叉淡入**（`SKY_BLEND_SEC`）；
  `sky_0` 与 `sky_4` 是完整白天/夜晚画面；天色只来自这些图，不再叠时间 tint（光照已与时间解耦）。
- 器材室 / 0F 回楼门厅 = 墙砖瓦片拼出的小屋体块 + 精灵门/楼梯 + `sign_board` 挂牌，不再画砖墙/屋檐图元。
- 排查辅助：`window.GameDebug.snapshot()` 里的 `atlasSource`（`inline` / `fetch` / `none`）、`atlasFetchCalls`、`atlasInline`
  与各 `*Ready` 标志可用来确认 file:// 下是否走的是内联数据（内联命中时 fetch 调用数应为 0）。


## 时间与光照

- **时间已停用**：时钟恒为 `12:00 · 午后`（`TIME.FROZEN_MIN = 120`），`state.clockMin` 不再累加，
  首页设置里的「时间流速」已整体移除。
- 天空图（`sky_0..4`）仍按 `skySegmentIndex()` 的时段逻辑取，所以想看别的天色可以用 `?time=HH:MM`
  临时改时钟；切段时还是 0.4s 双图交叉淡入。真正在跑的时钟不会自己跨段。
- **没有任何随时间变化的光照**：原来整幅画面那次量化 multiply tint 已删除，
  走廊 / 教室 / 操场、主角、窗光都不会因为时间变色或变暗。
- 玩家仍可开关走廊灯：关灯时**场景**压一层 `rgba(6,8,16,0.42)`；人物不吃这层光照，
  也没有额外的程序化脚下阴影，始终显示人物贴图自身的原色。窗光保持固定强度。
- 主角单独画在 `heroBuf` 透明层，再整层叠回场景（教室的前景课桌和主角同层、课桌后画）。
- HUD 的 `#theme-label` 显示「12:00 · 午后」，DOM 每 0.5s 刷新一次（`TIME.HUD_EVERY`）。
- 相机直接跟随人物位置，不再累加缓动残差；绘制时对同一相机值取整成 `state.camPix`，
  所有视差层和人物使用相同的整数像素基准，站定后相机不会继续来回摆动。
- 楼层切换：输入锁定 → **300ms 黑场淡出** → 换场 + 楼层字幕（如「0F · 操场」）→ **300ms 淡入** → 解锁（`FADE.floor`）。

## 像素 UI 与内置字体

- 全站文字使用仓库内置 **Unifont**：`assets/fonts/unifont-subset.woff2`（845 字符 / 724 汉字，24KB 子集）+ `assets/fonts/unifont-18.0.01.otf`（5.3MB 完整后备，不预缓存）。
  `@font-face` 与 `--font-pixel` 在 `css/style.css`；字号只允许 **16px / 32px**，`line-height` 16px / 32px，`letter-spacing: 0`，不使用 `font-weight`（避免合成粗体发糊）。
- 游戏内 UI（HUD / 楼层地图 / 操作提示 / 互动按钮 / 摇杆 / toast / 加载层 / 右上角按钮）与主页、设置、成就、暂停全部改为硬边像素风：零圆角、2~8px 硬边框、4~8px 偏移投影（无 blur）、无 backdrop-filter。
- `assets/ui/atlas.png` + `atlas.json` 是图标 / 9-slice 图集。图标用**整图 CSS sprite**：`js/home.js` 从 `window.__ATLAS_DATA.ui.tiles` 取 rect，注入 `.ui-icon--<name>` 的 `background-position` 与 `background-size`（1:1，不裁图、不 canvas 读回，file:// 可用）。
  9-slice 使用 `assets/ui/slices/<name>.png` 独立小图 + `border-image`（尺寸/ border 与 atlas.json 的 `slices` 一致）。
  数据优先 `js/atlas-data.js`（`window.__ATLAS_DATA`，随页面脚本同步加载，file:// 下 fetch 被拦也能用），不存在才回退 `fetch('assets/ui/atlas.json')`；两者都失败时图标退回 `css/style.css` 里的 `data:image/svg+xml` 兜底，保证按钮不空白。
- atlas v2 追加：`icon_install` / `icon_pad_left|right` / `icon_action_key` / `icon_pause` /
  `scrollbar_track|thumb` / `switch_on|off` / `seg_on|off`。界面已无内联 SVG：右上角、摇杆、互动 E 键帽、PWA 安装、开关、分段、kbd 键帽（keycap 9-slice）、滚动条、成就徽章/锁全部走图集；
  图集/切片缺失时 PWA 安装保留 SVG、开关保留「开/关」文字、kbd 退回纯 CSS 四边框。
- canvas 内文字（楼层字幕、门牌、指示牌）在 `document.fonts` 就绪后统一用 `ctx.font = '16px Unifont'` 绘制，整数坐标，放大时保持像素硬边。
- Service Worker 缓存版本 **v11**，预缓存字体子集、UI 图集（`assets/ui/atlas.png|json`）、
  `assets/ui/slices/*.png`、`js/atlas-data.js`、地图瓦片（`assets/tiles/*`）、场景道具（`assets/props/*`）与 5 段天空图（`assets/sky/sky_0..4.png`）；5.3MB 的 otf 后备不预缓存。

## 调试参数（仅用于截图 / 验证，不影响正常游玩）

| 参数 | 作用 |
| --- | --- |
| `?play=1` | 跳过 8-bit 主页直接进游戏（走 `HomeUI.onStart()` 公开入口） |
| `?floor=0\|1\|2` | 开场就在指定楼层（0 = 操场） |
| `?room=1..6` | 开场直接进某间教室 |
| `?x=<逻辑像素>` | 指定主角初始 x |
| `?time=HH:MM` | 临时改固定时钟（例：`?time=23:00` 看夜景；时钟不会自己走） |
| `?walk=1` | 主角自动向右走 |
| `?selftest=1` | 跑内置自检（47 项），结果写进 `#selftest-out`，配合 `msedge --headless=new --dump-dom` 可无浏览器交互验收 |


## 构建精灵表

```bash
npm run build          # = node tools/rig_pipeline.js hero
```

`tools/characters/hero.json` + `tools/ref/rig/sheet3/p01..p08` → `assets/hero.png` / `assets/hero.webp`：
17 列 × 2 行、单格 320×460，col0 静止 + col1..16 走路循环，行 0 朝左、行 1 朝右（行 1 = 行 0 逐格水平镜像）。

- **腿部 = 2 骨解析 IK + 两段蒙皮变形**：髋→膝→踝按余弦定理解析求解，大腿/小腿各一次刚体仿射，
  膝部 ±7px smoothstep 羽化带按静止空间权重混合；鞋口锚定同一条腿的 IK 踝点。
- **最终在 320×460 格上像素化**：4×4 块 alpha 加权平均 + 覆盖率 0.5 二值化（硬 alpha，半透明为 0）
  → 全表统一 48 色确定性调色板（median-cut + k-means）→ 最近邻 ×4 放大；块网格锚定格内 (0,0)，
  着地下沿固定 452（footY=451），整表 5440×920。
- 没有 ffmpeg 时只生成 PNG，游戏会自动回退；PNG 编解码本身是纯 JS。
- `tools/ref/rig/hero/*` 是构建中间产物（分层、**未像素化**），与 assets 表不同源，别直接当美术源。

完整流水线、单图工具和路径规则见 [`tools/README.md`](tools/README.md)。

## 自检

```bash
node tools/check_project.js
# 或 npm run check
```

会检查：Python 残留、硬编码绝对路径、JS 语法、16 帧素材、`assets/hero.png` 尺寸、`game.js` 的 17×2 帧配置、`package.json` 零依赖。

## 目录

```text
index.html          Web / Tauri / PWA 入口（相对路径）
css/style.css       页面与响应式 UI
css/home.css        8-bit 主页 / 暂停 / 设置 / 成就皮肤
js/game.js          游戏运行时（逻辑帧缓冲、瓦片地图、0F、时间与光照）
js/home.js          主页生命周期、设置、成就与暂停菜单
js/atlas-data.js    fetch-free 图集 rect 数据（ui/props/tiles/sky，file:// 可用）
assets/             生产精灵表
assets/fonts/       内置 Unifont 像素字体（woff2 子集 + otf 后备）
assets/ui/          像素 UI 图集（atlas.png/json + slices/*.png 9-slice 小图）
assets/tiles/       16px 地图像素瓦片图集（atlas.png + atlas.json）
assets/props/       场景道具精灵图集（atlas.png + atlas.json，固定尺寸、整数倍 blit）
assets/sky/         5 段固定像素天空（sky_0..4.png，480×160）
roles/              原始角色参考图
tools/              零依赖 Node 构建 / 切图 / 验证工具
tools/ref/          参考素材与中间产物
```

## Tauri / PWA 说明

- `npm run stage` 会生成干净的 `dist/`（只含 `index.html`、`css/`、`js/`、`assets/`），可直接作为 Tauri 的 `frontendDist` 或 PWA 的 web root；`tools/` 和原始参考图不会被打进去。
- 浏览器入口只引用 `css/`、`js/`、`assets/` 的相对 URL，不使用 file URL 或绝对盘符。
- 打包前先执行 `npm run build`；移动端调试可用 `HOST=0.0.0.0 PORT=8080 node tools/serve.js`（PowerShell：`$env:HOST='0.0.0.0'; $env:PORT='8080'; node tools/serve.js`）。
