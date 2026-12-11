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

Tabbeam Browser pairs a lightweight Chrome Manifest V3 extension with a local Node daemon and MCP stdio server. Agents work in background tabs inside your existing Chrome profile with compact `@e` snapshots, single-round `batch` execution, and composable 60/120fps frontend animation inspection.

---

## Why Tabbeam

| Tool | Reuses Chrome Logins | Background / No Focus Theft | No Default Debugger Banner | Snapshot Size | Footprint |
|---|---:|---:|---:|---|---|
| **Tabbeam Browser** | ✅ | ✅ | ✅ | **Smallest (compact `@e` tree)** | **Tiny MV3 extension + Node** |
| **Playwright MCP** | Separate instance by default | Configurable | ✅ | Large (full AXTree) | Playwright + browser binaries |
| **Chrome DevTools MCP** | Attach mode | Permission prompt | ❌ | Large (echoes all tab URLs on open/close) | Node + CDP |
| **ego lite** | Requires migrating to separate app | ✅ (Spaces) | ✅ | Medium | ~155 MB standalone Chromium app |

## Key Features

- **Keep your Chrome**: Attaches directly to a single Chrome profile with existing logins and extensions—no separate Chromium browser to install.
- **Zero-disruption background tabs**: New tabs open in the background without tab groups or focus theft. Operations lasting >150ms show a temporary pointer favicon and auto-clean temporary tabs when done.
- **Compact snapshots**: Structured `@e` snapshots are 1.5x–4.2x smaller than full accessibility trees and never echo unrelated browser tab URLs into your context window.
- **Single-round `batch` execution**: Chain multi-step workflows into 1 MCP call to cut LLM round-trip latency and token spend.
- **Composable motion inspection**: `motion_observe(start/stop)` decouples 60/120fps animation capture from interaction—combine it freely with `click`, `hover`, `scroll`, or `send_keys` to extract frame curves plus CSS Transition & Web Animations API recipes (`duration`, `delay`, `easing`, `keyframes`, subtree stagger).
- **On-demand debugger**: `snapshot`, `find`, `click`, `fill`, `read_page`, and `evaluate` run via `chrome.scripting`. `chrome.debugger` attaches only for trusted input (`mouse_click`, `hover`, `scroll`, `send_keys`), file upload, PDF, network capture, or raw CDP.

---

## Benchmarks (Controlled · 3-Run Median)

Environment: macOS arm64, identical HTML served locally from `127.0.0.1` (zero network variance, zero login-state differences), 3-run median, token estimate = `bytes / 4`. Note: `ego lite` runs in its own bundled Chromium app while the others run in Chrome.

### Fixture A: 30-card interactive page

- **6-step discovery flow**: open → `snapshot` → fill → click → read → cleanup
- **5-step known-selector replay (`batch`)**: single round-trip without discovery `snapshot`

**Total wall time (lower is faster)**
```text
Tabbeam 1.4.0 (batch 5-step)   █████░░░░░░░░░░░░░░░   509.1 ms   (1 call)
Tabbeam 1.4.0 (batch 6-step)   █████░░░░░░░░░░░░░░░   512.3 ms   (1 call)
Kimi WebBridge 2.0.41 (6-step) ██████░░░░░░░░░░░░░░   586.7 ms   (6 calls)
Tabbeam 1.4.0 (seq 6-step)     ██████░░░░░░░░░░░░░░   607.7 ms   (6 calls)
ego lite 2.3.1 (6-step JS)     ████████████████████  1934.0 ms   (1 script)
```

**Total returned payload (lower saves tokens)**
```text
Tabbeam 1.4.0 (batch 5-step)   █░░░░░░░░░░░░░░░░░░░     602 B   (~151 tok)
ego lite 2.3.1 (6-step JS)     ██████░░░░░░░░░░░░░░   ~4000 B   (~1000 tok)
Tabbeam 1.4.0 (seq 6-step)     ███████░░░░░░░░░░░░░    4417 B   (~1104 tok)
Tabbeam 1.4.0 (batch 6-step)   ███████░░░░░░░░░░░░░    4567 B   (~1142 tok)
Kimi WebBridge 2.0.41 (6-step) ████████████████████   12894 B   (~3224 tok)
```

