<div align="center">

# Tabbeam Browser

**Fast, token-efficient Chrome automation via MCP — using your existing Chrome profile, without stealing focus.**

<p>
  <a href="README.md">简体中文</a> · <b>English</b>
</p>

<p>
  <img src="https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Protocol-MCP-000000?style=flat-square" alt="MCP" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

</div>

Tabbeam Browser pairs a lightweight Chrome Manifest V3 extension with a local Node daemon and MCP stdio server. Agents work in background tabs inside your existing Chrome profile with compact `@e` snapshots, single-round `batch` execution, and 60/120fps animation inspection.

---

## Key Features

- **Keep your Chrome**: Connects directly to your chosen Chrome profile with existing logins and extensions—no separate Chromium app to install or migrate data into.
- **Zero-disruption background tabs**: New tabs open in the background without tab groups or focus theft. Active tabs show a temporary pointer favicon and clean up automatically when work finishes.
- **Compact snapshots**: Structured `@e` snapshots are 1.5x–4.2x smaller than full accessibility trees and never echo unrelated browser tab URLs into your context window.
- **Single-round `batch` execution**: Chain `navigate`, `fill`, `click`, `wait`, `evaluate`, and cleanup into 1 MCP call.
- **On-demand debugger**: Standard DOM operations run via `chrome.scripting` with no debugger banner. `chrome.debugger` attaches only for trusted input, file upload, PDF, network capture, or raw CDP.
- **Zero-latency motion inspection**: `motion_test` triggers `click`, `hover`, or `scroll`, samples frame-by-frame motion curves at native `requestAnimationFrame` rate (60/120fps), and extracts CSS Transition + Web Animations API recipes (`duration`, `delay`, `easing`, `keyframes`, subtree stagger).
- **Zero-config local pairing**: `npm start` syncs a local pairing file automatically—load `extension/` in Chrome and it connects immediately.

---

## Benchmarks (Controlled · 3-Run Median)

Environment: macOS arm64, identical HTML served locally from `127.0.0.1` (zero network jitter, zero login-state variance), 3-run median. Note: `ego lite` runs in its own bundled Chromium app while the others run in Chrome.

### Fixture A: 30-card interactive page (open → snapshot → fill → click → read → cleanup)

| Tool | `snapshot` time | `snapshot` size | `fill` + `click` | Total time | Total payload (est. tokens) |
|---|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`, 1 call)** | — | — | — | **513.2 ms** | **604 B (~151 tok)** |
| **Tabbeam 1.4.0 (sequential)** | **25.1 ms** | 3,895 B | 32.4 ms | 647.7 ms | 4,417 B (~1,104 tok) |
| **ego lite 2.3.1** | 61.4 ms | **3,766 B** | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) |
| **Kimi WebBridge 2.0.41** | 46.7 ms | 12,204 B | **16.6 ms** | 586.7 ms | 12,894 B (~3,224 tok) |

### Fixture B: 256 KB static GitHub repo page snapshot

| Tool | `snapshot` time | `snapshot` size | Relative size |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **39.0 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

Reproduce locally:

```bash
npm run bench
```

---

## Quick Start

```bash
git clone https://github.com/Liset999/tabbeam-browser.git
cd tabbeam-browser
npm install
npm start
```

1. Open `chrome://extensions`, enable **Developer mode**, and **Load unpacked** → `extension/`.
2. Add the MCP server to your client:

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

## Single-Round Batch Execution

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

## Continuous Animation Inspection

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

## Tools

| Category | Tools |
|---|---|
| **Navigation & Lifecycle** | `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work` |
| **Reading & Interaction** | `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_test` |
| **On-Demand Debugger** | `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger` |

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Daemon bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | Daemon HTTP/WebSocket port |
| `TABBEAM_BROWSER_SESSION` | `mcp-default` | Default MCP session name |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional bearer token for `/status` and `/command` |

## Development

```bash
npm test
```

## License

MIT
