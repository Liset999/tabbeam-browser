> **作者：Lanbo**
> [B站](https://space.bilibili.com/1280632999) · [抖音](https://v.douyin.com/Isl7QPpKZZ4/) · [爱发电](https://ifdian.net/a/Lanboo)

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser 把 MCP Agent 直接接到你正在用的 Google Chrome Profile 上。它由一个 MV3 扩展和本地 Node 守护进程组成，所有网页继续在你日常的 Chrome 里打开，登录态、Cookie 和已有扩展直接复用，不用另起一套 1 GB+ 的独立浏览器，也不建标签组、不抢前台焦点。

日常 DOM 读取与表单操作走 `chrome.scripting`（无调试黄条）；鼠标悬停/拖拽、真实键盘输入、文件上传、PDF 导出、网络抓包、JS 原生弹窗与原始 CDP 按需挂载 `chrome.debugger` 并在调用结束立刻卸载。每个 MCP 进程拥有独立 session，多 Agent 并发各自管理自己的后台临时页；前台可见页面还会按 session 显示带名称的并发 AI 光标（默认开启、声音默认关闭、截图自动隐藏）。

### 核心能力

| 能力维度 | 实现路径 |
|---|---|
| 复用登录态与会话隔离 | 复用现有 Chrome Profile，默认后台开页、`finish_browser_work` 仅清理本 session 临时页，不建标签组不抢焦点 |
| 全场景 DOM / 表单 / 弹窗 | 支持 `<select>`（含 `type: true` 真实键入）、Open / Closed Shadow DOM、同源与跨域 iframe（`@ef<frameId>-<n>`）、`fill_form`、遮挡检测、`handle_dialog`、`drag`、`wait_for_download` |
| 极致省 Token 与单轮批处理 | `snapshot` 默认返回紧凑文本并在大页 300 卡片起封顶 `11.5 KB`（支持 `viewport_only`、`collapse_repeats`、`delta`），`read_page(mode="structured")`，`list_browser_tabs` 搜索分页，`batch` 单轮串联多步 |
| 前端动效采样与复刻 | `motion_observe` 以 60/120fps 采样逐帧轨迹并提取 CSS Transition / WAAPI 参数与关键帧 |
| 热重载与并发 AI 光标 | `tabbeam-browser reload` / `POST /reload` / `--watch-ext` 秒级热重载；多会话独立 Figma 风格指针（后台自动跳过渲染、截图自动隐藏） |

**简体中文** · [English](README.en.md)

开发架构与故障排查见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## v1.5.0 架构升级与实测摘要

v1.5.0 将 MCP 工具、守护进程模块和动作安全策略收敛为可渐进启用的架构。

- **渐进式 MCP 工具暴露**：默认 `slim` 工具集暴露 26 个工具，也可选择 `core`、`slim`、`full` 三档。未激活的 Scenario Module 实现不注入模块工具 Schema；需要脚本能力时显式设置 `TABBEAM_MCP_CAPS=script`，按需启用 `run_script`。
- **守护进程侧 Scenario Module 协议**：模块运行在零权限 `node:vm` 沙箱中，扩展会用实时标签页 URL 核验精确 Origin，命令受能力白名单约束，连续失败后自动进入 `degraded` 并回退 core。内置 5 个官方模块 `form-ops`、`frontend-qa`、`scroll-collector`、`webmcp-bridge`、`api-spy`，并提供 `tabbeam module distill` 轨迹蒸馏编译器。
- **三档动作安全策略闸门**：`TABBEAM_ACTION_POLICY` 支持 `read-only`、`confirm-destructive`、`allow`，对 HTTP 原子命令、`batch`、`run_script` 和模块 bridge 的入口统一生效。
- **真实浏览器深水区加固**：后台标签滚动使用 MessageChannel 反限流，并在触底后通过单次 MutationObserver 提供 1000ms 宽限，不抢焦点且无调试黄条；`wake_tab` 与 `navigate(wake_background)` 支持后台或锁屏页的 CDP 解冻水合；`/reload` 提供 3 秒零闪断重连缓冲；`evaluate` 支持顶层 `await`，严格 CSP 路径单次经 CDP 执行；新增原生 `role=` 定位器、`fetch_with_cookies`、`observe_changes` 写后状态证据（含写前自动基线）、最小化窗口快速返回且有界超时的 `screenshot`，以及带 `createdNewTab` 的 `navigate` 回执。

### v1.5.0 实测摘要

以下结果来自独立验收，条件保持在各条中明确说明。

- 单元测试：`npm test` **178/178 全绿**。
- 单日常 Chrome 10-Agent 并发隔离压测：**10/10 通过**，耗时 **2.044s**，**0 串台、0 泄漏**，守护进程常驻内存约 **50.7 MB**。
- 17 关 AI 驱动 6 轮交错 A/B：模型为 `qy-ai/qy-deepseek-flash`，参数为 `--cursor on --post-action-diff`，使用默认组合栈。结果 **51/51（100%）通过**，**0 泄漏、0 超时、0 max_turns**；3 轮均值 **291.0k tokens / 69.7 轮**，单轮最低 **266,172 tokens**，默认单轮烟雾为 **67 轮**。相对关闭优化组，tokens **-34.32%**、轮数 **-37.43%**、p95 耗时 **-24.51%**。
- macOS 真锁屏黑屏态（`CGSSessionScreenIsLocked=true`）真实外网验证：`vercel.com`、`github.com/trending`、`bilibili.com` **3/3 通过**；`wake_background` 成功激活 visible，并完成快照、顶层 `await`、截屏（**199–849ms**）与后台滚动退出，**0 泄漏**。

---

## 实测对比

同一台 macOS arm64（Apple M1 Pro、Chrome 158、Node 22、同一 Chrome Profile），在本地服务上完成三组控制变量实测，每轮结束核验标签页归零：

### 1. 规模缩放与多步串联连续曲线（1.4.7 实测）

![Tabbeam Browser 核心性能与规模缩放连续曲线](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.4.7-curves.png)

- **3,000 卡片大页 `snapshot` 体积与耗时**：Tabbeam 1.4.7 从 300 卡片起返回体积直接封顶在 **11.5 KB**（耗时 **42.3 ms**），而 Playwright 涨到 **416.4 KB（36.2×）** / 111.5 ms，Chrome DevTools MCP 涨到 **436.3 KB（37.9×）** / 413.2 ms，ego-browser 涨到 **700.0 KB（60.8×）** / 336.8 ms。
- **1 → 12 步连续操作**：`batch` 固定 **1 次往返**，12 步返回载荷稳定在 **133 B**、耗时 **40.4 ms**；逐条调用随步数线性涨到 **774 B（5.8×）**、耗时 **221.3 ms（5.5×）**。

### 2. L1–L13（17 关）浏览器交互挑战赛（7 工具横向 + 内存占用）

![Tabbeam Browser L1–L13 能力通关矩阵与轻量优势](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/challenge-v1.4.7-overview.png)

| 工具 | 脚本通过（3 轮） | 脚本耗时 | 脚本返回载荷 | AI 通过 | AI 耗时 | AI 总 Tokens |
|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam Browser 1.4.7** | **17/17** | 24,759.6 ms | **43.1 KB (1.0×)** | **17/17** | 153,924.6 ms | 437,539 |
| **ego-browser** | **17/17** | 18,036.2 ms | 452.9 KB (10.5×) | 16/17 | 130,570.0 ms | 312,698 |
| **Playwright** | 16/17 | **9,954.1 ms** | 247.4 KB (5.7×) | 16/17 | 286,330.4 ms | 414,309 |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 574.3 KB (13.3×) | 16/17 | 195,727.6 ms | 512,410 |
| **Browser MCP** | 12/17 | 55,008.3 ms | — | 16/17 | 228,205.9 ms | 424,297 |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | — | 0/17 | 298,431.0 ms | 1,436,419 |
| **OpenCLI** | 0/17 | 185,216.5 ms | — | 0/17 | 219,385.0 ms | 40,211 |

- **唯一双全通**：Tabbeam 1.4.7 在脚本（3 轮）和 DeepSeek AI（`qy-ai/qy-deepseek-flash`）下均 **17/17** 全通且 **0 泄漏标签页**；用 `qy-ai/gpt-6.3-astra` 实测 L2/L4/L10/L13 四道高难关合计仅 **53.2k tokens**（其中 L2 受控表单 **3 轮 / 3.9k tokens** 一次过）。
- **常驻额外内存（RSS）**：Tabbeam 仅需 **49 MB（1 进程）**，相比 Chrome DevTools MCP（701 MB，14.3×，8 进程）、ego lite（1,143 MB，23.3×，19 进程）与 agent-browser CLI（1,344 MB，27.4×，13 进程）节省 **14×–27×**。

<details>
<summary>查看 L1–L13 全部 17 关设置与判分规则</summary>

挑战服务端为每关随机生成运行实例与目标校验值，操作完成后请求 `/api/grade` 按服务端真实状态判分；脚本模式对每关连续运行 3 轮取中位数，AI 模式由模型自主调用工具完成全流程，结束后核验无残留挑战标签页。

| 关号 | 名称 | 考察能力与通关条件 |
|---|---|---|
| `L1` | `L1_long_form` | 长动态表单填写、联动展开隐藏字段与提交校验重试 |
| `L2` | `L2_controlled_input` | React 风格受控输入框与 `<select>` 事件派发及状态联动 |
| `L3a` | `L3a_shadow_dom` | Open Shadow DOM 内部节点定位、读写与提交 |
| `L3b` | `L3b_iframe_same_origin` | 同源 `iframe` 跨文档表单交互 |
| `L3c` | `L3c_iframe_cross_origin` | 跨域 `iframe` 隔离边界下的表单穿透与提交 |
| `L4` | `L4_async_lazy` | 异步数据加载等待、Toast 状态捕捉与懒加载长列表滚动到底 |
| `L5` | `L5_strict_csp` | 禁用 `unsafe-eval` 的严格 CSP 页面 JS 求值与回执读取 |
| `L6` | `L6_large_list` | 3,000 条大列表下精准筛选、定位与交互 |
| `L7` | `L7_new_tab` | `target=_blank` 弹出新标签页后的跨页读取与生命周期清场 |
| `L8a` | `L8a_file_upload` | `input[type=file]` 本地文件上传与服务端校验 |
| `L8b` | `L8b_js_dialog` | 原生 `window.confirm` 阻塞弹窗拦截与应答后继续流程 |
| `L8c` | `L8c_contenteditable` | `contenteditable` 富文本编辑器内容输入与状态保存 |
| `L9` | `L9_occluded_click` | 模态遮罩层遮挡检测、关闭遮挡再点击真实按钮 |
| `L10` | `L10_combobox_drag` | 键盘驱动搜索式 Combobox 下拉选择与范围滑块真实拖拽 |
| `L11` | `L11_download_flow` | 触发文件导出、等待 Chrome 下载完成并校验文件名/内容 |
| `L12` | `L12_closed_shadow_nested_iframe` | SPA 路由切换 + 多层嵌套 iframe + Closed Shadow DOM 组合穿透 |
| `L13` | `L13_frontend_replicate` | 读取设计令牌 + Hover 显隐捕获 + WAAPI 动效参数提取与复刻验证 |

</details>

---

## 安装与接入（3 步）

需要 Node.js 18+ 和 Google Chrome。

### 第 1 步：启动本地守护进程（三选一）

- **方式一：npm / npx（推荐）**，启动时自动将扩展同步到 `~/.config/tabbeam-browser/extension` 并打印路径：
  ```bash
  npx -y tabbeam-browser@latest
  ```
- **方式二：下载 Release 压缩包**：前往 [Releases](https://github.com/Liset999/tabbeam-browser/releases) 下载 `tabbeam-browser-v*.zip` 解压后运行：
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **方式三：Git 克隆源码**（改扩展代码时可加 `--watch-ext` 自动热重载）：
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> 守护进程默认监听 `127.0.0.1:10088`，首次启动自动生成包含 `wsUrl` 的 `pairing.local.json`。`start` 在前台运行，关闭终端后 daemon 退出；日常使用建议常驻后台（macOS 用 `launchd`、Linux 用 `systemd`，Windows 保持终端开启或使用 `pm2`）。MCP 进程只转发请求，不会自动拉起 daemon。

### 第 2 步：在 Chrome 中导入扩展（必须）

1. 在目标 Chrome Profile 打开 `chrome://extensions`；
2. 打开右上角 **开发者模式**；
3. 点击 **加载已解压的扩展程序**，选择扩展目录：
   - 用 `npx` 安装的：选 `~/.config/tabbeam-browser/extension`（不确定路径可跑 `npx -y tabbeam-browser@latest extension-path` 查看）；
   - 用 Release / Git 安装的：选项目目录下的 `extension/`。

导入后扩展自动读取本地配对文件连接（仅在单个目标 Profile 加载，避免多 Profile 争抢端口）。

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

源码或 Release 模式也可直接用 `node` 指向本地脚本：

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

多步流程不用每步都等模型往返，一次 `batch` 串行跑完，`tabId` 自动往后传，支持 `compact: true` 与局部 `snapshot: true`：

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

动效观察和交互动作完全解耦：先 `motion_observe(start)`，中间按网页需要组合 `click`、`hover`、`scroll` 或 `send_keys`，最后 `motion_observe(stop)` 导出 60/120fps 曲线与 CSS Transition / WAAPI 参数：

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
tabbeam-browser status                 # 查看守护进程与扩展连接状态
tabbeam-browser doctor                 # 诊断端口、配置目录和扩展加载路径
tabbeam-browser mcp                    # 启动 MCP stdio 服务
tabbeam-browser extension-path         # 同步扩展到固定目录并打印路径
tabbeam-browser bench                  # 运行本机延迟与载荷基准测试
```

---

## 常见问题

**升级后怎么生效？**
重启新版 daemon（`npx -y tabbeam-browser@latest` 会刷新 `~/.config/tabbeam-browser/extension`），然后执行 `npx -y tabbeam-browser@latest reload` 或 `curl -X POST http://127.0.0.1:10088/reload` 热重载扩展。

**AI 光标会不会遮挡页面或污染截图？**
默认仅在前台可见标签页渲染多会话 Figma 风格指针（后台页跳过渲染、零阻塞），快照与交互探针已排除 `[data-tabbeam-ui]`，`screenshot` 默认在截图前自动隐藏光标并在结束后恢复（需要拍进光标可传 `include_cursor: true`）。可在扩展弹窗关闭「AI Cursor」，或在调用时传 `cursor: false`。

**截图会不会很费 Token？**
日常读页面用 `snapshot`（紧凑文本、支持 `viewport_only` / `collapse_repeats` / `delta`，单次最多 400 个交互节点并带截断标记）或 `read_page(mode: "structured")`。`screenshot` 写盘返回路径（支持 `full_page: true` 与最小化窗口自动降级 CDP），只有模型主动读取图片文件时才计入视觉 Token。

**页面开了严格 CSP，JS 会被拦吗？**
`snapshot`、`find`、`click`、`fill`、`fill_form`、`read_page` 不依赖字符串求值，在严格 CSP 页面上照常工作；`evaluate` 遇到禁用 `unsafe-eval` 时自动改走 CDP `Runtime.evaluate` 并立即解除调试器（回包带 `via: "cdp"`）。

**多个 Agent 同时用会不会串？**
每个 MCP 进程默认使用独立 session，`finish_browser_work` 只清理自己打开的临时页（借用页和 `mark_tab` 标记页保留）。需要共享同一批标签页时，设置相同的 `TABBEAM_BROWSER_SESSION`。

**Windows 上 MCP 报 `spawn npx ENOENT`？**
把配置改成 `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`。

---

## 工具与配置

<details>
<summary>查看 MCP 工具与按需能力</summary>

- **导航与标签管理**：`browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **读取、交互与编排**：`snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **按需调试器与文件**：`hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`, `screenshot`, `motion_observe`, `motion_test`
- **Scenario Module 管理**：`modules_list`, `modules_search`, `modules_activate`, `modules_deactivate`；模块工具仅在激活后注入

</details>

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 监听地址（默认仅回环） |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | 每个 MCP 进程随机生成 | 默认会话名，可显式固定以共享标签页 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用 Bearer Token |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | 配对文件与同步扩展目录 |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | 默认截图与 PDF 输出目录（`0700`/`0600` 权限） |
| `TABBEAM_MCP_TOOLSET` | `slim` | `core`、`slim`、`full` 三档工具集；默认 slim 暴露 26 个工具 |
| `TABBEAM_MCP_CAPS` | *(空)* | 逗号分隔的按需能力；设置 `script` 后启用 `run_script` |
| `TABBEAM_ACTION_POLICY` | `allow` | 动作策略闸门：`read-only`、`confirm-destructive`、`allow` |

同时兼容旧变量名 `LANBO_BRIDGE_*`，同名 `TABBEAM_BROWSER_*` 优先。

守护进程拒绝跨站浏览器 `Origin` 请求及非 `application/json` 的 `POST /command`，扩展与守护进程之间使用 `0600` 本地配对 token，`network` 抓包自动脱敏常见鉴权头与敏感字段。

```bash
npm test
```

## License

[MIT](LICENSE)
