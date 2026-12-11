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

Tabbeam Browser 由一个轻量 Chrome MV3 扩展 + 本地 Node daemon + MCP stdio 服务组成。Agent 在你现有的 Chrome Profile 里通过后台标签页自动干活，支持精简 `@e` 快照、单轮 `batch` 组合执行和 60/120fps 前端动效采样与配方提取。

---

## 核心特性

- **不换浏览器，零迁移成本**：直接连你日常用的 Chrome Profile，保留现有登录态、Cookie 与扩展，不需要额外装几百 MB 的独立浏览器。
- **后台静默，零打扰**：新标签页默认后台打开、不建标签组、不抢前台焦点；操作页面时标签图标临时变成蓝底白色鼠标指针，结束自动恢复并清掉临时页。
- **极简快照，大幅省 Token**：结构化 `@e` 元素快照比完整 AXTree 小 1.5x–4.2x，且绝不在开/关页时把你浏览器里其他无关标签页 URL 吐进上下文。
- **单轮 `batch` 组合执行**：把 `navigate → fill → click → wait → evaluate → 清场` 合成 **1 次 MCP 调用**，大幅压低多轮大模型往返耗时与 Token 费用。
- **按需挂接调试器**：`snapshot`、`find`、`click`、`fill`、`read_page`、`evaluate` 全走 `chrome.scripting`，无调试黄条；仅在需要可信键鼠、文件上传、PDF、抓包或原始 CDP 时按需挂载 `chrome.debugger`。
- **无延迟前端动效采样与学习**：`motion_test` 支持 `click` / `hover` / `scroll` 触发，以原生 `requestAnimationFrame`（60/120fps）零延迟记录逐帧运动曲线，同时直接扒取 CSS Transition 与 Web Animations API 动效配方（`duration`、`delay`、`easing`、`keyframes`、子元素 stagger）。
- **零手动自动配对**：`npm start` 自动生成并同步本地配对文件，Chrome 加载 `extension/` 即刻自动连上。

---

## 实测对比（控制变量 · 3 轮中位数）

测试条件：macOS arm64，所有工具均访问本机 `127.0.0.1` 静态托管的**同一份 HTML**（零公网抖动、零登录态差异），连续 3 轮取中位数。注：`ego lite` 运行在自带独立 Chromium App 中，其余三者运行在 Chrome 中。

### 场景 1：30 卡片交互页（开页 → 快照 → 填表 → 点击 → 读结果 → 清场）

**全流程总耗时（越短越快）**
```text
Tabbeam 1.4.0 (batch 单轮)  █████░░░░░░░░░░░░░░░   513.2 ms   (1 次调用)
Kimi WebBridge 2.0.41       ██████░░░░░░░░░░░░░░   586.7 ms   (6 次调用)
Tabbeam 1.4.0 (逐条 6 步)   ███████░░░░░░░░░░░░░   647.7 ms   (6 次调用)
ego lite 2.3.1              ████████████████████  1934.0 ms   (单轮 JS)
```

**全流程返回载荷（越小越省 Token）**
```text
Tabbeam 1.4.0 (batch 单轮)  █░░░░░░░░░░░░░░░░░░░     604 B   (~151 tok)
ego lite 2.3.1              ██████░░░░░░░░░░░░░░   ~4000 B   (~1000 tok)
Tabbeam 1.4.0 (逐条 6 步)   ███████░░░░░░░░░░░░░    4417 B   (~1104 tok)
Kimi WebBridge 2.0.41       ████████████████████   12894 B   (~3224 tok)
```

| 工具 | `snapshot` 耗时 | `snapshot` 体积 | `fill` + `click` | 全流程总耗时 | 总返回载荷（估算 Token） | 形态 |
|---|---:|---:|---:|---:|---:|---|
| **Tabbeam 1.4.0 (`batch`)** | — | — | — | **513.2 ms** | **604 B (~151 tok)** | 现有 Chrome 轻量扩展 |
| **Tabbeam 1.4.0 (逐条)** | **25.1 ms** | 3,895 B | 32.4 ms | 647.7 ms | 4,417 B (~1,104 tok) | 现有 Chrome 轻量扩展 |
| **ego lite 2.3.1** | 61.4 ms | **3,766 B** | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) | 155 MB 独立 Chromium |
| **Kimi WebBridge 2.0.41** | 46.7 ms | 12,204 B | **16.6 ms** | 586.7 ms | 12,894 B (~3,224 tok) | Chrome 扩展（默认前台/标签组） |

### 场景 2：256 KB 真实 GitHub 仓库页静态镜像（快照对比）

**单次 `snapshot` 返回体积（越小越省 Token）**
```text
Tabbeam 1.4.0          █████░░░░░░░░░░░░░░░    7,802 B   (1.0x)   39.0 ms
ego lite 2.3.1         ███████░░░░░░░░░░░░░   11,512 B   (1.48x)  44.2 ms
Kimi WebBridge 2.0.41  ████████████████████   32,920 B   (4.22x)  87.3 ms
```

| 工具 | `snapshot` 耗时 | `snapshot` 体积（估算 Token） | 相对体积 |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **39.0 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

在自己机器上一键复现：

```bash
npm run bench
```

---

## 30 秒快速上手

### 1. 安装并启动本地守护进程

```bash
git clone https://github.com/Liset999/tabbeam-browser.git
cd tabbeam-browser
npm install
npm start
```

默认监听 `127.0.0.1:10088`，并自动生成本地配对文件。

### 2. 在 Chrome 加载扩展

1. 在目标 Chrome Profile 打开 `chrome://extensions`
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择 `extension/` 目录

扩展会自动读取本地配对文件并秒连，无需手动复制粘贴。

### 3. 接入你的 MCP 客户端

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

---

## 单轮 `batch` 组合执行

把“开页 → 填表 → 点击 → 读结果 → 清场”压缩进 1 次调用，自动传递 `tabId`，默认只回传精简状态、`capture: true` 捕获的中间数据和最后一步结果：

```json
{
  "action": "batch",
  "args": {
    "steps": [
      { "action": "navigate", "args": { "url": "https://example.com/search", "newTab": true, "background": true } },
      { "action": "fill", "args": { "selector": "#query", "value": "tabbeam" } },
      { "action": "click", "args": { "selector": "#run-search" } },
      { "action": "evaluate", "args": { "code": "document.querySelector('#result').textContent" }, "capture": true },
      { "action": "finish_browser_work" }
    ]
  }
}
```

## 前端连续动效无延迟采样与配方提取

用 `motion_test` 触发 `click` / `hover` / `scroll`，以原生 `requestAnimationFrame`（60/120fps）逐帧采集运动曲线，同时自动提取目标及子树上运行中的所有 CSS Transition / Web Animations API 配方（`duration_ms`、`delay_ms`、`easing`、`keyframes`、`overshoot`），方便 AI 直接理解手感并复刻：

```json
{
  "action": "motion_test",
  "args": {
    "action": "hover",
    "trigger": ".hero-card",
    "target": ".hero-card",
    "include_subtree": true,
    "duration_ms": 1000
  }
}
```

---

## 工具一览

| 分类 | 工具 |
|---|---|
| **导航与生命周期** | `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work` |
| **读取与交互** | `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_test` |
| **按需调试器** | `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger` |

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | 守护进程监听地址 |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket 端口 |
| `TABBEAM_BROWSER_SESSION` | `mcp-default` | 默认会话名 |
| `TABBEAM_BROWSER_API_TOKEN` | *(空)* | 可选本地调用鉴权 Token（`Authorization: Bearer <token>`） |

## 开发与测试

```bash
npm test
```

## License

MIT
