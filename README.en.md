> **Author: Lanbo**

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser connects MCP clients to your everyday Google Chrome profile using a lightweight MV3 extension and a local Node daemon.

Instead of installing a separate 1 GB Chromium browser, stealing your active window focus, piling up tab groups, or dumping massive accessibility trees and unrelated tab URLs into your LLM context, Tabbeam runs quietly in background tabs inside your chosen Chrome profile. Everyday DOM reading and interaction use `chrome.scripting` without triggering a debugging banner; trusted input, file upload, PDF export, network capture, and raw CDP attach `chrome.debugger` only on demand.

[简体中文](README.md) · **English**

---

## Benchmarks

Controlled local benchmark on macOS arm64: every tool loads the exact same HTML served from `127.0.0.1` (no network jitter or login-state differences), 3-run medians. Note: `ego lite` runs in its own bundled Chromium app while the others run in Chrome.

![Tabbeam Browser 1.4.0 Controlled Multi-Dimensional Benchmark Overview](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/benchmark-overview.png)

The chart and numbers below are fixed benchmark records from Tabbeam 1.4.0. The current package release is 1.4.2, and these results describe protocol-level differences on the fixture rather than speed on every real website.

<details>
<summary>View raw numbers and reproduction commands</summary>

### 30-card interactive fixture (open → snapshot → fill → click → read → cleanup)

| Tool | Scope | `snapshot` | `fill` + `click` | Total time | Total payload | Extra RSS |
|---|---|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`)** | 6-step incl. snapshot (1 call) | — | — | **512.3 ms** | 4,567 B (~1,142 tok) | **49.0 MB** (1 proc) |
| **Tabbeam 1.4.0 (`batch`)** | 5-step replay (1 call) | — | — | **509.1 ms** | **602 B (~151 tok)** | **49.0 MB** (1 proc) |
| **Tabbeam 1.4.0 (seq)** | 6-step incl. snapshot (6 calls) | **7.8 ms** | **14.8 ms** | 607.7 ms | 4,417 B (~1,104 tok) | **49.0 MB** (1 proc) |
| **Google Chrome DevTools MCP** | 6-step incl. snapshot (isolated) | 16.3 ms | 501.9 ms | 897.7 ms | 6,519 B (~1,630 tok) | 701.3 MB (8 procs) |
| **Vercel `agent-browser` CLI** | 5-step reused tab (no open/close) | 16.2 ms | 36.0 ms | 101.9 ms* | 7,379 B (~1,845 tok) | 1,344.1 MB (13 procs) |
| **ego lite 2.3.1** | 6-step incl. snapshot (1 script) | 61.4 ms | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) | 1,142.8 MB (19 procs) |
| **Kimi WebBridge 2.0.41** | 6-step incl. snapshot (6 calls) | 46.7 ms | 16.6 ms | 586.7 ms | 12,894 B (~3,224 tok) | — (reuses Chrome) |

> \* `agent-browser` CLI reuses an already-open tab without tab creation/cleanup; the other 4 tools include full tab/Space creation and cleanup.

### 256 KB static GitHub repo page snapshot

| Tool | `snapshot` time | `snapshot` size | Relative size |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **18.1 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Google Chrome DevTools MCP** | 53.3 ms | 19,112 B (~4,778 tok) | 2.45x |
| **Vercel `agent-browser` CLI** | 43.9 ms | 23,902 B (~5,976 tok) | 3.06x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

```bash
npm run bench
# Run this from a source checkout. The chart script is not included in the npm package.
uv run --with matplotlib --with numpy python3 scripts/generate_charts.py
```

</details>

---

## Setup (3 Steps)

Requires Node.js 18+ and Google Chrome.

### Step 1: Start the local daemon (pick one)

- **Option 1: npm / npx (Recommended)** — automatically syncs the extension to `~/.config/tabbeam-browser/extension` and prints its path:
  ```bash
  npx -y tabbeam-browser
  ```
- **Option 2: Download from Releases** — grab `tabbeam-browser-v*.zip` from [Releases](https://github.com/Liset999/tabbeam-browser/releases), extract, and run:
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **Option 3: Clone with Git**:
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> Listens on `127.0.0.1:10088` and writes `pairing.local.json` automatically. The pairing file also records the `wsUrl` used by the extension, so a custom host or port is shared by the daemon and the extension directory. `start` runs in the foreground: closing that terminal stops the daemon and the extension loses its connection. For daily use keep it in the background with `launchd` on macOS or `systemd` on Linux. Windows has no built-in equivalent: keep the terminal open or run it under `pm2` (background/autostart on Windows has not been verified on real hardware by this project). The MCP process only forwards requests and does not start the daemon for you.

### Step 2: Load the Chrome extension (required)

1. Open `chrome://extensions` in your single target Chrome profile.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the extension directory:
   - Using `npx`: `~/.config/tabbeam-browser/extension` (run `npx -y tabbeam-browser extension-path` to print it);
   - Using Release / Git: the repo's `extension/` folder.

