<div align="center">

# Tabbeam Browser

**更快、更省 Token 的 Chrome MCP 浏览器桥——直接用你正在用的 Chrome，后台无感执行。**

<p>
  <b>简体中文</b> · <a href="README.en.md">English</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Protocol-MCP-000000?style=flat-square" alt="MCP" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

</div>

Tabbeam Browser 由一个轻量 Chrome MV3 扩展 + 本地 Node 守护进程 + MCP stdio 服务组成。Agent 在你现有的 Chrome Profile 里通过后台标签页自动干活，支持精简 `@e` 快照、单轮 `batch` 组合执行，以及可与任意交互自由组合的 60/120fps 前端动效观察与配方提取。

---

## 为什么选 Tabbeam

| 方案 | 复用现有 Chrome 登录态 | 后台执行不抢焦点 | 默认无调试黄条 | 快照体积 | 安装体量 |
|---|---:|---:|---:|---|---|
| **Tabbeam Browser** | ✅ | ✅ | ✅ | **最小（精简 `@e` 树）** | **几十 KB 扩展 + Node** |
| **Playwright MCP** | 默认独立实例 | 取决于配置 | ✅ | 较大（完整 AXTree） | Playwright + 浏览器二进制 |
| **Chrome DevTools MCP** | 需 attach | 视权限弹窗 | ❌ | 较大（且每次开关页回显全部标签 URL） | Node + CDP |
| **ego lite** | 需迁移至独立 App | ✅（独立 Space） | ✅ | 中等 | ~155 MB 独立 Chromium App |

## 核心特性

- **不换浏览器，零迁移成本**：直接连你日常用的单个 Chrome Profile，保留现有登录态、Cookie 与扩展。
- **后台静默，零打扰**：新标签页默认后台打开、不建标签组、不抢前台焦点；操作超过 150ms 时标签图标临时变成蓝底白色鼠标指针，结束自动恢复并清掉临时页。
- **极简快照，大幅省 Token**：结构化 `@e` 快照比完整 AXTree 小 1.5x–4.2x，且绝不把浏览器里其他无关标签页 URL 吐进上下文。
- **单轮 `batch` 组合执行**：把多步操作合成 **1 次 MCP 调用**，大幅压低多轮大模型往返耗时与 Token 费用。
- **正交可组合的动效观察**：`motion_observe(start/stop)` 与 `hover`、`scroll`、`click`、`send_keys` 完全解耦——无论网页是点击、悬停、按键还是滚动一镜到底，都能在 60/120fps 逐帧采样并自动扒取 CSS Transition / Web Animations API 配方（`duration`、`delay`、`easing`、`keyframes`、子元素 stagger）。
- **按需挂接调试器**：`snapshot`、`find`、`click`、`fill`、`read_page`、`evaluate` 全走 `chrome.scripting`；仅在需要可信键鼠（`mouse_click`、`hover`、`scroll`、`send_keys`）、上传、PDF、抓包或原始 CDP 时按需挂载 `chrome.debugger`。

---

## 实测对比（控制变量 · 3 轮中位数）

测试条件：macOS arm64，所有工具均访问本机 `127.0.0.1` 静态托管的**同一份 HTML**（零公网抖动、零登录态差异），连续 3 轮取中位数；Token 估算口径为 `bytes / 4`。注：`ego lite` 运行在自带独立 Chromium App 中，其余工具运行在 Chrome 中。

### 场景 1：30 卡片交互页

- **6 步完整探索流**（开页 → `snapshot` → 填表 → 点击 → 读结果 → 清场）
- **5 步已知选择器复放流**（`batch` 单轮，不含 `snapshot`）

**全流程总耗时（越短越快）**
```text
Tabbeam 1.4.0 (batch 5步复放)  █████░░░░░░░░░░░░░░░   509.1 ms   (1 次调用)
Tabbeam 1.4.0 (batch 6步含快照) █████░░░░░░░░░░░░░░░   512.3 ms   (1 次调用)
Kimi WebBridge 2.0.41 (6步)    ██████░░░░░░░░░░░░░░   586.7 ms   (6 次调用)
Tabbeam 1.4.0 (逐条 6步)       ██████░░░░░░░░░░░░░░   607.7 ms   (6 次调用)
ego lite 2.3.1 (6步 JS)        ████████████████████  1934.0 ms   (1 次脚本)
```

**全流程返回载荷（越小越省 Token）**
```text
Tabbeam 1.4.0 (batch 5步复放)  █░░░░░░░░░░░░░░░░░░░     602 B   (~151 tok)
ego lite 2.3.1 (6步 JS)        ██████░░░░░░░░░░░░░░   ~4000 B   (~1000 tok)
Tabbeam 1.4.0 (逐条 6步)       ███████░░░░░░░░░░░░░    4417 B   (~1104 tok)
Tabbeam 1.4.0 (batch 6步含快照) ███████░░░░░░░░░░░░░    4567 B   (~1142 tok)
Kimi WebBridge 2.0.41 (6步)    ████████████████████   12894 B   (~3224 tok)
```

