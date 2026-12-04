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
- 走廊最右侧是楼梯：靠近后按 `E` / 点击互动按钮上楼或下楼。
- 走到对应教室门前按 `E` / 点击互动按钮进入教室；教室门旁按 `E` 返回走廊。
- 走廊右侧有消防栓，左侧有走廊灯开关；靠近后可交互，灯光会实时变暗/变亮，消防栓可开关并喷水。
- 右上角楼层地图会标记当前楼层与所在/门前教室。
- 进入游戏前会先看到 8-bit 主页（`css/home.css` + `js/home.js`）：`↑`/`↓`（或 `W`/`S`）选择，`Enter`/`Space` 确认，`Esc` 关闭子面板。
- 主页可打开「游戏设置」（声音 / 像素画质 / 操作提示 / 清除本地数据）与「成就」（7 个成就，进度存 `localStorage['kt10.achv']`）。
- 游戏中按 `Esc` 或点右上角菜单按钮打开暂停菜单：继续 / 返回主页；主页显示时主循环暂停 update。
- 设置持久化在 `localStorage['kt10.settings']`，页面加载时自动应用；声音与右上角声音按钮双向同步。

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
js/game.js          游戏运行时（浏览器 API，无 Node 依赖）
js/home.js          主页生命周期、设置、成就与暂停菜单
assets/             生产精灵表
roles/              原始角色参考图
tools/              零依赖 Node 构建 / 切图 / 验证工具
tools/ref/          参考素材与中间产物
```

## Tauri / PWA 说明

- `npm run stage` 会生成干净的 `dist/`（只含 `index.html`、`css/`、`js/`、`assets/`），可直接作为 Tauri 的 `frontendDist` 或 PWA 的 web root；`tools/` 和原始参考图不会被打进去。
- 浏览器入口只引用 `css/`、`js/`、`assets/` 的相对 URL，不使用 file URL 或绝对盘符。
- 打包前先执行 `npm run build`；移动端调试可用 `HOST=0.0.0.0 PORT=8080 node tools/serve.js`（PowerShell：`$env:HOST='0.0.0.0'; $env:PORT='8080'; node tools/serve.js`）。
