> **作者：Lanbo**
> [B站](https://space.bilibili.com/1280632999) · [抖音](https://v.douyin.com/Isl7QPpKZZ4/) · [爱发电](https://ifdian.net/a/Lanboo)

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser 给 MCP Agent 接上一份正在使用的 Chrome Profile。它由一个 MV3 扩展和一个本地 Node 守护进程组成，页面仍在你的 Chrome 里打开，登录态、Cookie 和已有扩展继续由 Chrome 管理。

它适合这样的工作流：Agent 找到已经登录的课程、作业、后台或管理页面，读取结构化快照，填写表单（包括 `<select>`、Shadow DOM、嵌套/跨域 iframe 与原生弹窗），点击操作，检查结果，再清理自己打开的临时页。多步固定流程可以交给一次 `batch` 或 `fill_form` 调用，减少模型往返和重复传输页面内容；需要还原网页交互时，可以用 `motion_observe` 采样滚动、悬停和点击触发的 CSS Transition、Web Animations API 与逐帧曲线。

页面读取默认返回紧凑结构化文本（支持 `viewport_only`、`collapse_repeats`、`delta` 增量对比与 `read_page` `mode: "structured"`），截图只在需要视觉信息时使用。新页面默认后台打开，不建立标签组，也不抢前台。日常 DOM 读写使用 `chrome.scripting`（无调试黄条），键鼠模拟、拖拽、文件上传、PDF、抓包和原始 CDP 在需要时才挂载 `chrome.debugger` 并立即解除。多个 Agent 并发操作同一个 Chrome Profile 时按各自 session 隔离临时页，前台可见页面还会显示各自带名字的 Figma 风格并发 AI 光标（默认开启、声音默认关闭、截图自动隐藏）。

### 核心能力与 v1.4.7 亮点

| 能力维度 | Tabbeam Browser 提供的路径 |
|---|---|
| 复用登录态与后台执行 | 复用当前 Chrome Profile，后台开页、不抢焦点、不建标签组，`finish_browser_work` 只清当前 session 临时页 |
| 复杂 DOM / 表单 / 弹窗 | 支持 `<select>`（含 `type: true` 真实键入）、Open/Closed Shadow DOM、同源与跨域 iframe（`@ef<frameId>-<n>`）、`fill_form`、遮挡检测、`handle_dialog`、`drag`、`wait_for_download` |
| 低 Token 读取与批处理 | `snapshot` 默认紧凑文本 + `viewport_only` + `collapse_repeats` + `delta`，`list_browser_tabs` 支持搜索分页，`batch` 单轮串起多步动作 |
| 动效采样与配方提取 | `motion_observe` 按 60/120fps 采样逐帧轨迹并抓取 CSS Transition / WAAPI 缓动曲线和关键帧 |
| 热重载与多会话 AI 光标 | `tabbeam-browser reload` / `POST /reload` / `--watch-ext` 秒级热重载扩展；默认开启按 session 隔离的并发 AI 光标（后台跳过渲染、截图自动隐藏） |

**简体中文** · [English](README.en.md)

开发、故障定位与复线规范见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，版本变更见 [CHANGELOG.md](CHANGELOG.md)。

---

## 实测对比

### 1. L1–L13（17 关）浏览器交互挑战赛（脚本 + AI 实测）

为验证真实交互能力（长表单、受控 `<select>`、Shadow DOM / Closed Shadow DOM、同源与嵌套跨域 iframe、后台页懒加载滚动、原生 JS 弹窗、严格 CSP、遮挡点击、Combobox 键入与拖拽、文件上传下载、`contenteditable` 及前端动效复刻），我们在本机同一台 macOS arm64 机器上对 7 款浏览器工具做了脚本驱动（3 轮）与 AI 驱动（`qy-ai/qy-deepseek-flash`）横向实测。

#### v1.4.6 七工具横向总榜（L1–L13，17 关，来源：[challenge-v1.4.6-matrix.md](docs/assets/challenge-v1.4.6-matrix.md)）

| 工具 | 脚本通过（全 3 轮） | 脚本总耗时 | AI 通过 | AI 总 Tokens | AI 总轮数 | AI 耗时 |
|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam v1.4.6** | **17/17** | 23,691.7 ms | **17/17** | **348,830** | **106** | 180,395.3 ms |
| **ego-browser** | **17/17** | 18,036.2 ms | 16/17 | 312,698 | 110 | 130,570.0 ms |
| **Playwright** | 16/17 | **9,954.1 ms** | 16/17 | 414,309 | 122 | 286,330.4 ms |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 16/17 | 512,410 | 117 | 195,727.6 ms |
| **Browser MCP** | 12/17 | 55,008.3 ms | 16/17 | 424,297 | 103 | 228,205.9 ms |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | 0/17 | 1,436,419 | 156 | 298,431.0 ms |
| **OpenCLI** | 0/17 | 185,216.5 ms | 0/17 | 40,211 | 16 | 219,385.0 ms |

#### v1.4.7 最新验证（来源：[challenge-v1.4.7-matrix.md](docs/assets/challenge-v1.4.7-matrix.md)）

- **Scripted（17 关 × 3 轮）**：**17/17** 通过，中位耗时 **24,759.6 ms**（135 calls，泄漏 Tab `0/0`）
- **DeepSeek（`qy-ai/qy-deepseek-flash`，17 关 × 1 轮）**：**17/17** 通过，耗时 **153,924.6 ms**，**437,539 tokens**（118 turns，泄漏 Tab `0/0`）
- **GPT-6.3 Astra（`qy-ai/gpt-6.3-astra`，痛点 4 关 L2 / L4 / L10 / L13 复测）**：**4/4** 通过，合计 **53,185 tokens / 238,762.3 ms**（对比 `v1.4.6` 同 4 关 `90,330 tokens / 479,233 ms`，Token 下降 **41.1%**，耗时砍半，其中 `L2` `<select> + type: true` 从 10 轮/1 次报错降到 **3 轮 0 报错 3,859 tokens**）

<details>
<summary>展开 AI 光标开销实测与 v1.4.0 协议层基准记录</summary>

### AI 光标 OFF vs ON 量化对比（Tabbeam v1.4.6，6 关代表集：L1/L2/L5/L9/L10/L13）

| 模式 / 配置 | 通过 | 中位耗时合计 | 相对 OFF 变化 |
|---|---:|---:|---:|
| 后台标签页 · Cursor OFF | 6/6 | 9,229.9 ms | — |
| 后台标签页 · Cursor ON（自动跳过渲染） | 6/6 | 9,462.7 ms | +2.5% |
| 前台可见 (`background: false`) · Cursor OFF | 6/6 | 3,511.7 ms | — |
| 前台可见 (`background: false`) · Cursor ON (Sound OFF) | 6/6 | 3,439.1 ms | -2.1% |
| 前台可见 (`background: false`) · Cursor ON + Demo Sound ON | 6/6 | 3,411.7 ms | -2.8% |

### 协议层控制变量基准（v1.4.0 历史基线）

同一台 macOS arm64 机器，访问本机 `127.0.0.1` 托管的同一份静态 HTML（连续 3 轮取中位数）：

![Tabbeam Browser 1.4.0 多维度控制变量基准对比](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/benchmark-overview.png)

- **30 卡片交互页**：`batch` 6 步 **512.3 ms**（4,567 B / 额外 RSS **49.0 MB**），5 步复放 **509.1 ms**（**602 B**）；逐条 `snapshot` 仅 **7.8 ms**。
- **256 KB 静态 GitHub 仓库页快照**：Tabbeam 1.4.0 **18.1 ms / 7,802 B (1.0x)**，对比 ego lite 2.3.1 (11,512 B, 1.48x)、Chrome DevTools MCP (19,112 B, 2.45x)、Vercel `agent-browser` CLI (23,902 B, 3.06x)、Kimi WebBridge (32,920 B, 4.22x)。

在本机跑 Tabbeam 协议层基准（支持 `--local-only` 和 `--url <url>`）：

```bash
npm run bench
```

</details>

---

## 安装与接入（3 步）

需要 Node.js 18+ 和 Google Chrome。

### 第 1 步：启动本地守护进程（三选一）

- **方式一：npm / npx（推荐）**，启动时会自动把扩展同步到 `~/.config/tabbeam-browser/extension` 并打印路径：
  ```bash
  npx -y tabbeam-browser@latest
  ```
- **方式二：下载 Release 压缩包**：前往 [Releases](https://github.com/Liset999/tabbeam-browser/releases) 下载 `tabbeam-browser-v*.zip` 解压后运行：
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **方式三：Git 克隆源码**（开发扩展时可加 `--watch-ext` 自动监听扩展目录热重载）：
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> 守护进程默认监听 `127.0.0.1:10088`，首次启动会自动生成本地配对文件 `pairing.local.json`（包含扩展连接的 `wsUrl`）。`start` 在前台运行，关掉终端窗口 daemon 会退出；日常使用建议后台常驻（macOS 用 `launchd`、Linux 用 `systemd`，Windows 可保持终端开启或用 `pm2`）。MCP 进程只负责转发请求，不会替你拉起 daemon。

### 第 2 步：在 Chrome 中导入扩展（必须）

1. 在目标 Chrome Profile 打开 `chrome://extensions`；
2. 打开右上角 **开发者模式**；
3. 点击 **加载已解压的扩展程序**，选择扩展目录：
   - 用 `npx` 安装的：选 `~/.config/tabbeam-browser/extension`（不确定路径可跑 `npx -y tabbeam-browser@latest extension-path` 查看）；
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

## 常用工作流与 CLI

### 单轮 `batch` 组合执行

多步固定流程不需要每次交互都等模型往返，一次 `batch` 串行跑完，`tabId` 自动往后传，支持 `compact: true` 与局部 `snapshot: true`：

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

动效观察和具体交互动作解耦：先 `motion_observe(start)`，中间按网页需求组合 `click`、`hover`、`scroll` 或 `send_keys`，最后 `motion_observe(stop)` 导出 60/120fps 曲线与 CSS Transition / WAAPI 参数：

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

### CLI 子命令

```bash
tabbeam-browser [start] [--watch-ext]  # 启动本地守护进程（可选自动监听扩展改动热重载）
tabbeam-browser reload                 # 触发已连接 Chrome 扩展热重载
tabbeam-browser mcp                    # 启动 MCP stdio 服务
tabbeam-browser extension-path         # 同步扩展到固定目录并打印路径
tabbeam-browser bench                  # 运行本机延迟与载荷基准测试
```

---

## 常见问题

**升级后怎么生效（不用手动去 chrome://extensions 点刷新）？**
先重启新版 daemon（`npx -y tabbeam-browser@latest` 会把新版扩展同步到 `~/.config/tabbeam-browser/extension`），然后运行 `npx -y tabbeam-browser@latest reload` 或 `curl -X POST http://127.0.0.1:10088/reload` 即可热重载扩展；仅当从 1.4.4 及更早版本首次升级到带热重载的版本时，需要最后手动点一次刷新。

**AI 光标会不会遮挡页面或污染截图？**
默认开启仅在前台标签页渲染 Figma 风格多会话指针（后台页自动跳过、零额外阻塞），扩展交互探针已排除 `[data-tabbeam-ui]`，`screenshot` 默认在截图前自动隐藏光标并在完成后恢复（如需把光标拍进截图可传 `include_cursor: true`）。想彻底关闭可在扩展弹窗关闭「AI Cursor」，或在调用参数里传 `cursor: false`。

**截图会不会很费 Token？**
日常读页面优先用 `snapshot`（默认返回紧凑结构化文本，支持 `viewport_only: true`、`collapse_repeats: true`、`delta: true`）或 `read_page(mode: "structured")`。`snapshot` 单次最多返回 400 个交互节点（超出时带 `nodes_truncated: true` 和 `[truncated]`），可用 `ref` 或 `find` 缩小范围。`screenshot` 默认写盘返回本地路径（支持 `full_page: true` 与最小化窗口自动降级 CDP），只有模型打开图片时才会产生视觉 Token。

**页面开了严格 CSP，JS 会被拦吗？**
`snapshot`、`find`、`click`、`fill`、`fill_form`、`read_page` 不依赖字符串求值，在 GitHub、Gmail、Notion 等严格 CSP 页面上照常工作；`evaluate` 遇到禁用 `unsafe-eval` 时会自动改走 CDP `Runtime.evaluate` 并立即解除调试器（回包带 `via: "cdp"`）。

**多个 Agent 同时用会不会串？**
每个 MCP 进程默认使用独立 session，`finish_browser_work` 只清理自己打开的临时页（借用页和 `mark_tab` 标记页保留）。需要多任务共享同一批标签页时，设置相同的 `TABBEAM_BROWSER_SESSION`。

**Windows 上 MCP 报 `spawn npx ENOENT`？**
把配置改成 `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`。

---

## 工具与配置

<details>
<summary>查看全部 34 个 MCP 工具</summary>

- **导航与标签管理**：`browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **读取、交互与编排**：`snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test`
- **按需调试器与文件**：`hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`

</details>

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 监听地址（默认仅回环） |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | 每个 MCP 进程随机生成 | 默认会话名，也可显式固定以共享标签页 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用 Bearer Token |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | 配对文件与同步扩展目录 |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | 默认截图与 PDF 输出目录（`0700`/`0600` 权限） |
| `TABBEAM_MCP_TOOLSET` | `full` | 设为 `slim` 只暴露高频核心 MCP 工具以进一步压缩上下文 |

同时兼容旧变量名 `LANBO_BRIDGE_HOST`、`LANBO_BRIDGE_PORT`、`LANBO_BRIDGE_SESSION`、`LANBO_BRIDGE_API_TOKEN`、`LANBO_BRIDGE_DATA_DIR`、`LANBO_BRIDGE_OUTPUT_DIR`，同名 `TABBEAM_BROWSER_*` 优先。

守护进程默认拒绝跨站浏览器 `Origin` 请求及非 `application/json` 的 `POST /command`，扩展与守护进程之间使用 `0600` 本地配对 token，`network` 抓包自动脱敏常见鉴权头与敏感字段。

运行测试：

```bash
npm test
```

## License

[MIT](LICENSE)
