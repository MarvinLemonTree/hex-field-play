# HEX FIELD · 纯前端离线 PWA 版部署指南

本目录为 **HEX FIELD 六角棋实验平台** 的零后端纯静态发行包（Pure Frontend Static + Web Worker + Offline PWA），可直接生成二维码供手机或电脑浏览器扫码试玩，断网/飞行模式下刷新仍可完整对弈。

> **算法与实验边界说明**：离线网页版由浏览器内 JS Web Worker 运行同算法移植实现，实验 Elo 数据来自原版 Python 引擎。

---

## 一、推荐部署方案（国内扫码秒开）

### 方案 A：Cloudflare Pages（全球 CDN · 免费）
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) -> **Workers & Pages** -> **Create** -> **Pages** -> **Upload assets**（直接拖拽上传）或连接 Git 仓库。
2. 若使用拖拽上传：直接选中整个 `static-pwa/` 目录压缩包（或文件夹）上传即可；
3. 若连接 Git 仓库：
   - **Framework preset**：`None`
   - **Build command**：留空
   - **Build output directory**：`static-pwa`
4. 部署完成后获得 `https://<project>.pages.dev` 域名，可直接将其转为二维码在微信/浏览器中扫码试玩（自动支持 HTTPS 与 Service Worker 离线缓存）。

### 方案 B：腾讯云 EdgeOne Pages（国内节点极速 · 免费）
1. 登录腾讯云 **EdgeOne Pages** 控制台，新建项目并连接 GitHub 仓库（或上传静态包）。
2. 构建设置：
   - **构建命令**：留空（纯静态零构建）
   - **输出目录**：`static-pwa`
3. 一键发布后即可使用自带预览域名或绑定自定义域名生成二维码，国内 4G/5G/校园网访问无需等待。

### 方案 C：GitHub Pages（零成本仓库托管备用）
1. 将仓库推送至 GitHub，进入仓库 **Settings -> Pages**；
2. 若仅发布 `static-pwa/`，可通过 GitHub Actions 将 `static-pwa` 目录上传为 Pages Artifact（`actions/upload-pages-artifact` 参数 `path: ./static-pwa`）并部署；
3. 访问 `https://<username>.github.io/<repo>/` 即可直接使用（`sw.js` 与 `manifest.webmanifest` 均采用相对路径 `./`，兼容子路径托管）。

---

## 二、本地纯静态预览与手机联调

切勿使用 FastAPI，只需在仓库根目录运行任意纯静态服务器即可验证：

```bash
python -m http.server 8788 --directory static-pwa
```

在浏览器打开 `http://127.0.0.1:8788/`，首次加载完成后在开发者工具切换 **Offline** 或断开网络并刷新页面，确认仍可正常开局、对弈及分析。

---

## 三、目录结构与特性清单

- `index.html` / `studio.css` / `studio.js`：沿用原版 Neo-Swiss 视觉系统与交互动画，零外部 CDN（纯本地字体与资产）。
- `engine/hex-engine.js` & `engine/ai-worker.js`：纯 JS Web Worker 异步引擎，包含 `uct`（L1–L5）、`minimax-basic`、`alphabeta-basic`、`alphabeta-optimized`（评估+迭代加深+置换表）、`f4-proof-d3`（仅 11×11）及连通意图桥接分析。
- `local-runtime.js` + `e-connector.js`：浏览器本地内存会话适配层，支持 Pie Rule 换色、悔棋、限时/暂停/切后台自动暂停、棋谱导入导出与逐步回放。
- `manifest.webmanifest` + `sw.js` + `pwa-register.js`：Cache-First 离线缓存，受限内置 WebView 下平滑降级。