| 工具 | 流程口径 | `snapshot` 耗时 | `snapshot` 体积 | `fill` + `click` | 全流程耗时 | 总返回载荷 | 额外内存 (RSS) |
|---|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`)** | 6 步含 `snapshot` | — | — | — | **512.3 ms** | 4,567 B (~1,142 tok) | **49.0 MB** (1 进程) |
| **Tabbeam 1.4.0 (`batch`)** | 5 步已知选择器复放 | — | — | — | **509.1 ms** | **602 B (~151 tok)** | **49.0 MB** (1 进程) |
| **Tabbeam 1.4.0 (逐条)** | 6 步含 `snapshot` | **7.8 ms** | 3,895 B | **14.8 ms** | 607.7 ms | 4,417 B (~1,104 tok) | **49.0 MB** (1 进程) |
| **ego lite 2.3.1** | 6 步含 `snapshot` | 61.4 ms | **3,766 B** | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) | 1,142.8 MB (19 进程) |
| **Kimi WebBridge 2.0.41** | 6 步含 `snapshot` | 46.7 ms | 12,204 B | 16.6 ms | 586.7 ms | 12,894 B (~3,224 tok) | — |

### 场景 2：256 KB 真实 GitHub 仓库页静态镜像（快照对比）

```text
Tabbeam 1.4.0          █████░░░░░░░░░░░░░░░    7,802 B   (1.0x)   18.1 ms
ego lite 2.3.1         ███████░░░░░░░░░░░░░   11,512 B   (1.48x)  44.2 ms
Kimi WebBridge 2.0.41  ████████████████████   32,920 B   (4.22x)  87.3 ms
```

| 工具 | `snapshot` 耗时 | `snapshot` 体积（估算 Token） | 相对体积 |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **18.1 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

在本机实测 Tabbeam（默认跑 1 轮本地交互页 + 远端页，支持 `--local-only` 和 `--url <url>`）：

```bash
npm run bench
npm run bench -- --local-only
```

---

## 30 秒快速上手

### 1. 安装并保持守护进程运行

```bash
git clone https://github.com/Liset999/tabbeam-browser.git
cd tabbeam-browser
npm install
npm start
```

> `daemon/mcp.mjs` 连接已运行的守护进程（不会自动拉起它），日常使用建议用 `launchd` / `systemd` / `pm2` 后台常驻 `npm start`。

### 2. 在单个 Chrome Profile 加载扩展

> 请先运行一次 `npm start`（它会自动生成 `extension/pairing.local.json`），再去 Chrome 加载扩展；若先加载了扩展，启动 daemon 后在 `chrome://extensions` 点一次刷新即可自动连上。

1. 在目标 Chrome Profile 打开 `chrome://extensions`（仅在单个目标 Profile 加载，避免多 Profile 争抢同一端口）
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择 `extension/` 目录

### 3. 接入 MCP 客户端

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

Windows 路径注意 JSON 转义（如 `"C:\\path\\to\\tabbeam-browser\\daemon\\mcp.mjs"`）。

---

## 单轮 `batch` 与动效观察示例（MCP 工具入参）

### 1. 单轮 `batch` 组合执行

调用 MCP 工具 `batch`，1 轮跑完开页、填表、点击、读结果并清场（`tabId` 自动传递）：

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

### 2. 正交动效观察：`motion_observe` + 任意动作

调用 `batch` 自由组合 `motion_observe(start)` → 任意点击/悬停/连续滚动/按键 → `motion_observe(stop)`，一次扒出逐帧曲线与 CSS / WAAPI 完整动效配方：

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

## 工具一览（30 个 MCP 工具）

| 分类 | 工具 |
|---|---|
| **导航与生命周期** | `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work` |
| **读取、交互与编排** | `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test` |
| **按需调试器** | `hover`, `scroll`, `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger` |

## 安全与配置

- **本地边界**：仅监听 `127.0.0.1`，拒绝跨站浏览器 `Origin` 请求及非 `application/json` 的 `POST /command`（防 localhost CSRF）；扩展与守护进程之间使用 `0600` 本地配对 token 鉴权。
- **可选 API 鉴权**：多用户或共享机器上设置 `TABBEAM_BROWSER_API_TOKEN`，`/status` 与 `/command` 将强制校验 Bearer Token。
- **抓包脱敏**：`network` 工具自动脱敏常见的 Authorization、Cookie、Token、Password 等敏感字段。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 守护进程监听地址 |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | `mcp-default` | 默认会话名 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用 Bearer Token |

## 开发与测试

```bash
npm test
```

## License

MIT