| Tool | Scope | `snapshot` time | `snapshot` size | `fill` + `click` | Total time | Total payload | Extra RSS |
|---|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`)** | 6-step incl. `snapshot` | — | — | — | **512.3 ms** | 4,567 B (~1,142 tok) | **49.0 MB** (1 proc) |
| **Tabbeam 1.4.0 (`batch`)** | 5-step known-selector replay | — | — | — | **509.1 ms** | **602 B (~151 tok)** | **49.0 MB** (1 proc) |
| **Tabbeam 1.4.0 (sequential)** | 6-step incl. `snapshot` | **7.8 ms** | 3,895 B | **14.8 ms** | 607.7 ms | 4,417 B (~1,104 tok) | **49.0 MB** (1 proc) |
| **ego lite 2.3.1** | 6-step incl. `snapshot` | 61.4 ms | **3,766 B** | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) | 1,142.8 MB (19 procs) |
| **Kimi WebBridge 2.0.41** | 6-step incl. `snapshot` | 46.7 ms | 12,204 B | 16.6 ms | 586.7 ms | 12,894 B (~3,224 tok) | — |

### Fixture B: 256 KB static GitHub repo page snapshot

```text
Tabbeam 1.4.0          █████░░░░░░░░░░░░░░░    7,802 B   (1.0x)   18.1 ms
ego lite 2.3.1         ███████░░░░░░░░░░░░░   11,512 B   (1.48x)  44.2 ms
Kimi WebBridge 2.0.41  ████████████████████   32,920 B   (4.22x)  87.3 ms
```

| Tool | `snapshot` time | `snapshot` size (est. tokens) | Relative size |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **18.1 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

Run the local Tabbeam benchmark (`--local-only` or `--url <url>` supported):

```bash
npm run bench
npm run bench -- --local-only
```

---

## Quick Start

### 1. Install and keep the daemon running

```bash
git clone https://github.com/Liset999/tabbeam-browser.git
cd tabbeam-browser
npm install
npm start
```

> `daemon/mcp.mjs` connects to an already-running daemon. For daily use, keep `npm start` running via `launchd`, `systemd`, or `pm2`.

### 2. Load the extension in a single Chrome profile

> Run `npm start` first so `extension/pairing.local.json` is generated automatically (if you loaded the extension earlier, click Reload in `chrome://extensions` once the daemon is up).

1. Open `chrome://extensions` in your single target Chrome profile.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/`.

### 3. Add to your MCP client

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

On Windows, escape backslashes in JSON paths (e.g. `"C:\\path\\to\\tabbeam-browser\\daemon\\mcp.mjs"`).

---

## MCP Tool Examples

### 1. Single-round `batch`

Call MCP tool `batch` with:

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

### 2. Composable animation inspection (`motion_observe` + any actions)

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

## Tools (30 MCP Tools)

| Category | Tools |
|---|---|
| **Navigation & Lifecycle** | `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work` |
| **Reading, Interaction & Flows** | `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test` |
| **On-Demand Debugger** | `hover`, `scroll`, `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger` |

## Security & Configuration

- **Localhost boundary**: Binds to `127.0.0.1` only, rejects cross-origin browser `Origin` headers and non-`application/json` `POST /command` calls (blocks localhost CSRF), and authenticates the extension via a `0600` pairing token.
- **Optional API token**: Set `TABBEAM_BROWSER_API_TOKEN` on shared machines to require Bearer authentication on `/status` and `/command`.
- **Network redaction**: `network` automatically redacts common Authorization, Cookie, Token, and Password fields.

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
