<div align="center">

<img src="https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/logo.png" width="96" height="96" alt="Tabbeam Browser Logo" />

# Tabbeam Browser

**把 AI Agent 直接接入你日常正在用的 Google Chrome — 复用登录态、零调试黄条、50 MB 常驻内存、支持真锁屏与 10-Agent 并发隔离**

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![Tests](https://img.shields.io/badge/Tests-178%2F178%20passing-10B981?style=flat-square)](test/)
[![License MIT](https://img.shields.io/badge/License-MIT-3D7BFF?style=flat-square)](LICENSE)

**简体中文** · [English](README.en.md)

[实测数据](#实测数据) · [为什么选 Tabbeam](#为什么选-tabbeam) · [60 秒快速上手](#60-秒快速上手) · [架构与安全](#v150-架构与安全模型) · [Scenario Modules](#scenario-modules) · [FAQ](#常见问题)

</div>

---

Tabbeam Browser 由一个轻量 Chrome MV3 扩展与本地 Node 守护进程（`127.0.0.1:10088`）组成。它把 Claude Code、Codex、Cursor、OpenCode、Antigravity 等 MCP Agent 直接接入你正在使用的 Chrome Profile——**不另起 1 GB+ 独立浏览器、不丢登录态和扩展、不建标签组、不抢前台焦点**。

日常 DOM 读取与表单交互全部走 `chrome.scripting`（**无调试黄条**）；仅在悬停、拖拽、真实键入、上传、导出 PDF、抓包或严格 CSP 求值时按需挂载 `chrome.debugger` 并在调用结束立即卸载。

---

## 实测数据

> 同机控制变量实测（Apple M1 Pro / macOS arm64 / Chrome 158 / Node 22 / 同一 Chrome Profile），每轮结束核验标签页零泄漏。

![Tabbeam Browser v1.5.0 17 关 AI 基准与组合栈消融实测](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.0-ablation.png)

![Tabbeam Browser v1.5.0 架构轻量优势与真实外网深水区加固](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.0-overview.png)

- **17 关 AI 基准唯一连续 3 轮 17/17 全通**：在 6 轮交错对照 A/B（`DeepSeek-V4.1-Flash-1017`，`--cursor on --post-action-diff`，每组连跑 3 轮 × 17 关）中，`v1.5.0` 默认组合栈达成 **17/17（连续 3/3 轮全通，共 51 关次零失败）**、**0 泄漏、0 超时、0 max_turns**；单轮均值 **291.0k tokens / 69.7 轮**（单轮最低 **266.2k tokens**，默认无参烟雾 **67 轮**），相对关闭组 tokens **-34.32%**、轮数 **-37.43%**、p95 耗时 **-24.51%**，9/9 晋级门槛全过。
- **14×–26× 内存优势 + 10-Agent 并发零串台**：单日常 Chrome 10-Agent 并发压测 **10/10（2.044s）**、**0 串台、0 泄漏**，守护进程常驻内存仅 **50.7 MB**（1 进程）。
- **真实外网深水区加速与真锁屏可用**：`bilibili.com` 后台 `scroll` 从 `1,673ms → 29ms`（**57.7×**），`github.com/trending` Shadow DOM `snapshot`（1,389 候选节点）从 `2,749ms → 455ms`（**6.0×**）；macOS 真锁屏黑屏态（`CGSSessionScreenIsLocked=true`，桌面 GUI 自动化完全阻断）下 `vercel.com`、`github.com/trending`、`bilibili.com` **3/3 全通**（截屏 **199–849ms**，**0 泄漏**）。

---

## 为什么选 Tabbeam

| 维度 | **Tabbeam v1.5.0** | Playwright MCP | Chrome DevTools MCP | ego-browser | Browser MCP |
|---|---|---|---|---|---|
| 复用日常 Chrome 登录态与扩展 | **原生复用** | 需另起实例 | 需调试端口 | 独立浏览器 | 复用扩展 |
| 额外常驻内存（RSS） | **50.7 MB (1 进程)** | 独立浏览器 | 701 MB (8 进程) | 1,143 MB (19 进程) | 独立进程 |
| 日常 DOM 读写无调试黄条 | **无黄条**（按需 CDP） | 独立窗口 | 全程调试态 | 独立窗口 | 全程调试态 |
| 单浏览器多 Agent 并发隔离 | **10/10 零串台** | 需多实例 | 单实例易冲突 | 多窗口开销大 | 单会话 |
| macOS 锁屏/后台可用性 | **3/3 真锁屏通过** | 依赖无头/登录 | 受后台节流 | 受前台限制 | 受后台节流 |
| 17 关 AI 通关率与 Token（DeepSeek） | **17/17 × 3 轮 (291.0k 均 / 266.2k 最佳)** | 16/17 (414.3k) | 16/17 (512.4k) | 16/17 (312.7k) | 16/17 (424.3k) |

---

## 60 秒快速上手

环境要求：**Node.js 18+** 与 **Google Chrome**。

### 第 1 步：启动本地守护进程

```bash
# 方式一：npx（推荐，自动同步扩展到 ~/.config/tabbeam-browser/extension 并打印路径）
npx -y tabbeam-browser@latest
```

<details>
<summary>其他安装方式（GitHub Release 压缩包 / Git 源码）</summary>

- **GitHub Release**：从 [Releases](https://github.com/Liset999/tabbeam-browser/releases) 下载 `tabbeam-browser-v*.zip`，解压后执行：
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **Git 源码**（开发扩展时可加 `--watch-ext` 自动热重载）：
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> 守护进程默认监听 `127.0.0.1:10088`，首次启动自动生成含 `wsUrl` 与本地 token 的 `pairing.local.json`。日常建议配合 `launchd`（macOS）、`systemd`（Linux）或 `pm2`（Windows）后台常驻。

</details>

### 第 2 步：在 Chrome 中加载扩展

1. 在你的目标 Chrome Profile 打开 `chrome://extensions`；
2. 打开右上角 **开发者模式**；
3. 点击 **加载已解压的扩展程序**，选择：
   - `npx` 安装：`~/.config/tabbeam-browser/extension`（不确定可运行 `npx -y tabbeam-browser@latest extension-path`）；
   - Release / Git 安装：仓库下的 `extension/` 目录。

加载后扩展会自动读取本地配对文件完成连接（请仅在单个目标 Profile 加载）。

### 第 3 步：接入 MCP 客户端

在 Claude Code、Codex、Cursor、OpenCode、Antigravity 等客户端的 MCP 配置中加入：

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

> 源码/Release 部署可直接将 `command` 设为 `"node"`，`args` 设为 `["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]`；Windows 如遇 `spawn npx ENOENT`，改为 `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`。

---

## v1.5.0 架构与安全模型

```text
┌───────────────────────────┐      stdio MCP (26 slim tools / 0 inactive module schema)
│ Claude / Codex / Cursor / │ ──────────────────────────────────────────────────────────┐
│ OpenCode / Antigravity    │                                                           ▼
└───────────────────────────┘                                          ┌──────────────────────────────────┐
                                                                       │ Local Daemon (127.0.0.1:10088)   │
  ┌──────────────────────────────────────────────────────────┐   WS    │ • 3-Tier Action Policy Gate      │
  │ Daily Google Chrome Profile (MV3 Extension)              │◄───────►│ • Progressive Toolset / Caps     │
  │ • chrome.scripting (no yellow debugger banner)           │  0600   │ • Zero-Privilege node:vm Modules │
  │ • On-demand chrome.debugger (auto-detach after call)     │  token  │ • 3s /reload Reconnect Buffer    │
  │ • Per-session tab isolation + Figma-style AI Cursor      │         └──────────────────────────────────┘
  └──────────────────────────────────────────────────────────┘
```

- **渐进式 MCP 工具暴露**：默认 `TABBEAM_MCP_TOOLSET=slim` 暴露 **26 个核心高频工具**（可选 `core` / `slim` / `full`），未激活的 Scenario Module **零 Schema 注入**；脚本编排按需通过 `TABBEAM_MCP_CAPS=script` 显式开启 `run_script`。
- **统一三档动作安全策略闸门**：`TABBEAM_ACTION_POLICY` 支持 `read-only`、`confirm-destructive`、`allow`，跨 HTTP 原子命令、`batch`、`run_script` 与模块 bridge 统一生效；策略校验以扩展 `list_tabs` 实时 URL 核验真实 Origin，防止伪造与绕过。
- **真实浏览器深水区加固**：
  - 后台标签 `scroll` 走 `MessageChannel` 反限流，触底连续无进展自动触发单次 `MutationObserver` **1000ms 宽限**（`stall_grace_ms: 0` 可关闭），不抢前台、无黄条；
  - `wake_tab` 与 `navigate(wake_background: true)` 通过瞬时 CDP 生命周期解冻唤醒后台/锁屏标签页；
  - `evaluate` 原生支持顶层 `await`（普通页与严格 CSP 的 CDP 路径均保证单次执行）；
  - 新增原生 `role=` 定位器、`fetch_with_cookies`、`observe_changes` 写后证据（自动写前基线）、`/reload` 3 秒无损重连缓冲、最小化窗口快速失败且有界超时的 `screenshot`，以及 `navigate` 的 `createdNewTab` 回执。

---

## Scenario Modules

v1.5.0 在守护进程侧引入了零权限 `node:vm` 沙箱协议（无 `fs` / `child_process` / `process` 权限，仅可经白名单能力桥调用当前核验 Origin 的浏览器动作，连续失败自动降级 `degraded` 回退 core）：

| 内置模块 | 适用场景 | 触发方式 |
|---|---|---|
| `form-ops` | 复杂动态表单、受控组件与校验重试 | `modules_activate` 按需加载 |
| `frontend-qa` | 视觉/样式/动效与前端交互巡检 | `modules_activate` 按需加载 |
| `scroll-collector` | 懒加载长列表分页采集与去重 | `modules_activate` 按需加载 |
| `webmcp-bridge` | 桥接站点声明的 WebMCP 能力 | `modules_activate` 按需加载 |
| `api-spy` | 按需监听与汇总页面接口请求/响应 | `modules_activate` 按需加载 |

还支持使用轨迹蒸馏编译器将真实交互录制一键生成本地 Scenario Module：

```bash
tabbeam-browser module distill <trace.json> --out <module-dir>
```

---

## 常用工作流与 CLI

### 单轮 `batch` 组合执行

多步操作一次 MCP 往返串行跑完，`tabId` 自动向下游透传，支持 `compact: true` 与局部 `capture` / `snapshot`：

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

### 前端动效采样与配方提取（`motion_observe`）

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
tabbeam-browser [start] [--watch-ext]     # 启动守护进程（可选自动监听扩展改动热重载）
tabbeam-browser reload                    # 触发已连接 Chrome 扩展热重载（3s 零闪断缓冲）
tabbeam-browser status                    # 查看守护进程与扩展连接状态
tabbeam-browser doctor                    # 诊断端口、配置目录与扩展路径
tabbeam-browser mcp                       # 启动 MCP stdio 服务
tabbeam-browser extension-path            # 同步扩展到固定目录并打印路径
tabbeam-browser module distill --help     # 轨迹蒸馏为 Scenario Module
tabbeam-browser bench                     # 运行本机延迟与载荷基准测试
```

---

## 详细基准、工具清单与 FAQ

<details>
<summary><strong>展开查看：17 关 7 工具横向挑战赛总表与 L1–L13 全部关卡规则（v1.5.0 实测）</strong></summary>

| 工具 | 脚本通过（3 轮） | 脚本中位耗时 | 脚本返回载荷 | AI 通过 | AI 总 Tokens |
|---|---:|---:|---:|---:|---:|
| **Tabbeam Browser v1.5.0** | **17/17 (3/3 轮)** | **15,232.2 ms** | **45.0 KB (1.0×)** | **17/17 (3/3 轮)** | **291,000 均 / 266,172 最佳** |
| **ego-browser** | 17/17 | 18,036.2 ms | 452.9 KB (10.1×) | 16/17 | 312,698 |
| **Playwright** | 16/17 | 9,954.1 ms | 247.4 KB (5.5×) | 16/17 | 414,309 |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 574.3 KB (12.8×) | 16/17 | 512,410 |
| **Browser MCP** | 12/17 | 55,008.3 ms | — | 16/17 | 424,297 |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | — | 0/17 | 1,436,419 |
| **OpenCLI** | 0/17 | 185,216.5 ms | — | 0/17 | 40,211 |

> Tabbeam `v1.5.0` 另实测：12 步串联 `batch(compact: true)` 单轮耗时 **50.4 ms**、载荷 **472 B**；3,000 卡片大页 `snapshot` 载荷封顶 **23.2 KB**；原始脚本回执存档于 [challenge-scripted-tabbeam-v1.5.0.json](docs/assets/challenge-scripted-tabbeam-v1.5.0.json)。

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

<details>
<summary><strong>展开查看：完整 MCP 工具清单与环境变量配置</strong></summary>

- **导航与标签管理**：`browser_status`, `navigate`, `wake_tab`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **读取、交互与编排**：`snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **按需调试器与文件**：`hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`, `screenshot`, `motion_observe`, `motion_test`
- **Scenario Module 管理**：`modules_list`, `modules_search`, `modules_activate`, `modules_deactivate`（未激活模块零 Schema 注入）

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 监听地址（默认仅回环） |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | 每个 MCP 进程随机生成 | 默认会话名，可显式固定以共享标签页 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用 Bearer Token |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | 配对文件与同步扩展目录 |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | 默认截图与 PDF 输出目录（`0700`/`0600` 权限） |
| `TABBEAM_MCP_TOOLSET` | `slim` | `core`、`slim`、`full` 三档工具集；默认 `slim` 暴露 26 个工具 |
| `TABBEAM_MCP_CAPS` | *(空)* | 逗号分隔按需能力；设置 `script` 启用 `run_script` |
| `TABBEAM_ACTION_POLICY` | `allow` | 动作策略闸门：`read-only`、`confirm-destructive`、`allow` |

> 兼容旧变量名 `LANBO_BRIDGE_*`，同名 `TABBEAM_BROWSER_*` 优先。守护进程拒绝跨站浏览器 `Origin` 请求及非 `application/json` 的 `POST /command`，扩展与守护进程间使用 `0600` 配对 token，`network` 抓包自动脱敏鉴权头与敏感字段。

</details>

### 常见问题

- **升级后如何秒级生效？** 重启新版 daemon（`npx -y tabbeam-browser@latest` 自动刷新扩展目录），执行 `npx -y tabbeam-browser@latest reload` 或 `POST http://127.0.0.1:10088/reload`，3 秒重连缓冲保证不掉线。
- **AI 光标会遮挡页面或污染截图吗？** 仅在前台可见页渲染（后台页跳过），DOM 快照已排除 `[data-tabbeam-ui]`，`screenshot` 默认自动隐藏光标并在结束后恢复（需拍入可传 `include_cursor: true`）。
- **页面开启严格 CSP 会拦截 JS 吗？** `snapshot`、`find`、`click`、`fill`、`fill_form`、`read_page` 不依赖字符串求值；`evaluate` 遇到 `unsafe-eval` 限制时自动降级 CDP `Runtime.evaluate` 单次执行并立刻卸载调试器（返回 `via: "cdp"`）。
- **多个 Agent 同时用会串台吗？** 每个 MCP 进程拥有独立 session，`finish_browser_work` 只清理本 session 临时页（保留借用页与 `mark_tab` 标记页）。

---

<div align="center">

开发架构见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) · 完整变更见 [CHANGELOG.md](CHANGELOG.md) · 本地验证 `npm test`

作者：**Lanbo**（[B站](https://space.bilibili.com/1280632999) · [抖音](https://v.douyin.com/Isl7QPpKZZ4/) · [爱发电](https://ifdian.net/a/Lanboo)） · Licensed under [MIT](LICENSE)

</div>
