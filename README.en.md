<div align="center">

<img src="https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/logo.png" width="96" height="96" alt="Tabbeam Browser Logo" />

# Tabbeam Browser

**Beam AI agents directly into your daily Google Chrome — reuse logins, zero debugger banners, 50 MB RAM, lock-screen resilient, 10-agent isolated**

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![Tests](https://img.shields.io/badge/Tests-178%2F178%20passing-10B981?style=flat-square)](test/)
[![License MIT](https://img.shields.io/badge/License-MIT-3D7BFF?style=flat-square)](LICENSE)

[简体中文](README.md) · **English**

[Benchmarks](#benchmarks) · [Why Tabbeam](#why-tabbeam) · [60s Quickstart](#60-second-quickstart) · [Architecture & Safety](#v150-architecture--safety) · [Scenario Modules](#scenario-modules) · [FAQ](#faq)

</div>

---

Tabbeam Browser pairs a lightweight Chrome MV3 extension with a local Node daemon (`127.0.0.1:10088`). It connects Claude Code, Codex, Cursor, OpenCode, and Antigravity directly to your active Chrome profile — **no 1 GB+ secondary browser, no re-login, no tab-group clutter, and no foreground focus theft**.

Everyday DOM reads and form fills run via `chrome.scripting` (**no yellow debugger banner**). `chrome.debugger` attaches on demand only for real hover/drag/keystrokes, file uploads, PDF export, network capture, or strict-CSP `evaluate`, and detaches immediately afterward.

---

## Benchmarks

> Controlled single-machine benchmarks (Apple M1 Pro / macOS arm64 / Chrome 158 / Node 22 / same Chrome profile), verifying zero leaked tabs after every run.

![Tabbeam Browser v1.5.0 17-Level AI Benchmark and Combined-Stack Ablation](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.0-ablation.en.png)

![Tabbeam Browser v1.5.0 Lightweight Footprint and Real-Web Hardening](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.0-overview.en.png)

- **17/17 Across 3 Consecutive Runs & Lowest Tokens**: Across 6 interleaved A/B rounds (`DeepSeek-V4.1-Flash-1017`, `--cursor on --post-action-diff`, 3 runs × 17 levels per arm), the `v1.5.0` default stack achieved **17/17 on all 3/3 runs (51/51 level-runs)** with **0 leaks, 0 timeouts, 0 `max_turns`**, averaging **291.0k tokens / 69.7 turns** per 17-level run (best run **266.2k tokens**, zero-flag default smoke **67 turns**). Versus the opt-out baseline: **-34.32% tokens**, **-37.43% turns**, **-24.51% p95 latency**, passing 9/9 promotion gates.
- **14×–26× Lighter Footprint + 10-Agent Isolation**: 10 concurrent agents sharing one daily Chrome profile completed **10/10 in 2.044s** with **0 cross-session pollution**, **0 leaks**, and **50.7 MB** daemon RSS (1 process).
- **Real-Web Hardening & macOS Lock-Screen Resilience**: `bilibili.com` hidden-tab `scroll` dropped from `1,673ms → 29ms` (**57.7× faster**); `github.com/trending` Shadow DOM `snapshot` (1,389 candidates) dropped from `2,749ms → 455ms` (**6.0× faster**). Under a real macOS locked screen (`CGSSessionScreenIsLocked=true`, where GUI automation is completely blocked), `vercel.com`, `github.com/trending`, and `bilibili.com` passed **3/3** (`199–849ms` screenshots, **0 leaks**).

---

## Why Tabbeam

| Capability | **Tabbeam v1.5.0** | Playwright MCP | Chrome DevTools MCP | ego-browser | Browser MCP |
|---|---|---|---|---|---|
| Reuses daily Chrome logins & extensions | **Native** | Separate browser | Debug port required | Separate browser | Via extension |
| Extra resident memory (RSS) | **50.7 MB (1 proc)** | Separate browser | 701 MB (8 procs) | 1,143 MB (19 procs) | Separate process |
| No yellow debugger banner on DOM ops | **Clean** (on-demand CDP) | Separate window | Always attached | Separate window | Always attached |
| Single-Chrome multi-agent isolation | **10/10 zero cross-talk** | Multiple instances | Shared state | Heavy windows | Single session |
| macOS locked-screen / background execution | **3/3 real sites pass** | Headless / login gap | Throttled | Foreground-bound | Throttled |
| 17-Level AI Pass & Tokens (DeepSeek) | **17/17 × 3 runs (291.0k avg / 266.2k best)** | 16/17 (414.3k) | 16/17 (512.4k) | 16/17 (312.7k) | 16/17 (424.3k) |

---

## 60-Second Quickstart

Requires **Node.js 18+** and **Google Chrome**.

### Step 1: Start the local daemon

```bash
# Option 1: npx (Recommended — syncs extension to ~/.config/tabbeam-browser/extension and prints its path)
npx -y tabbeam-browser@latest
```

<details>
<summary>Other install options (GitHub Release zip / Git clone)</summary>

- **GitHub Releases**: Download `tabbeam-browser-v*.zip` from [Releases](https://github.com/Liset999/tabbeam-browser/releases), extract, and run:
  ```bash
  cd tabbeam-browser && npm install --omit=dev && npm start
  ```
- **Clone with Git** (add `--watch-ext` during development for automatic hot-reload):
  ```bash
  git clone https://github.com/Liset999/tabbeam-browser.git && cd tabbeam-browser && npm install && npm start
  ```

> Listens on `127.0.0.1:10088` and writes `pairing.local.json` automatically (`0600` local pairing token + `wsUrl`). Keep it running in the background via `launchd` (macOS), `systemd` (Linux), or `pm2` (Windows).

</details>

### Step 2: Load the Chrome extension

1. Open `chrome://extensions` in your single target Chrome profile.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select:
   - `npx` install: `~/.config/tabbeam-browser/extension` (`npx -y tabbeam-browser@latest extension-path`);
   - Release / Git install: the repo's `extension/` directory.

The extension reads the local pairing file and connects automatically (load in one profile only).

### Step 3: Add to your MCP client

Add to Claude Code, Codex, Cursor, OpenCode, or Antigravity:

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

> For Release / Git installs, set `command` to `"node"` and `args` to `["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]`. On Windows, if `spawn npx ENOENT` occurs, use `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`.

---

## v1.5.0 Architecture & Safety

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

- **Progressive MCP Tool Exposure**: Defaults to `TABBEAM_MCP_TOOLSET=slim` (**26 tools**; `core` / `slim` / `full` tiers available) with **0 schema injected** for inactive Scenario Modules. Opt in to `run_script` explicitly with `TABBEAM_MCP_CAPS=script`.
- **Unified 3-Tier Action Policy Gate**: `TABBEAM_ACTION_POLICY` (`read-only`, `confirm-destructive`, `allow`) is enforced consistently across HTTP atomic commands, `batch`, `run_script`, and Scenario Module bridges, verifying live tab Origin via the extension's `list_tabs` so callers cannot spoof origins or bypass confirmations.
- **Real-Web Deep-Water Hardening**:
  - Background `scroll` uses `MessageChannel` unthrottling plus a single-shot `MutationObserver` **1000ms boundary grace** (`stall_grace_ms: 0` disables it) with no focus theft and no debugger banner;
  - `wake_tab` and `navigate(wake_background: true)` unfreeze background/lock-screen tabs via transient CDP lifecycle emulation;
  - `evaluate` supports top-level `await` with guaranteed single execution on both normal and strict-CSP CDP paths;
  - Adds native `role=` locators, `fetch_with_cookies`, `observe_changes` post-write state evidence (with automatic pre-write baseline), 3s zero-drop `/reload` reconnect buffering, minimized-window fast-fail bounded `screenshot`, and `createdNewTab` in `navigate` receipts.

---

## Scenario Modules

v1.5.0 introduces a daemon-side zero-privilege `node:vm` sandbox for Scenario Modules (no `fs`, `child_process`, or `process` access; capability-allowlisted command bridge verified against live tab Origin; automatic `degraded` fallback to core on repeated failures):

| Built-in Module | Purpose | Activation |
|---|---|---|
| `form-ops` | Dynamic forms, controlled inputs, validation retries | On-demand via `modules_activate` |
| `frontend-qa` | Layout, style, motion, and interactive QA sweeps | On-demand via `modules_activate` |
| `scroll-collector` | Lazy-loaded infinite-scroll extraction & dedup | On-demand via `modules_activate` |
| `webmcp-bridge` | Bridge site-declared WebMCP capabilities | On-demand via `modules_activate` |
| `api-spy` | Scoped network request/response inspection | On-demand via `modules_activate` |

Compile recorded interaction traces into local Scenario Modules with the built-in distiller:

```bash
tabbeam-browser module distill <trace.json> --out <module-dir>
```

---

## Key Workflows & CLI

### Single-round `batch`

Run multi-step sequences in one MCP round-trip with automatic `tabId` propagation (`compact: true`, per-step `capture` and `snapshot` supported):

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
tabbeam-browser [start] [--watch-ext]     # Start local daemon (optional auto-reload on extension edits)
tabbeam-browser reload                    # Hot-reload the connected Chrome extension (3s zero-drop buffer)
tabbeam-browser status                    # Show daemon and extension connection status
tabbeam-browser doctor                    # Diagnose port, config directory, and extension path
tabbeam-browser mcp                       # Start MCP stdio server
tabbeam-browser extension-path            # Sync extension to stable path and print it
tabbeam-browser module distill --help     # Distill a trace into a Scenario Module
tabbeam-browser bench                     # Run local latency & payload benchmark
```

---

## Full Benchmarks, Reference & FAQ

<details>
<summary><strong>Expand: 17-Level 7-Tool Benchmark Matrix & All Challenge Levels (v1.5.0 Measured)</strong></summary>

| Tool | Scripted (3 runs) | Scripted Median Time | Scripted Payload | AI Pass | AI Total Tokens |
|---|---:|---:|---:|---:|---:|
| **Tabbeam Browser v1.5.0** | **17/17 (3/3 runs)** | **15,232.2 ms** | **45.0 KB (1.0×)** | **17/17 (3/3 runs)** | **291,000 avg / 266,172 best** |
| **ego-browser** | 17/17 | 18,036.2 ms | 452.9 KB (10.1×) | 16/17 | 312,698 |
| **Playwright** | 16/17 | 9,954.1 ms | 247.4 KB (5.5×) | 16/17 | 414,309 |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 574.3 KB (12.8×) | 16/17 | 512,410 |
| **Browser MCP** | 12/17 | 55,008.3 ms | — | 16/17 | 424,297 |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | — | 0/17 | 1,436,419 |
| **OpenCLI** | 0/17 | 185,216.5 ms | — | 0/17 | 40,211 |

> Additional `v1.5.0` live measurements: 12-step chained `batch(compact: true)` runs in **50.4 ms** / **472 B** in 1 round-trip; 3,000-card `snapshot` caps at **23.2 KB**; raw scripted receipt archived at [challenge-scripted-tabbeam-v1.5.0.json](docs/assets/challenge-scripted-tabbeam-v1.5.0.json).

| Level | Name | Capabilities Tested |
|---|---|---|
| `L1` | `L1_long_form` | Multi-section dynamic form, conditional field reveal, validation retry |
| `L2` | `L2_controlled_input` | React-style controlled inputs, `<select>` state sync, value-setter dispatch |
| `L3a` | `L3a_shadow_dom` | Open Shadow DOM element discovery, filling, and submission |
| `L3b` | `L3b_iframe_same_origin` | Same-origin `iframe` cross-document form interaction |
| `L3c` | `L3c_iframe_cross_origin` | Cross-origin `iframe` boundary traversal and submission |
| `L4` | `L4_async_lazy` | Async data loading wait, toast status capture, and lazy-scroll to bottom |
| `L5` | `L5_strict_csp` | JS evaluation and DOM reading under strict CSP (`unsafe-eval` blocked) |
| `L6` | `L6_large_list` | Precise filtering and interaction inside a 3,000-row list |
| `L7` | `L7_new_tab` | `target=_blank` popup tab discovery, data extraction, and clean teardown |
| `L8a` | `L8a_file_upload` | Local file upload via `input[type=file]` and server-side verification |
| `L8b` | `L8b_js_dialog` | Blocking native `window.confirm` interception and continuation |
| `L8c` | `L8c_contenteditable` | Rich-text `contenteditable` editing and state persistence |
| `L9` | `L9_occluded_click` | Occlusion detection on modal overlay, dismissal, and real target click |
| `L10` | `L10_combobox_drag` | Keyboard-driven searchable combobox and pointer range-slider drag |
| `L11` | `L11_download_flow` | File export trigger, Chrome download wait, and filename/content check |
| `L12` | `L12_closed_shadow_nested_iframe` | SPA route navigation + nested iframes + Closed Shadow DOM penetration |
| `L13` | `L13_frontend_replicate` | Design token read + hover reveal + WAAPI motion recipe extraction & replication |

</details>

<details>
<summary><strong>Expand: Full MCP Tools & Environment Variables</strong></summary>

- **Navigation & Lifecycle**: `browser_status`, `navigate`, `wake_tab`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **Reading, Interaction & Flows**: `snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **On-Demand Debugger & Files**: `hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`, `screenshot`, `motion_observe`, `motion_test`
- **Scenario Module Management**: `modules_list`, `modules_search`, `modules_activate`, `modules_deactivate` (0 schema injected when inactive)

| Env Variable | Default | Notes |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Loopback bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket port |
| `TABBEAM_BROWSER_SESSION` | Random per MCP process | Default session name, or set explicitly to share tabs |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional Bearer token for `/status` & `/command` |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | Pairing file and synced extension directory |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | Default screenshot/PDF output directory (`0700`/`0600`) |
| `TABBEAM_MCP_TOOLSET` | `slim` | `core`, `slim`, or `full`; `slim` exposes 26 tools by default |
| `TABBEAM_MCP_CAPS` | *(empty)* | Comma-separated optional capabilities (`script` enables `run_script`) |
| `TABBEAM_ACTION_POLICY` | `allow` | Action gate: `read-only`, `confirm-destructive`, or `allow` |

> Legacy `LANBO_BRIDGE_*` variables remain supported (`TABBEAM_BROWSER_*` takes precedence). The daemon blocks cross-origin browser `Origin` headers and non-`application/json` `POST /command` calls, uses a `0600` pairing token between daemon and extension, and redacts auth/secret fields in `network` capture.

</details>

### FAQ

- **How do I upgrade without manually clicking Reload in Chrome?** Restart the updated daemon (`npx -y tabbeam-browser@latest` refreshes `~/.config/tabbeam-browser/extension`), then run `npx -y tabbeam-browser@latest reload` or `POST http://127.0.0.1:10088/reload` (buffered 3s reconnect).
- **Does the AI Cursor clutter screenshots or background tabs?** It renders only in visible foreground tabs, `[data-tabbeam-ui]` nodes are excluded from DOM snapshots, and `screenshot` auto-hides and restores it unless `include_cursor: true` is passed.
- **Does a strict CSP block JS?** `snapshot`, `find`, `click`, `fill`, `fill_form`, and `read_page` never evaluate strings; `evaluate` falls back to CDP `Runtime.evaluate` once and detaches immediately (`via: "cdp"`).
- **Do parallel agents collide?** Each MCP process gets an isolated session by default, and `finish_browser_work` closes only that session's temporary tabs (keeping borrowed and `mark_tab` tabs intact).

---

<div align="center">

Architecture & troubleshooting: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) · Full changelog: [CHANGELOG.md](CHANGELOG.md) · Run tests: `npm test`

Created by **Lanbo** ([Bilibili](https://space.bilibili.com/1280632999) · [Douyin](https://v.douyin.com/Isl7QPpKZZ4/) · [Afdian](https://ifdian.net/a/Lanboo)) · Licensed under [MIT](LICENSE)

</div>