The extension reads the local pairing file and connects automatically—no manual token copy-paste needed.

### Step 3: Add to your MCP client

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

If using Release / Git instead of `npx`, point `command` to `node` and `args` to `["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]`.

---

## Key Workflows

### Single-round `batch`

Run multiple steps in one MCP call with automatic `tabId` propagation:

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

### Composable motion inspection (`motion_observe`)

Decouple 60/120fps `requestAnimationFrame` sampling and CSS/WAAPI recipe extraction (`duration_ms`, `delay_ms`, `easing`, `keyframes`, `scroll_y`) from any interaction sequence:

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

## FAQ

**Do screenshots burn tokens?** Reading a page doesn't need one: `snapshot` returns structured text (about 7.8 KB on a large page). One call returns at most 400 interactive nodes; beyond that the reply carries `nodes_truncated: true` and `candidates_total`, and aria output ends with a `[truncated]` line, so narrow the read with `ref` or `find`. `screenshot` never returns base64; it saves the image locally (default `<tmpdir>/tabbeam-browser/`) and returns the path, so image tokens only appear if the model actually opens the file.

**Does a strict page CSP block JS?** `snapshot`, `find`, `click`, `fill` and `read_page` don't evaluate strings, so they work on GitHub, Gmail, Notion and other strict-CSP pages. `evaluate` does need string evaluation; when the page forbids `unsafe-eval` it automatically falls back to the debugger's `Runtime.evaluate` (not subject to page CSP) and detaches right after. The reply carries `via: "cdp"`.

**Do parallel agents collide?** Each MCP process gets its own session by default, and `finish_browser_work` only closes the temporary tabs of that session (borrowed tabs and tabs marked with `mark_tab` are kept). To share tabs across tasks, set the same `TABBEAM_BROWSER_SESSION`.

**Why does `motion_observe` need a foreground tab?** Chrome pauses `requestAnimationFrame` in hidden tabs, so open the page with `navigate` and `"background": false`. For an already-open background tab, call `navigate` again with `"background": false` to bring it forward.

**`spawn npx ENOENT` on Windows?** Use `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`.

**`WebSocket connection to 'ws://127.0.0.1:10088/ws' failed: ERR_CONNECTION_REFUSED` on the extension error page?** The local daemon is not listening; the extension itself is fine. Run the Step 1 command, keep that window open, then click "Reconnect" in the extension popup. Versions after 1.4.2 probe the daemon first and show "daemon not running" in the popup.

**How do I upgrade?** Run `npx -y tabbeam-browser@latest` (refreshes the extension folder), then click the reload icon of Tabbeam Browser in `chrome://extensions`.

## Tools & Config

<details>
<summary>All 30 MCP tools</summary>

- **Navigation & Lifecycle**: `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **Reading, Interaction & Flows**: `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test`
- **On-Demand Debugger**: `hover`, `scroll`, `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`

</details>

| Env Variable | Default | Notes |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Loopback bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket port |
| `TABBEAM_BROWSER_SESSION` | Random per MCP process | Default session name, or set explicitly to share tabs |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional Bearer token for `/status` & `/command` |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | Directory for pairing token and synced unpacked extension |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | Default directory for `screenshot` and `save_as_pdf` outputs |

The legacy names `LANBO_BRIDGE_HOST`, `LANBO_BRIDGE_PORT`, `LANBO_BRIDGE_SESSION`, and `LANBO_BRIDGE_API_TOKEN` remain supported. A matching `TABBEAM_BROWSER_*` variable takes precedence. `npm start`, `tabbeam-browser start`, and the MCP process read the same host and port configuration. Ports must be integers from 1 to 65535. If a port is already in use, the daemon prints the address and the variable to change.

The daemon blocks cross-origin browser `Origin` headers and non-`application/json` `POST /command` calls, uses a `0600` pairing token between daemon and extension, and redacts common auth/secret fields in `network` capture.

```bash
npm test
```

## License

[MIT](LICENSE)
