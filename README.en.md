> **Author: Lanbo**

# Tabbeam Browser

[![npm](https://img.shields.io/npm/v/tabbeam-browser?style=flat-square&logo=npm)](https://www.npmjs.com/package/tabbeam-browser)
[![Release](https://img.shields.io/github/v/release/Liset999/tabbeam-browser?style=flat-square)](https://github.com/Liset999/tabbeam-browser/releases)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

Tabbeam Browser connects MCP clients directly to your everyday Google Chrome profile through a lightweight MV3 extension and a local Node daemon. Pages stay inside your existing Chrome profile with your logins, cookies, and extensions intact—without launching a separate 1 GB+ browser, stealing active focus, or piling up tab groups.

Everyday DOM reading and interactions run via `chrome.scripting` with zero debugging banner; hover/drag, trusted keystrokes, file upload, PDF export, network capture, native JS dialogs, and raw CDP attach `chrome.debugger` only on demand and detach immediately after. Each MCP process owns an isolated session for concurrent background work, while visible foreground tabs render per-session Figma-style AI cursors (enabled by default, sound off by default, auto-hidden in screenshots).

### Core Capabilities

| Area | What Tabbeam Browser Provides |
|---|---|
| Shared Chrome profile & isolation | Reuses your logged-in Chrome profile in background tabs without stealing focus or creating tab groups; `finish_browser_work` cleans up only that session's temporary tabs |
| Complex DOM, forms & dialogs | Supports `<select>` (including `type: true`), Open & Closed Shadow DOM (`chrome.dom.openOrClosedShadowRoot`), same-origin & cross-origin iframes (`@ef<frameId>-<n>`), `fill_form`, click occlusion checks, `handle_dialog`, `drag`, `wait_for_download`, and cross-platform `send_keys` |
| Token-efficient reading & flows | Compact `snapshot` text capped at **11.5 KB** from 300 cards upward (`viewport_only`, `collapse_repeats`, `delta`), `read_page(mode="structured")`, paginated `list_browser_tabs`, and single-round `batch` execution |
| Motion inspection | `motion_observe` captures 60/120fps `requestAnimationFrame` curves alongside CSS Transition and WAAPI keyframes/easings |
| Hot reload & multi-session cursor | `tabbeam-browser reload`, `POST /reload`, and `--watch-ext` reload cleanly; default-ON per-session pointer skips background tabs and hides automatically during screenshots |

[简体中文](README.md) · **English**

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for architecture and troubleshooting, and [CHANGELOG.md](CHANGELOG.md) for release history.

---

## v1.5.0 Architecture and Measured Results

v1.5.0 brings MCP tools, daemon-side modules, and action safety under a progressively enabled architecture.

- **Progressive MCP tool exposure**: the default `slim` toolset exposes 26 tools, with `core`, `slim`, and `full` tiers available. Inactive Scenario Module implementations inject zero module-tool schemas; set `TABBEAM_MCP_CAPS=script` explicitly when `run_script` is needed.
- **Daemon-side Scenario Module protocol**: modules run in a zero-permission `node:vm` sandbox. The extension verifies the live tab URL against an exact Origin, commands are constrained by a capability allowlist, and repeated failures automatically move a module to `degraded` with a core fallback. Five official modules are included: `form-ops`, `frontend-qa`, `scroll-collector`, `webmcp-bridge`, and `api-spy`. `tabbeam module distill` compiles successful trajectories into modules.
- **Three-tier action safety gate**: `TABBEAM_ACTION_POLICY` supports `read-only`, `confirm-destructive`, and `allow`, and applies consistently to HTTP atomic commands, `batch`, `run_script`, and module bridges.
- **Hardening for real-browser edge cases**: background scrolling uses MessageChannel scheduling and a single 1000 ms MutationObserver grace window at the boundary, without stealing focus or showing a debugging banner; `wake_tab` and `navigate(wake_background)` hydrate frozen background or locked-screen pages through CDP; `/reload` buffers reconnects for 3 seconds without a visible disconnect; `evaluate` supports top-level `await` with a single CDP execution path for strict CSP; native `role=` locators, `fetch_with_cookies`, post-write `observe_changes` evidence with an automatic pre-write baseline, fast bounded-timeout screenshots for minimized windows, and `navigate` receipts with `createdNewTab` are included.

### v1.5.0 measured summary

These results come from separate acceptance runs, with conditions stated for each result.

- Unit tests: `npm test` **178/178 passed**.
- One-day Chrome 10-agent concurrent isolation stress test: **10/10 passed** in **2.044s**, with **0 cross-session collisions, 0 leaks**, and approximately **50.7 MB** daemon resident memory.
- 17-level AI challenge, six interleaved A/B rounds: `qy-ai/qy-deepseek-flash`, `--cursor on --post-action-diff`, default optimization stack. **51/51 (100%) passed**, with **0 leaks, 0 timeouts, and 0 max_turns**. The three-round mean was **291.0k tokens / 69.7 turns**, the lowest single round used **266,172 tokens**, and the default one-round smoke run used **67 turns**. Compared with the optimization-disabled group, tokens were **-34.32%**, turns **-37.43%**, and p95 time **-24.51%**.
- Real external-network validation while macOS was locked and black-screened (`CGSSessionScreenIsLocked=true`): `vercel.com`, `github.com/trending`, and `bilibili.com` **3/3 passed**. `wake_background` activated the pages as visible and completed snapshots, top-level `await`, screenshots (**199–849 ms**), and background-scroll exit with **0 leaks**.

---

## Benchmarks

Three controlled benchmark suites on the same macOS arm64 host (Apple M1 Pro, Chrome 158, Node 22, shared Chrome profile), verifying zero leaked tabs after every run:

### 1. Scaling & Multi-Step Performance Curves (Tabbeam 1.4.7)

![Tabbeam Browser scaling and multi-step curves](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/tabbeam-v1.4.7-curves.en.png)

- **3,000-card `snapshot` size & speed**: Tabbeam 1.4.7 caps response payload at **11.5 KB** from 300 cards upward (**42.3 ms** at 3,000 cards), while Playwright climbs to **416.4 KB (36.2×)** / 111.5 ms, Chrome DevTools MCP climbs to **436.3 KB (37.9×)** / 413.2 ms, and ego-browser climbs to **700.0 KB (60.8×)** / 336.8 ms.
- **1 → 12 action steps**: `batch` executes in **1 round-trip**, holding payload flat at **133 B** and **40.4 ms** for 12 steps vs **774 B (5.8×)** and **221.3 ms (5.5×)** sequentially.

### 2. L1–L13 (17-Level) Browser Challenge & Memory Footprint

![Tabbeam Browser L1–L13 pass matrix and resource efficiency](https://raw.githubusercontent.com/Liset999/tabbeam-browser/main/docs/assets/challenge-v1.4.7-overview.en.png)

| Tool | Scripted (3x) | Scripted time | Scripted payload | AI passed | AI time | AI tokens |
|---|---:|---:|---:|---:|---:|---:|
| **Tabbeam Browser 1.4.7** | **17/17** | 24,759.6 ms | **43.1 KB (1.0×)** | **17/17** | 153,924.6 ms | 437,539 |
| **ego-browser** | **17/17** | 18,036.2 ms | 452.9 KB (10.5×) | 16/17 | 130,570.0 ms | 312,698 |
| **Playwright** | 16/17 | **9,954.1 ms** | 247.4 KB (5.7×) | 16/17 | 286,330.4 ms | 414,309 |
| **Chrome DevTools MCP** | 14/17 | 37,959.8 ms | 574.3 KB (13.3×) | 16/17 | 195,727.6 ms | 512,410 |
| **Browser MCP** | 12/17 | 55,008.3 ms | — | 16/17 | 228,205.9 ms | 424,297 |
| **Kimi WebBridge** | 0/17 | 181,562.2 ms | — | 0/17 | 298,431.0 ms | 1,436,419 |
| **OpenCLI** | 0/17 | 185,216.5 ms | — | 0/17 | 219,385.0 ms | 40,211 |

- **Only tool passing 17/17 in both modes**: Tabbeam 1.4.7 clears all 17 levels in both 3-round scripted runs and DeepSeek AI (`qy-ai/qy-deepseek-flash`) with **0/0 leaked tabs**. On the 4 hardest levels (L2, L4, L10, L13), `qy-ai/gpt-6.3-astra` completes them in **53.2k tokens** total (L2 controlled `<select>` in **3 turns / 3.9k tokens**).
- **Extra resident memory (RSS)**: Tabbeam uses **49 MB (1 process)**—**14×–27× lighter** than Chrome DevTools MCP (701 MB, 8 procs), ego lite (1,143 MB, 19 procs), and agent-browser CLI (1,344 MB, 13 procs).

<details>
<summary>View all 17 challenge levels and scoring rules</summary>

The local challenge server generates randomized expected state per run and grades `/api/grade` from server-side state. Scripted runs take 3-round medians per level; AI runs let `qy-ai/qy-deepseek-flash` drive the full flow and verify zero leaked tabs after cleanup.

| Level | ID | Focus & Pass Criteria |
|---|---|---|
| `L1` | `L1_long_form` | Long dynamic form filling, conditional fields, and validation retry |
| `L2` | `L2_controlled_input` | React-style controlled inputs and `<select>` state linkage |
| `L3a` | `L3a_shadow_dom` | Open Shadow DOM element targeting and form submission |
| `L3b` | `L3b_iframe_same_origin` | Same-origin iframe form traversal and submission |
| `L3c` | `L3c_iframe_cross_origin` | Cross-origin iframe boundary targeting and submission |
| `L4` | `L4_async_lazy` | Async waiting, Toast detection, and lazy-loaded infinite list scrolling |
| `L5` | `L5_strict_csp` | JS evaluation under strict CSP (`unsafe-eval` disabled) |
| `L6` | `L6_large_list` | Accurate targeting inside a 3,000-item list |
| `L7` | `L7_new_tab` | `target=_blank` new-tab navigation and lifecycle cleanup |
| `L8a` | `L8a_file_upload` | `input[type=file]` upload and server verification |
| `L8b` | `L8b_js_dialog` | Intercepting and answering native `window.confirm` dialogs |
| `L8c` | `L8c_contenteditable` | Rich-text `contenteditable` editing and persistence |
| `L9` | `L9_occluded_click` | Overlay occlusion detection, dismissal, and real target click |
| `L10` | `L10_combobox_drag` | Keyboard-driven Combobox selection and pointer slider drag |
| `L11` | `L11_download_flow` | File export download trigger and completion/content check |
| `L12` | `L12_closed_shadow_nested_iframe` | SPA route change + nested iframes + Closed Shadow DOM |
| `L13` | `L13_frontend_replicate` | Design-token reading + hover capture + WAAPI motion replication |

</details>

---

## Setup (3 Steps)

Requires Node.js 18+ and Google Chrome.

### Step 1: Start the local daemon (pick one)

- **Option 1: npm / npx (Recommended)** — syncs the extension to `~/.config/tabbeam-browser/extension` and prints its path:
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

> Listens on `127.0.0.1:10088` and writes `pairing.local.json` automatically (including `wsUrl`). `start` runs in the foreground; keep it running in the background with `launchd` on macOS, `systemd` on Linux, or `pm2` / an open terminal on Windows. The MCP process only forwards requests and does not start the daemon.

### Step 2: Load the Chrome extension (required)

1. Open `chrome://extensions` in your single target Chrome profile.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the extension directory:
   - Using `npx`: `~/.config/tabbeam-browser/extension` (`npx -y tabbeam-browser@latest extension-path`);
   - Using Release / Git: the repo's `extension/` folder.

The extension reads the local pairing file and connects automatically (load in one profile only to avoid port contention).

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

If using Release / Git instead of `npx`, set `command` to `node` and `args` to `["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]`.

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
tabbeam-browser status                 # Show daemon and extension connection status
tabbeam-browser doctor                 # Diagnose port, config directory, and extension path
tabbeam-browser mcp                    # Start MCP stdio server
tabbeam-browser extension-path         # Sync extension to stable path and print it
tabbeam-browser bench                  # Run local latency & payload benchmark
```

---

## FAQ

**How do I upgrade without manually clicking Reload in Chrome?**
Restart the updated daemon (`npx -y tabbeam-browser@latest` refreshes `~/.config/tabbeam-browser/extension`), then run `npx -y tabbeam-browser@latest reload` or `POST /reload` to hot-reload the extension in Chrome.

**Does the AI Cursor clutter screenshots or background tabs?**
The AI Cursor renders only in visible foreground tabs (background tabs skip rendering), `[data-tabbeam-ui]` nodes are excluded from DOM snapshots/probes, and `screenshot` automatically hides and restores the cursor unless `include_cursor: true` is passed. Disable it in the extension popup or pass `cursor: false` per call.

**Do screenshots burn tokens?**
Use `snapshot` (`viewport_only`, `collapse_repeats`, `delta`; capped at 400 interactive nodes with truncation flags) or `read_page(mode: "structured")` for everyday page reading. `screenshot` writes images to disk and returns the path (`full_page: true` and minimized-window CDP fallback included).

**Does a strict page CSP block JS?**
`snapshot`, `find`, `click`, `fill`, `fill_form`, and `read_page` never evaluate strings and work on strict-CSP sites. `evaluate` automatically falls back to CDP `Runtime.evaluate` when `unsafe-eval` is blocked and detaches right after (`via: "cdp"`).

**Do parallel agents collide?**
Each MCP process gets its own session by default, and `finish_browser_work` closes only that session's temporary tabs (keeping borrowed tabs and `mark_tab` tabs). Set the same `TABBEAM_BROWSER_SESSION` when sharing tabs across tasks.

**`spawn npx ENOENT` on Windows?**
Use `"command": "cmd", "args": ["/c", "npx", "-y", "tabbeam-browser", "mcp"]`.

## Tools & Config

<details>
<summary>MCP tools and on-demand capabilities</summary>

- **Navigation & Lifecycle**: `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work`
- **Reading, Interaction & Flows**: `snapshot`, `find`, `read_page`, `wait`, `click`, `handle_dialog`, `fill`, `fill_form`, `evaluate`, `fetch_with_cookies`, `batch`, `run_script`
- **On-Demand Debugger & Files**: `hover`, `drag`, `scroll`, `mouse_click`, `send_keys`, `wait_for_download`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`, `screenshot`, `motion_observe`, `motion_test`
- **Scenario Module management**: `modules_list`, `modules_search`, `modules_activate`, `modules_deactivate`; module tools are injected only after activation

</details>

| Env Variable | Default | Notes |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Loopback bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | HTTP / WebSocket port |
| `TABBEAM_BROWSER_SESSION` | Random per MCP process | Default session name, or set explicitly to share tabs |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional Bearer token for `/status` & `/command` |
| `TABBEAM_BROWSER_DATA_DIR` | `~/.config/tabbeam-browser` | Pairing file and synced extension directory |
| `TABBEAM_BROWSER_OUTPUT_DIR` | `<tmpdir>/tabbeam-browser` | Default screenshot/PDF output directory (`0700`/`0600`) |
| `TABBEAM_MCP_TOOLSET` | `slim` | `core`, `slim`, and `full` tiers; slim exposes 26 tools by default |
| `TABBEAM_MCP_CAPS` | *(empty)* | Comma-separated optional capabilities; set `script` to enable `run_script` |
| `TABBEAM_ACTION_POLICY` | `allow` | Action gate: `read-only`, `confirm-destructive`, or `allow` |

Legacy `LANBO_BRIDGE_*` names remain supported (`TABBEAM_BROWSER_*` takes precedence).

The daemon blocks cross-origin browser `Origin` headers and non-`application/json` `POST /command` calls, uses a `0600` pairing token between daemon and extension, and redacts auth/secret fields in `network` capture.

```bash
npm test
```

## License

[MIT](LICENSE)
