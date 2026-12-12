> **Author: Lanbo**

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser connects MCP clients to your everyday Google Chrome profile using a lightweight MV3 extension and a local Node daemon.

Instead of spinning up a separate Chromium instance, stealing window focus, piling up tab groups, or dumping bloated accessibility trees into LLM context, Tabbeam runs quietly in background tabs inside your chosen Chrome profile. Everyday DOM reading and interaction use `chrome.scripting` without triggering a debugging banner; trusted input, drag, file upload, PDF export, network capture, JS dialog handling, and raw CDP attach `chrome.debugger` only on demand and detach immediately after.

### Highlights (through v1.4.7)

| Area | What Tabbeam Browser Provides |
|---|---|
| Real Chrome profile & isolation | Reuses your logged-in Chrome profile in background tabs without stealing focus or creating tab groups; per-MCP-process sessions clean up only their own temporary tabs |
| Complex DOM, forms & dialogs | Supports `<select>` (including `type: true`), Open & Closed Shadow DOM (`chrome.dom.openOrClosedShadowRoot`), same-origin and cross-origin iframes (`@ef<frameId>-<n>`), `fill_form`, click occlusion checks, `handle_dialog`, `drag`, `wait_for_download`, and full cross-platform `send_keys` |
| Token-efficient reading & flows | Compact `snapshot` text by default (`viewport_only`, `collapse_repeats`, `delta` diffing), `read_page` `mode: "structured"`, filtered/paginated `list_browser_tabs`, `TABBEAM_MCP_TOOLSET=slim`, and single-round `batch` execution |
| Motion inspection | `motion_observe` captures 60/120fps `requestAnimationFrame` curves plus CSS Transition and WAAPI keyframes/easings |
| Hot reload & multi-session AI cursor | `tabbeam-browser reload`, `POST /reload`, and `--watch-ext` reload the extension cleanly; default-ON Figma-style multi-session AI cursor (sound default-OFF, skipped in background tabs, auto-hidden during `screenshot`) |

[简体中文](README.md) · **English**

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for architecture/troubleshooting notes and [CHANGELOG.md](CHANGELOG.md) for release history.

---

## Benchmarks

### 1. L1–L13 (17-Level) Interactive Browser Challenge

To test real interaction challenges (long forms, controlled `<select>`, open/closed Shadow DOM, same-origin and nested cross-origin iframes, background-tab lazy-loading scroll, native JS dialogs, strict CSP, occluded clicks, combobox typing/drag, upload/download, `contenteditable`, and frontend motion replication), we benchmarked 7 browser tools on the same macOS arm64 host in scripted mode (3 rounds) and AI-driven mode (`qy-ai/qy-deepseek-flash`).

#### 7-Tool Matrix (v1.4.6, L1–L13, 17 levels — see [challenge-v1.4.6-matrix.md](docs/assets/challenge-v1.4.6-matrix.md))

| Tool | Scripted (all 3 rounds) | Scripted median sum | AI passed | AI total tokens | AI turns | AI wall time |
|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam v1.4.6** | **17/17** | 23,691.7 ms | **17/17** | **348,830** | **106** | 180,395.3 ms |
| **ego-browser** | **17/17** | 18,036.2 ms | 16/17 | 312,698 | 110 | 130,570.0 ms |
| **Playwright** | 16/17 | **9,954.1 ms** | 16/17 | 414,309 | 122 | 286,330.4 ms |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 16/17 | 512,410 | 117 | 195,727.6 ms |
| **Browser MCP** | 12/17 | 55,008.3 ms | 16/17 | 424,297 | 103 | 228,205.9 ms |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | 0/17 | 1,436,419 | 156 | 298,431.0 ms |
| **OpenCLI** | 0/17 | 185,216.5 ms | 0/17 | 40,211 | 16 | 219,385.0 ms |

#### v1.4.7 Verification (see [challenge-v1.4.7-matrix.md](docs/assets/challenge-v1.4.7-matrix.md))

- **Scripted (17 levels × 3 rounds)**: **17/17** passed, 24,759.6 ms median wall time sum (135 calls, `0/0` leaked tabs)
- **DeepSeek (`qy-ai/qy-deepseek-flash`, 17 levels × 1 round)**: **17/17** passed, 153,924.6 ms, 437,539 tokens (118 turns, `0/0` leaked tabs)
- **GPT-6.3 Astra (`qy-ai/gpt-6.3-astra`, targeted 4 levels L2 / L4 / L10 / L13)**: **4/4** passed, **53,185 tokens / 238,762.3 ms** (down from 90,330 tokens / 479,233 ms on `v1.4.6` across the same 4 levels, `-41.1%` tokens, `L2` `<select> + type: true` down from 10 turns / 1 failed call to 3 turns / 0 failures / 3,859 tokens)

<details>
<summary>View AI cursor overhead numbers and v1.4.0 protocol fixture benchmark</summary>

### AI Cursor OFF vs ON (Tabbeam v1.4.6, 6-level subset: L1, L2, L5, L9, L10, L13)

| Mode / Setting | Passed | Median wall time sum | Delta vs OFF |
|---|---:|---:|---:|
| Background tab · Cursor OFF | 6/6 | 9,229.9 ms | — |
| Background tab · Cursor ON (render skipped) | 6/6 | 9,462.7 ms | +2.5% |
| Foreground (`background: false`) · Cursor OFF | 6/6 | 3,511.7 ms | — |
| Foreground (`background: false`) · Cursor ON (Sound OFF) | 6/6 | 3,439.1 ms | -2.1% |
| Foreground (`background: false`) · Cursor ON + Demo Sound ON | 6/6 | 3,411.7 ms | -2.8% |

