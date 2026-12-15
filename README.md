# X Views Restore (X 曝光量显示)

一个极简、零权限、纯本地运行的 Chrome / Edge 扩展，用于在 X（Twitter）网页端改版隐藏前端曝光量后，重新在**首页信息流、自己主页、他人主页、搜索与列表**等页面的推文底部显示原生风格的曝光量。

A minimal, zero-permission, local-only Chrome / Edge extension that restores post view counts on X (Twitter) across Home, Profiles, Search, and Lists when X's web redesign hides them.

---

## 核心特性 / Features

- **全站补回曝光量**：覆盖首页「为你推荐 / 正在关注」、自己主页、他人主页、搜索结果、书签和列表，平时刷推看到任何人的推文都能直接看到对方曝光量。
- **原生视觉风格**：使用 X 原生柱状图图标与排版，深色 / 浅色模式自然融合；若 X 页面本身已显示曝光量则自动跳过，不会重复显示。
- **悬停看精确数字 & 多语言自适应**：自动按 X 界面语言格式化（简体中文 `3万 / 7.2万`、繁体中文 `3萬`、日文 `3万`、英文 `30.9K / 1.5M`），鼠标悬停即可查看精确完整数字（如 `曝光量 30,942`）。
- **零权限 & 零额外请求**：
  - `manifest.json` **不申请任何 Chrome 敏感权限**（无 `storage`、无 `cookies`、无 `tabs`、无后台常驻进程）；
  - **不向 X 发起任何额外网络请求**，只被动读取 X 自身已经下发给页面的数据，不收集、不上传任何用户信息，不触碰账号登录态。

---

## 安装与使用说明 / Installation & Usage

### 方式一：直接下载安装包（推荐，30 秒搞定）

1. 点击页面右侧的 **Releases**，下载最新版本的压缩包（例如 **`x-views-restore-v1.0.1.zip`**）。
2. 将压缩包解压到本地任意固定文件夹（例如 `~/extensions/x-views-restore`，**不要删除解压后的文件夹**，Chrome 运行扩展需要读取它）。
3. 在 Chrome 地址栏输入 `chrome://extensions` 回车（Edge 浏览器输入 `edge://extensions`）。
4. 打开页面右上角的 **「开发者模式」**（Developer mode）开关。
5. 点击左上角 **「加载已解压的扩展程序」**（Load unpacked），选中刚解压出来的 **`x-views-restore`** 文件夹（里面应直接包含 `manifest.json`）。
6. 切回 `https://x.com/home` 或任意个人主页按 **`F5` 刷新**，推文底部操作栏第 4 个位置即可看到熟悉的 `📊 曝光量`！

### 方式二：通过源码安装

```bash
git clone https://github.com/xiangningzz/x-views-restore.git
```
然后在 `chrome://extensions` 开启开发者模式 → 加载已解压的扩展程序 → 选择仓库根目录即可。

### 日常使用说明

- **在哪里生效**：首页信息流（`x.com/home`）、自己主页、他人主页、搜索页、列表、书签等所有包含推文卡片的页面。
- **查看精确数字**：将鼠标悬停在曝光量上，会浮现完整千分位精确数字（例如 `曝光量 30,942`）。
- **版本更新**：后续下载新版 zip 覆盖解压到同一目录，在 `chrome://extensions` 点击该插件卡片右下角的刷新图标，再刷新 X 标签页即可。
- **卸载停用**：在 `chrome://extensions` 点击关闭开关或「移除」即可彻底停用，无任何本机残留。

---

## 实现原理 / How It Works

插件完全在浏览器本地被动读取 X 页面已加载的数据，按优先级自动回退：

1. **原生控件检测**：若推文已可见地显示 `<a href=".../analytics">` 或新版曝光 `<button>`，直接跳过避免重复；若控件仅被 CSS 隐藏，则提取精确数字并补渲染可见版本。
2. **无障碍汇总读取**：读取推文底部操作栏 `[role="group"]` 的 `aria-label`（如 `27 回复、11 转帖、88 点赞、30942 次观看`），首屏冷加载即刻生效。
3. **GraphQL & SSR 被动监听**：[src/views-interceptor.js](src/views-interceptor.js) 在页面主世界被动观察 X 自身发出的 `/graphql/` 响应与 SSR 内联脚本，提取每条推文的 `views.count`。
4. **只读 React Fiber 回退**：当首屏冷加载未触发 XHR 且操作栏 `aria-label` 也不含曝光数时，只读回溯推文 `<article>` 节点的 React 属性找回 `views.count`。

---

## 常见问题 / FAQ

- **Q：会封号或触发 X 限流吗？**  
  不会。扩展不主动发起任何 HTTP / GraphQL 请求，不模拟点击，不读取 Cookie，仅被动展示页面本身已经拿到的数字。
- **Q：为什么刚发布几秒的新帖暂时没有曝光量？**  
  X 自身刚发出几秒内可能尚未返回 `views.count`，稍后刷新或页面更新计数后会自动显示。
- **Q：支持哪些浏览器？**  
  支持 Chrome 116+、Edge、Brave、Arc、Vivaldi 等所有基于 Chromium 的桌面浏览器。

---

## 目录结构 / Project Structure

```text
x-views-restore/
├── manifest.json             # Manifest V3 配置（零权限）
├── icons/                    # 16 / 48 / 128 扩展图标
├── src/
│   ├── views-interceptor.js  # 主世界被动曝光提取（GraphQL / SSR / Fiber）
│   ├── content.js            # 推文操作栏原生风格曝光渲染
│   └── content.css           # 轻量样式
├── scripts/
│   └── check-browser.cjs     # Headless Chrome 自动化回归验证
├── LICENSE                   # MIT License
└── README.md
```

---

## 许可协议 / License

[MIT License](LICENSE)
