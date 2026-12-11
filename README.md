> **作者：Lanbo**
> [B站](https://space.bilibili.com/1280632999) · [抖音](https://v.douyin.com/Isl7QPpKZZ4/) · [爱发电](https://ifdian.net/a/Lanboo)

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser 给 MCP Agent 接上一份正在使用的 Chrome Profile。它由一个 MV3 扩展和一个本地 Node 守护进程组成，页面仍在你的 Chrome 里打开，登录态、Cookie 和已有扩展继续由 Chrome 管理。

它适合这样的工作流：Agent 找到已经登录的课程、作业、后台或管理页面，读取页面内容，填写表单，点击操作，检查结果，再清理自己打开的临时页。固定的多步流程可以交给一次 `batch` 调用，减少模型在每一步之间等待和重复传输页面内容。需要还原网页交互时，可以用 `motion_observe` 记录滚动、悬停和点击触发的 CSS Transition、Web Animations API 与逐帧变化。

页面读取优先返回结构化文本，截图只在需要视觉信息时使用。新页面默认后台打开，不建立标签组，也不抢前台。普通 DOM 读写使用 `chrome.scripting`，键鼠模拟、文件上传、PDF、抓包和原始 CDP 在需要时才挂载 `chrome.debugger`。每个 MCP 进程默认使用独立 session，多个 Agent 可以共享同一个 Chrome Profile，同时保留各自的临时页边界。

### 什么时候值得用

| 场景 | Tabbeam Browser 提供的路径 |
|---|---|
| 刷课、做作业、处理已经登录的业务后台 | 复用当前 Chrome Profile，读取页面、填写、点击并核对结果 |
| 多步重复操作 | 用 `batch` 在一次调用中串起导航、交互、读取和清场 |
| 多个 Agent 并行处理网页任务 | 每个 MCP 进程独立 session，减少标签页互相干扰 |
| 分析网页交互和动效 | 用 `motion_observe` 采样触发条件、时间曲线和关键帧 |
| 只想看页面结构和文本 | 用 `snapshot`、`find`、`read_page`，按需再调用截图 |

它的取舍也很明确。使用前需要启动本地守护进程，并在目标 Chrome Profile 加载扩展。喜欢开箱即用的内置浏览器、无需配置本地进程时，继续使用现有的 Browser Use 工具更省步骤。Tabbeam 的选择理由集中在登录态复用、后台运行、批量调用和动效采样。

**简体中文** · [English](README.en.md)

开发和复线记录见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

---

## 实测对比

这组基准回答的是固定条件下的传输量、调用耗时和额外内存。测试页面是本机托管的静态 HTML，流程包含开页、快照、填表、点击、读取结果和清场。它可以帮助复现协议层的差异，不能单独代表登录网站、复杂前端、网络波动或完整作业流程中的体感速度。真实使用时，页面结构、登录态、网络和模型往返次数都会影响结果。

同一台 macOS arm64 机器，所有工具访问本机 `127.0.0.1` 托管的同一份静态 HTML（无公网抖动和登录态差异），连续 3 轮取中位数。`ego lite` 运行在自带独立 Chromium App 中，其余工具运行在 Chrome 中。

![Tabbeam Browser 1.4.0 多维度控制变量基准对比](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/benchmark-overview.png)

图表和下方数字来自 Tabbeam 1.4.0 的固定基准记录，当前发布包为 1.4.2。它们用于复线协议层差异，不代表当前版本在所有真实网站上的体感速度。

<details>
<summary>展开完整原始数据与复现命令</summary>

### 30 卡片交互页（开页 → 快照 → 填表 → 点击 → 读结果 → 清场）

| 工具 | 流程口径 | `snapshot` | `fill` + `click` | 总耗时 | 总载荷 (估算 Token) | 额外内存 (RSS) |
|---|---|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`)** | 6 步含快照（1 次调用） | — | — | **512.3 ms** | 4,567 B (~1,142 tok) | **49.0 MB** (1 进程) |
| **Tabbeam 1.4.0 (`batch`)** | 5 步复放（1 次调用） | — | — | **509.1 ms** | **602 B (~151 tok)** | **49.0 MB** (1 进程) |
| **Tabbeam 1.4.0 (逐条)** | 6 步含快照（6 次调用） | **7.8 ms** | **14.8 ms** | 607.7 ms | 4,417 B (~1,104 tok) | **49.0 MB** (1 进程) |
| **Google Chrome DevTools MCP** | 6 步含快照（隔离无头） | 16.3 ms | 501.9 ms | 897.7 ms | 6,519 B (~1,630 tok) | 701.3 MB (8 进程) |
| **Vercel `agent-browser` CLI** | 5 步复用单页（无新建/关页） | 16.2 ms | 36.0 ms | 101.9 ms* | 7,379 B (~1,845 tok) | 1,344.1 MB (13 进程) |
| **ego lite 2.3.1** | 6 步含快照（1 次脚本） | 61.4 ms | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) | 1,142.8 MB (19 进程) |
| **Kimi WebBridge 2.0.41** | 6 步含快照（6 次调用） | 46.7 ms | 16.6 ms | 586.7 ms | 12,894 B (~3,224 tok) | — (复用 Chrome) |

> \* `agent-browser` CLI 在本轮 5 步中直接复用已打开标签页导航且不含关页步骤，其余 4 家均包含完整的新建标签页/Space 与关闭清场生命周期。

### 256 KB 静态 GitHub 仓库页快照

| 工具 | `snapshot` 耗时 | `snapshot` 体积 | 相对体积 |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **18.1 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Google Chrome DevTools MCP** | 53.3 ms | 19,112 B (~4,778 tok) | 2.45x |
| **Vercel `agent-browser` CLI** | 43.9 ms | 23,902 B (~5,976 tok) | 3.06x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

在自己机器上运行 Tabbeam 基准测试（支持 `--local-only` 和 `--url <url>`）：

```bash
npm run bench
```

重新生成上方对比图。`scripts/generate_charts.py` 只在源码仓库中提供，npm 发布包不包含该文件：

```bash
uv run --with matplotlib --with numpy python3 scripts/generate_charts.py
```

</details>

---

## 安装与接入（3 步）

需要 Node.js 18+ 和 Google Chrome。

### 第 1 步：启动本地守护进程（三选一）

- **方式一：npm / npx（推荐）**，启动时会自动把扩展同步到 `~/.config/tabbeam-browser/extension` 并打印路径：
  ```bash
  npx -y tabbeam-browser
  ```
- **方式二：下载 Release 压缩包**：前往 [Releases](https://github.com/Liset999/tabbeam-browser/releases) 下载 `tabbeam-browser-v*.zip` 解压后运行：
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **方式三：Git 克隆源码**：
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> 守护进程默认监听 `127.0.0.1:10088`，首次启动会自动生成本地配对文件 `pairing.local.json`。配对文件同时记录扩展应连接的 `wsUrl`，所以自定义端口或地址时只需让 daemon 和扩展目录使用同一份文件。`start` 在前台运行，关掉这个终端窗口 daemon 就会退出，扩展随即连不上。日常使用建议后台常驻：macOS 用 `launchd`，Linux 用 `systemd`；Windows 没有内置方式，可以保持这个终端窗口不关，或者用 `pm2` 托管（Windows 上的常驻与开机自启本项目还没有在真机验证）。MCP 进程只负责转发请求，不会替你拉起 daemon。

### 第 2 步：在 Chrome 中导入扩展（必须）

1. 在目标 Chrome Profile 打开 `chrome://extensions`；
2. 打开右上角 **开发者模式**；
3. 点击 **加载已解压的扩展程序**，选择扩展目录：
   - 用 `npx` 安装的：选 `~/.config/tabbeam-browser/extension`（不确定路径可跑 `npx -y tabbeam-browser extension-path` 查看）；
   - 用 Release / Git 安装的：选项目目录下的 `extension/`。

导入后扩展会自动读取本地配对文件并完成连接，不需要手动填 token（仅在单个目标 Profile 加载，避免多 Profile 争抢同一端口）。

### 第 3 步：接入 MCP 客户端

在 Claude Code、Codex、Cursor、OpenCode 等客户端的 MCP 配置中加入：

```json
{
  "mcpServers": {
    "tabbeam-browser": {
      "command": "npx",
      "args": ["-y", "tabbeam-browser", "mcp"]
    }
  }
}
```

如果使用源码或 Release 模式，也可以直接用 `node` 指向本地脚本：

```json
{
  "mcpServers": {
    "tabbeam-browser": {
      "command": "node",
      "args": ["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]
    }
  }
}
```

Windows 路径在 JSON 中需双反斜杠转义（如 `"C:\\path\\to\\tabbeam-browser\\daemon\\mcp.mjs"`）。

---

## 两个高频用法

### 单轮 `batch` 组合执行

多步固定流程不需要每次交互都等模型往返，一次 `batch` 串行跑完，`tabId` 自动往后传，默认只回传精简状态、`capture: true` 标记的结果和最后一步数据：

```json
{
  "steps": [
    { "action": "navigate", "args": { "url": "https://example.com/search", "newTab": true, "background": true } },
    { "action": "fill", "args": { "selector": "#query", "value": "tabbeam" } },
    { "action": "click", "args": { "selector": "#run-search" } },
    { "action": "evaluate", "args": { "code": "document.querySelector('#result').textContent" }, "capture": true },
    { "action": "finish_browser_work" }
  ]
}
```

### 前端连续动效采样与配方提取（`motion_observe`）

动效观察和具体交互动作完全解耦：先 `motion_observe(start)`，中间按网页需求自由组合 `click`、`hover`、`scroll` 或 `send_keys`，最后 `motion_observe(stop)`。探针按浏览器原生 `requestAnimationFrame`（60/120fps）记录逐帧曲线，同时自动抓取子树上的 CSS Transition 和 Web Animations API 参数（`duration_ms`、`delay_ms`、`easing`、`keyframes` 及触发时的 `scroll_y`），方便 AI 直接读懂并复刻动效：

```json
{
  "steps": [
    { "action": "motion_observe", "args": { "cmd": "start", "target": "main", "include_subtree": true } },
    { "action": "hover", "args": { "selector": ".hero-cta" } },
    { "action": "scroll", "args": { "delta_y": 1600, "steps": 25, "interval_ms": 35 } },
    { "action": "motion_observe", "args": { "cmd": "stop" } }
  ]
}
```

---

## 常见问题

**截图会不会很费 Token？** 日常读页面优先用 `snapshot`，它直接返回结构化文本，大页也只有 7.8 KB 左右。单次最多返回 400 个可交互节点，超出时回包带 `nodes_truncated: true` 和 `candidates_total`，aria 格式末尾还会多一行 `[truncated]`，这时用 `ref` 或 `find` 缩小范围再读。`screenshot` 把图片存到本地（默认 `<系统临时目录>/tabbeam-browser/`）并返回路径。只有模型进一步读取这张图片时，才会产生图片 Token。视觉布局、画布内容和截图验收可以使用它，页面结构读取不需要调用它。

**页面开了严格 CSP，JS 会被拦吗？** `snapshot`、`find`、`click`、`fill`、`read_page` 不依赖字符串求值，在 GitHub、Gmail、Notion 这类严格 CSP 页面上照常工作。`evaluate` 需要执行字符串，遇到禁止 `unsafe-eval` 的页面时会自动改走调试器的 `Runtime.evaluate`（不受页面 CSP 限制），执行完立即解除调试器，回包里带 `via: "cdp"`。

**它和通用 Browser Use 工具怎么选？** 需要复用日常 Chrome 的登录态、在后台运行、把固定步骤合并成一次调用，或观察网页动效时，Tabbeam 的路径更直接。需要内置浏览器、免扩展安装和免本地守护进程时，通用 Browser Use 工具的接入步骤更少。两者都能完成常见的导航、读取、填写和点击，差异主要在浏览器承载方式、上下文载荷、任务编排和动效调试能力。

**多个 Agent 同时用会不会串？** 每个 MCP 进程默认使用独立的 session，互不干扰，`finish_browser_work` 只清理自己开的临时页（借用页和 `mark_tab` 标记的页面保留）。需要多个任务共用同一批标签页时，设置同一个 `TABBEAM_BROWSER_SESSION`。

**`motion_observe` 为什么要前台标签页？** Chrome 会暂停后台标签页的 `requestAnimationFrame`，所以观察动效时用 `navigate` 的 `"background": false` 打开页面。对已打开的后台标签页，再 `navigate` 一次并传 `"background": false` 即可切到前台。

**Windows 上 MCP 报 `spawn npx ENOENT`？** 把配置改成 `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`。

**扩展错误页出现 `WebSocket connection to 'ws://127.0.0.1:10088/ws' failed: ERR_CONNECTION_REFUSED`？** 说明本机 daemon 没有在监听，扩展本身没坏。先运行第 1 步的启动命令并保持窗口打开，再点扩展弹窗里的「立即重连」。1.4.2 之后的版本会先探测 daemon，弹窗直接显示「守护进程未运行」。

**升级后怎么生效？** 重新运行 `npx -y tabbeam-browser@latest`（会刷新扩展目录），然后在 `chrome://extensions` 点一下 Tabbeam Browser 的刷新图标。

## 工具与配置

<details>
<summary>查看全部 30 个 MCP 工具</summary>

- **导航与标签管理**：`browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **读取、交互与编排**：`snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test`
- **按需调试器**：`hover`, `scroll`, `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`

</details>

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 监听地址（默认仅回环） |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | 每个 MCP 进程随机生成 | 默认会话名，也可显式设置为固定值以共享标签页 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用 Bearer Token |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | 配对凭证与同步扩展目录（可用于隔离或避开默认系统盘） |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<系统临时目录>/tabbeam-browser` | `screenshot` 与 `save_as_pdf` 默认输出目录 |

`TABBEAM_BROWSER_HOST` 和 `TABBEAM_BROWSER_PORT` 也可以使用旧名称 `LANBO_BRIDGE_HOST` 和 `LANBO_BRIDGE_PORT`。同名的新变量优先。`npm start`、`tabbeam-browser start` 和 MCP 会读取同一组配置。端口必须是 1 到 65535 的整数，端口已被占用时 daemon 会直接提示占用地址和可改用的变量。

守护进程默认拒绝跨站浏览器 `Origin` 请求及非 `application/json` 的 `POST /command`，扩展与守护进程之间使用 `0600` 本地配对 token，`network` 抓包自动脱敏常见鉴权头与敏感字段。

运行测试：

```bash
npm test
```

## License

[MIT](LICENSE)