### Protocol-layer fixture benchmark (v1.4.0 historical baseline)

![Tabbeam Browser 1.4.0 Controlled Multi-Dimensional Benchmark Overview](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/benchmark-overview.png)

- **30-card interactive fixture**: 6-step `batch` in **512.3 ms** (4,567 B, **49.0 MB** extra RSS), 5-step replay in **509.1 ms** (**602 B**); sequential `snapshot` in **7.8 ms**.
- **256 KB static GitHub repo page snapshot**: Tabbeam 1.4.0 **18.1 ms / 7,802 B (1.0x)** vs ego lite 2.3.1 (11,512 B, 1.48x), Chrome DevTools MCP (19,112 B, 2.45x), Vercel `agent-browser` CLI (23,902 B, 3.06x), Kimi WebBridge (32,920 B, 4.22x).

```bash
npm run bench
```

</details>

---

## Setup (3 Steps)

Requires Node.js 18+ and Google Chrome.

### Step 1: Start the local daemon (pick one)

- **Option 1: npm / npx (Recommended)** — automatically syncs the extension to `~/.config/tabbeam-browser/extension` and prints its path:
  ```bash
  npx -y tabbeam-browser@latest
  ```
- **Option 2: Download from Releases** — grab `tabbeam-browser-v*.zip` from [Releases](https://github.com/Liset999/tabbeam-browser/releases), extract, and run:
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **Option 3: Clone with Git** (add `--watch-ext` during development to auto-reload on extension edits):
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> Listens on `127.0.0.1:10088` and writes `pairing.local.json` automatically (including `wsUrl`). `start` runs in the foreground: closing that terminal stops the daemon. Keep it running in the background with `launchd` on macOS, `systemd` on Linux, or `pm2` / an open terminal on Windows. The MCP process only forwards requests and does not start the daemon for you.

### Step 2: Load the Chrome extension (required)

1. Open `chrome://extensions` in your single target Chrome profile.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the extension directory:
   - Using `npx`: `~/.config/tabbeam-browser/extension` (run `npx -y tabbeam-browser@latest extension-path` to print it);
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

## Key Workflows & CLI

### Single-round `batch`

Run multiple steps in one MCP call with automatic `tabId` propagation (`compact: true` and per-step `snapshot: true` supported):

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

### CLI commands

```bash
tabbeam-browser [start] [--watch-ext]  # Start local daemon (optional auto-reload on extension edits)
tabbeam-browser reload                 # Trigger hot-reload of the connected Chrome extension
tabbeam-browser mcp                    # Start MCP stdio server
tabbeam-browser extension-path         # Sync extension to stable path and print it
tabbeam-browser bench                  # Run local latency & payload benchmark
```

---

## FAQ

**How do I upgrade without manually clicking Reload in Chrome?**
Restart the updated daemon (`npx -y tabbeam-browser@latest` refreshes `~/.config/tabbeam-browser/extension`), then run `npx -y tabbeam-browser@latest reload` or `POST /reload` to hot-reload the extension in Chrome. (Upgrading from v1.4.4 or earlier requires one last manual reload click.)

**Does the AI Cursor clutter screenshots or background tabs?**
The AI Cursor is enabled by default only in visible foreground tabs (background tabs skip rendering), `[data-tabbeam-ui]` nodes are excluded from DOM snapshots/probes, and `screenshot` automatically hides and restores the cursor unless `include_cursor: true` is passed. You can disable it in the extension popup or pass `cursor: false` per call.

**Do screenshots burn tokens?**
Prefer `snapshot` (compact text by default, with `viewport_only`, `collapse_repeats`, and `delta`) or `read_page(mode: "structured")`. `snapshot` caps interactive nodes at 400 per call (`nodes_truncated: true` and `[truncated]`), so narrow with `ref` or `find`. `screenshot` saves images to disk and returns the path (with automatic CDP fallback when minimized/occluded and `full_page: true`).

**Does a strict page CSP block JS?**
`snapshot`, `find`, `click`, `fill`, `fill_form`, and `read_page` do not evaluate strings and work on GitHub, Gmail, Notion, and other strict-CSP sites. `evaluate` automatically falls back to CDP `Runtime.evaluate` when `unsafe-eval` is blocked and detaches right after (`via: "cdp"`).

**Do parallel agents collide?**
Each MCP process gets its own session by default, and `finish_browser_work` closes only that session's temporary tabs (keeping borrowed tabs and `mark_tab` tabs). Set the same `TABBEAM_BROWSER_SESSION` when sharing tabs across tasks.

**`spawn npx ENOENT` on Windows?**
Use `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`.

## Tools & Config

<details>
<summary>All 34 MCP tools</summary>

- **Navigation & Lifecycle**: `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **Reading, Interaction & Flows**: `snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `batch`, `screenshot`, `motion_observe`, `motion_test`
- **On-Demand Debugger & Files**: `hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`

</details>

| Env Variable | Default | Notes |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Loopback bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket port |
| `TABBEAM_BROWSER_SESSION` | Random per MCP process | Default session name, or set explicitly to share tabs |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional Bearer token for `/status` & `/command` |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | Pairing file and synced extension directory |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | Default screenshot/PDF output directory (`0700`/`0600`) |
| `TABBEAM_MCP_TOOLSET` | `full` | Set `slim` to expose only high-frequency core tools |

Legacy `LANBO_BRIDGE_*` names remain supported (`TABBEAM_BROWSER_*` takes precedence).

The daemon blocks cross-origin browser `Origin` headers and non-`application/json` `POST /command` calls, uses a `0600` pairing token between daemon and extension, and redacts auth/secret fields in `network` capture.

```bash
npm test
```

## License

[MIT](LICENSE)
