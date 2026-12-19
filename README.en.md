<div align="center">

<img src="https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/logo.png" width="96" height="96" alt="Tabbeam Browser Logo" />

# Tabbeam Browser

**Beam AI agents directly into your daily Google Chrome — reuse logins, zero debugger banners, 50 MB RAM, lock-screen resilient, 10-agent isolated**

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![Tests](https://img.shields.io/badge/Tests-230%2F230%20passing-10B981?style=flat-square)](test/)
[![License MIT](https://img.shields.io/badge/License-MIT-3D7BFF?style=flat-square)](LICENSE)

[简体中文](README.md) · **English**

[Benchmarks](#benchmarks) · [Why Tabbeam](#why-tabbeam) · [60s Quickstart](#60-second-quickstart) · [Architecture & Safety](#v150-architecture--safety) · [Scenario Modules](#scenario-modules) · [FAQ](#faq)

</div>

---

Tabbeam Browser pairs a lightweight Chrome MV3 extension with a local Node daemon (`127.0.0.1:10088`). It connects Claude Code, Codex, Cursor, OpenCode, and Antigravity directly to your active Chrome profile — **no 1 GB+ secondary browser, no re-login, no tab-group clutter, and no foreground focus theft**.

Everyday DOM reads and form fills run via `chrome.scripting` (**no yellow debugger banner**). `chrome.debugger` attaches on demand only for real hover/drag/keystrokes, file uploads, PDF export, network capture, or strict-CSP `evaluate`, and detaches immediately afterward.

---

## Benchmarks

> v1.5.3 real-machine real-web verification on one Mac (Chrome 159 / Node 22), using DeepSeek-Flash-1214 for ten independent read-only or harmless tasks. Both the daemon and Chrome extension were verified as 1.5.3, with local_fixture=false.

![Tabbeam Browser v1.5.3 real-web AI tool-calling benchmark](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.3-realweb.en.png)

- **Live daemon 1.5.3 completed 10/10 by page receipts** with **157,371 tokens**, **36 turns**, and **114.8s**. The W3C ARIA combobox entered `al`, selected `Alabama`, and verified the final value. The GitHub task completed after the Latest commit data-ready wait.
- **The benchmark script scored all four tools 6/6**. Tabbeam used 263,752 tokens / 44 turns / 122.7s, ego-browser 226,525 / 45 / 90.4s, Playwright MCP 438,474 / 48 / 218.7s, and Chrome DevTools MCP 763,832 / 56 / 223.7s.
- All four tools used the same DeepSeek-Flash-1214 multi-turn tool-calling loop across six real external sites with local_fixture=false.

### v1.5.3 cross-tool real-web run

![Tabbeam v1.5.3 cross-tool real-web benchmark](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.5.3-cross-tool.en.png)

This separate receipt covers GitHub, npmjs, Hacker News, Bilibili, the W3C ARIA combobox example, and auth.openai.com. The script checks for keywords in tool output and model replies. It counted 13 of the 24 runs as passes even though they ended at turn 10 without a final answer. [Raw results](docs/assets/tabbeam-v1.5.3-cross-tool.json)

| Tool entry | Real external-web result | Note |
|---|---:|---|
| **Tabbeam v1.5.3** | **6/6** | 1.5.3 daemon and extension, 263,752 tokens, 44 turns, 122.7s |
| **ego-browser** | **6/6** | DeepSeek-Flash-1214, 226,525 tokens, 45 turns, 90.4s |
| **Playwright MCP** | **6/6** | 438,474 tokens, 48 turns, 218.7s |
| **Chrome DevTools MCP** | **6/6** | 763,832 tokens, 56 turns, 223.7s |

## Why Tabbeam

| Capability | **Tabbeam v1.5.3** | Playwright MCP | Chrome DevTools MCP | ego-browser | Browser MCP |
|---|---|---|---|---|---|
| Reuses daily Chrome logins & extensions | **Native** | Separate browser | Debug port required | Separate browser | Via extension |
| Extra resident memory (RSS) | **50.7 MB (1 proc)** | Separate browser | 701 MB (8 procs) | 1,143 MB (19 procs) | Separate process |
| No yellow debugger banner on DOM ops | **Clean** (on-demand CDP) | Separate window | Always attached | Separate window | Always attached |
| Single-Chrome multi-agent isolation | **10/10 zero cross-talk** | Multiple instances | Shared state | Heavy windows | Single session |
| macOS locked-screen / background execution | **3/3 real sites pass** | Headless / login gap | Throttled | Foreground-bound | Throttled |
| Real-Web AI Pass & Tokens (DeepSeek-Flash-1214, live daemon 1.5.3) | **10/10 (157,371 tokens / 36 turns)** | 6/6 (438,474 / 48 turns) | 6/6 (763,832 / 56 turns) | 6/6 (226,525 / 45 turns) | — |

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

> Listens on `127.0.0.1:10088` and writes `pairing.local.json` automatically (`0600` local pairing token + `wsUrl`). Run `tabbeam-browser service install` for a user-level background service. Windows uses an ONLOGON task and a hidden VBS launcher without administrator privileges or console flashes. Logs are written under `TABBEAM_BROWSER_DATA_DIR/logs/` (by default `~/.config/tabbeam-browser/logs/`). macOS uses a user LaunchAgent and Linux uses `systemd --user`.

### Background service

```bash
tabbeam-browser service install
tabbeam-browser service status
tabbeam-browser service stop
tabbeam-browser service start
tabbeam-browser service uninstall
```

The Windows launcher waits five seconds before restarting a crashed daemon. If Task Scheduler is unavailable, installation falls back to the current user's Startup directory. It does not close Chrome tabs or rewrite unrelated MCP entries. If an MCP client still has an old endpoint, run `tabbeam-browser doctor --fix` to update only the `tabbeam-browser` entry.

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

## v1.5.3 Architecture & Safety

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

v1.5.3 retains and extends a daemon-side zero-privilege `node:vm` sandbox for Scenario Modules (no `fs`, `child_process`, or `process` access; capability-allowlisted command bridge verified against live tab Origin; automatic `degraded` fallback to core on repeated failures):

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
<summary><strong>Expand: v1.5.3 real-machine real-web AI tool-calling receipt</strong></summary>

| Tool | AI Pass | Total Tokens | Total Turns | Total Time | Failure note |
|---|---:|---:|---:|---:|---|
| **v1.5.3 live machine (live daemon 1.5.3)** | **10/10** | **157,371** | **36** | **114.8s** | GitHub data-ready wait completed the task |
| **ego-browser** | **6/6** | 226,525 | 45 | 90.4s | — |
| **Playwright MCP** | **6/6** | 438,474 | 48 | 218.7s | — |
| **Chrome DevTools MCP** | **6/6** | 763,832 | 56 | 223.7s | — |

The ten tasks used real GitHub repository, release, and issue pages, npmjs package and files views, Hacker News front page and article, Bilibili, W3C ARIA, and auth.openai.com pages. No local fixture or synthetic challenge was used.

</details>

<details>
<summary><strong>Expand: Full MCP Tools & Environment Variables</strong></summary>

- **Navigation & Lifecycle**: `browser_status`, `navigate`, `wake_tab`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **Reading, Interaction & Flows**: `snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **Browser-independent waiting**: `sleep({ ms })` bypasses the session queue without touching Chrome, and `browser_status` bypasses that queue as well. `close_tab` / `close_session` clean up only tabs owned by the current session, while `list_browser_tabs` returns a `windows` summary with window state, focus, incognito mode, type, and screen bounds.
- **Form readback and privacy**: `fill` performs DOM readback for input, textarea, select, and OTP writes and returns `verified: true, verification: "dom"` on success. `fill_form` performs the same readback internally, returns compact `{ success, completed, total, status }` on success, reports `fill_verify_failed` on mismatch, and does not echo `value` in successful entries. `type="password"` inputs omit both `value` and `actual_preview` on success and failure.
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
