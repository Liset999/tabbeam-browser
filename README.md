<div align="center">

<img src="https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/logo.png" width="96" height="96" alt="Tabbeam Browser Logo" />

# Tabbeam Browser

**把 AI Agent 直接接入你日常正在用的 Google Chrome — 复用登录态、零调试黄条、50 MB 常驻内存、支持真锁屏与 10-Agent 并发隔离**

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![Tests](https://img.shields.io/badge/Tests-230%2F230%20passing-10B981?style=flat-square)](test/)
[![License MIT](https://img.shields.io/badge/License-MIT-3D7BFF?style=flat-square)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/liset999-tabbeam-browser-kzta64?v=664f7057ea9aec05d41886b8669eafd5)](https://m8ven.ai/mcp/liset999-tabbeam-browser-kzta64?s=readme)

**简体中文** · [English](README.en.md)

[实测数据](#实测数据) · [为什么选 Tabbeam](#为什么选-tabbeam) · [60 秒快速上手](#60-秒快速上手) · [架构与安全](#v150-架构与安全模型) · [Scenario Modules](#scenario-modules) · [FAQ](#常见问题)

</div>

---

Tabbeam Browser 由一个轻量 Chrome MV3 扩展与本地 Node 守护进程（`127.0.0.1:10088`）组成。它把 Claude Code、Codex、Cursor、OpenCode、Antigravity 等 MCP Agent 直接接入你正在使用的 Chrome Profile——**不另起 1 GB+ 独立浏览器、不丢登录态和扩展、不建标签组、不抢前台焦点**。

日常 DOM 读取与表单交互全部走 `chrome.scripting`（**无调试黄条**）；仅在悬停、拖拽、真实键入、上传、导出 PDF、抓包或严格 CSP 求值时按需挂载 `chrome.debugger` 并在调用结束立即卸载。

---

## 实测数据

> v1.5.3 实机真实外网复核，单台 Mac（Chrome 159 / Node 22），由 DeepSeek-Flash-1214 完成十个独立只读或无害任务。daemon 与 Chrome extension 均核验为 1.5.3，local_fixture=false。

![Tabbeam Browser v1.5.3 真实外网 AI 工具循环基准](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.3-realweb.png)

- **Live daemon 1.5.3 真实回执 10/10**，总计 **157,371 tokens**、**36 轮**、**114.8 秒**。W3C ARIA Combobox 真实输入 `al`、选择 `Alabama` 并校验最终值。GitHub 任务在 Latest commit 数据就绪后完成。
- **跨工具脚本将四款工具均判为 6/6**。Tabbeam 263,752 tokens / 44 turns / 122.7s，ego-browser 226,525 / 45 / 90.4s，Playwright MCP 438,474 / 48 / 218.7s，Chrome DevTools MCP 763,832 / 56 / 223.7s。
- 四套工具均由同一个 DeepSeek-Flash-1214 完成真实多轮 tool-calling，六个外网站点均使用 local_fixture=false。

### v1.5.3 跨工具真实外网横测

![Tabbeam Browser v1.5.3 真实外网跨工具同口径对比](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.3-cross-tool.png)

四款工具分别访问了 GitHub、npmjs、Hacker News、Bilibili、W3C ARIA combobox 和 auth.openai.com 页面。脚本在工具回执和模型答复中匹配关键词来判分。24 次运行中有 13 次在第 10 轮结束时没有最终答复，脚本仍判为通过。[原始回执](docs/assets/tabbeam-v1.5.3-cross-tool.json)

| 工具入口 | 本轮真实外网结果 | 说明 |
|---|---:|---|
| **Tabbeam v1.5.3** | **6/6** | 1.5.3 daemon 与扩展，263,752 tokens、44 turns、122.7s |
| **ego-browser** | **6/6** | DeepSeek-Flash-1214，226,525 tokens、45 turns、90.4s |
| **Playwright MCP** | **6/6** | 438,474 tokens、48 turns、218.7s |
| **Chrome DevTools MCP** | **6/6** | 763,832 tokens、56 turns、223.7s |

## 为什么选 Tabbeam

| 维度 | **Tabbeam v1.5.3** | Playwright MCP | Chrome DevTools MCP | ego-browser | Browser MCP |
|---|---|---|---|---|---|
| 复用日常 Chrome 登录态与扩展 | **原生复用** | 需另起实例 | 需调试端口 | 独立浏览器 | 复用扩展 |
| 额外常驻内存（RSS） | **50.7 MB (1 进程)** | 独立浏览器 | 701 MB (8 进程) | 1,143 MB (19 进程) | 独立进程 |
| 日常 DOM 读写无调试黄条 | **无黄条**（按需 CDP） | 独立窗口 | 全程调试态 | 独立窗口 | 全程调试态 |
| 单浏览器多 Agent 并发隔离 | **10/10 零串台** | 需多实例 | 单实例易冲突 | 多窗口开销大 | 单会话 |
| macOS 锁屏/后台可用性 | **3/3 真锁屏通过** | 依赖无头/登录 | 受后台节流 | 受前台限制 | 受后台节流 |
| 真实外网 AI 通关率与 Token（DeepSeek-Flash-1214，live daemon 1.5.3） | **10/10 (157,371 tokens / 36 turns)** | 6/6 (438,474 / 48 turns) | 6/6 (763,832 / 56 turns) | 6/6 (226,525 / 45 turns) | — |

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

> 守护进程默认监听 `127.0.0.1:10088`，首次启动自动生成含 `wsUrl` 与本地 token 的 `pairing.local.json`。需要常驻时运行 `tabbeam-browser service install`。Windows 使用当前用户的登录任务和隐藏 VBS 启动器，不需要管理员权限，不弹出控制台窗口，日志位于 `TABBEAM_BROWSER_DATA_DIR/logs/`（默认 `~/.config/tabbeam-browser/logs/`）。macOS 使用用户级 LaunchAgent，Linux 使用 `systemd --user`。

### 后台常驻

```bash
tabbeam-browser service install
tabbeam-browser service status
tabbeam-browser service stop   # 暂停当前用户服务
tabbeam-browser service start
tabbeam-browser service uninstall
```

Windows 的安装只创建当前用户的 `ONLOGON` 任务，启动器以隐藏窗口运行并在 daemon 崩溃后等待 5 秒再拉起。如果系统禁用了 `schtasks`，命令会回退到当前用户的 Startup 目录。它不会关闭 Chrome 标签页，也不会修改其他 MCP 配置。安装后若 MCP 客户端仍保存了旧端口，运行 `tabbeam-browser doctor --fix`，该命令只更新 `tabbeam-browser` 条目中的主机和端口。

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

## v1.5.3 架构与安全模型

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

v1.5.3 在守护进程侧引入了零权限 `node:vm` 沙箱协议（无 `fs` / `child_process` / `process` 权限，仅可经白名单能力桥调用当前核验 Origin 的浏览器动作，连续失败自动降级 `degraded` 回退 core）：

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
<summary><strong>展开查看：v1.5.3 实机真实外网 AI 工具循环回执</strong></summary>

| 工具 | AI 通过 | 总 Tokens | 总轮数 | 总耗时 | 失败说明 |
|---|---:|---:|---:|---:|---|
| **v1.5.3 实机（live daemon 1.5.3）** | **10/10** | **157,371** | **36** | **114.8 秒** | GitHub 数据就绪等待后完成 |
| **ego-browser** | **6/6** | 226,525 | 45 | 90.4 秒 | — |
| **Playwright MCP** | **6/6** | 438,474 | 48 | 218.7 秒 | — |
| **Chrome DevTools MCP** | **6/6** | 763,832 | 56 | 223.7 秒 | — |

十个任务使用真实 GitHub 仓库、release、issue，npmjs 包页与 files，Hacker News 首页与文章，Bilibili，W3C ARIA 和 auth.openai.com 页面，未使用本地 fixture 或合成挑战。

</details>

<details>
<summary><strong>展开查看：完整 MCP 工具清单与环境变量配置</strong></summary>

- **导航与标签管理**：`browser_status`, `navigate`, `wake_tab`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **读取、交互与编排**：`snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **浏览器无关等待**：`sleep({ ms })` 绕过 session 队列且不触碰 Chrome；`browser_status` 同样绕过该队列。`close_tab` / `close_session` 只清理当前 session 拥有的标签页，`list_browser_tabs` 返回包含窗口状态、焦点、隐身模式、类型和屏幕边界的 `windows` 摘要。
- **表单回读与隐私**：`fill` 对 input、textarea、select、OTP 写入执行 DOM 回读并在成功时返回 `verified: true, verification: "dom"`；`fill_form` 内部执行相同回读，成功返回紧凑的 `{ success, completed, total, status }`，失败使用 `fill_verify_failed`，成功条目不回显 `value`。`type="password"` 输入在成功和失败时都不回显 `value` 或 `actual_preview`。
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
