## 1.5.0 - 2026-12-13

- Added slim progressive MCP tool exposure and lazy Scenario Module protocol v1 with origin, capability, timeout, and degraded-state enforcement.
- Added module CLI management and frontend-qa/form-ops examples.
- Added `scroll` `until_selector` / `until_text` loop support, automatic `opened_tabs` reporting on `click`, `hover` focus emulation + immediate debugger detach, native `role=` / `loc=role:` Shadow DOM accessible locators, and `fetch_with_cookies` in page MAIN world.
- Added daemon-side isolated `run_script` VM runner (`daemon/script-runner.mjs`) with `page.*` and `browser.*` helpers, step limit (40), timeout protection, and output truncation (scoped to `TABBEAM_MCP_CAPS=script` and `full` so default `core`/`slim` stay clean).
- Hardened `run_script` (`script_illegal_api` diagnostics + 2-strike MCP session circuit breaker `script_circuit_open`), fixed HTTP `/command` `module:` origin verification via live `list_tabs`, hardened `contenteditable` CDP/DOM readback verification & `readOnly`/`disabled` guards, added `scroll(until)` container `selector` + 2-strike stall detection (`scroll_until_not_found`), added cross-window `chrome.tabs.onCreated` popup capture on `click`, and upgraded WebMCP probing for Chrome 160 `getTools()`.
- Added official scenario modules `scroll-collector` (single-round-trip in-page async scroll & deduplicated virtual list collector with 2-strike stall stop, default 30ms interval) and `webmcp-bridge` (Chrome 160 WebMCP `discover_tools` / `call_tool`), and extended `run_script` `browser.*` helpers (`tabs`, `open`, `close`, `batch`) while keeping `script_illegal_api` protection.

# Changelog

## Unreleased

- `pageSnapshot` and `findDeep` skip closed Shadow DOM probes for SVG and ineligible HTML tags while retaining open roots and custom elements.
- `click`, `fill`, and `fill_form` with `observe_changes: true` now capture a missing baseline before the first write so its receipt can report new controls immediately.
- Added opt-in background-tab wake/hydration after navigation and bounded command buffering while an extension reconnects during `/reload`.
- Screenshot requests fail quickly for minimized windows and use bounded CDP capture with debugger cleanup; navigation results report whether a new tab was created.
- Run activated Scenario Module implementations inside a restricted `node:vm` context with import/require rejection, command/log-only host bridges, and manifest-bounded tool timeouts; reject wildcard host Origins while retaining exact and loopback dynamic-port rules.
- Add hover submenu waits and snapshots, mutation-based DOM settle waits, final-path-only download results, and fast navigation reporting when a JavaScript dialog blocks loading.

## 1.4.8 - 2026-12-12

- Added the local Swarm Ops demo with API-token forwarding, daemon-port discovery, live SSE metrics, and demo-tab reuse to avoid duplicate tabs.
- Sanitized installation feedback so it contains reproducible guidance without personal machine paths.
- Added `status` and `doctor` CLI diagnostics with actionable daemon and extension setup guidance.
- Added bounded `find` results with explicit truncation metadata and a short-lived per-tab snapshot cache that invalidates on writes and tab cleanup.


## 1.4.7 - 2026-12-12

- Switched multi-session AI Cursor (`aiCursorEnabled`) to default-ON (sound remains default-OFF; background tabs still skip rendering; `cursor: false` disables per call) and automatically hide `[data-tabbeam-ui]` during `screenshot` unless `include_cursor: true` is passed.
- Fixed `fill` and `fill_form` `<select>` handling when `type: true`, added `scrollDelta` / `contentHeight` / `contentHeightDelta` feedback to `scroll`, and hardened `withTabQueue` timeouts, `withTimeout` cancellation, debugger attach/detach deduplication, dialog cleanup, AI cursor fade-animation races, `/reload` & `--watch-ext` races, `TABBEAM_MCP_TOOLSET=slim` call-time enforcement, first-run `pairing.local.json` writes under `TABBEAM_BROWSER_DATA_DIR`, `send_keys` schema, and CLI `reload` stdout flushing (`bin/cli.mjs`, `daemon/mcp.mjs`, `daemon/server.mjs`, `extension/background.js`).
- Added independent `v1.4.7` L1–L13 verification matrix (`docs/assets/challenge-v1.4.7-matrix.md`, `.json`), passing 52/52 unit tests, 17/17×3 scripted, 17/17 DeepSeek AI, and 4/4 targeted GPT-6.3 Astra re-runs with zero leaked tabs.

## 1.4.6 - 2026-12-12

- Upgraded the default-OFF AI Cursor to a Figma-style vector pointer with smooth curved trajectory interpolation, target highlight box, click ripple, and an optional default-OFF Web Audio stereo Demo Sound toggle (`extension/popup.html`, `extension/popup.js`, `extension/background.js`); added `scripts/demo_multi_cursor.mjs` for 4-session concurrent same-page demo.
- Added `list_browser_tabs` filtering and pagination (`query`, `url_contains`, `title_contains`, `current_window_only`, `limit` default 20, `offset`, `totalCount`) sorted by active + newest tab ID to eliminate multi-tab token bloat.
- Added `snapshot` `collapse_repeats: true` to fold long repetitive sibling runs and `read_page` `mode: "structured"` for single-call structured extraction of headings, forms, tables, lists, and links.

## 1.4.5 - 2026-12-12

- Added hot reload (`reload_extension` in extension, `POST /reload` + `--watch-ext` in daemon, and `tabbeam-browser reload` CLI) so extension updates reload cleanly without manual `chrome://extensions` clicks.
- Added `viewport_only` filtering to `snapshot` and tightened AI/MCP tool schemas for lower token usage.
- Merged cross-platform Windows & robustness improvements: complete `resolveKeySpec` key table + `send_keys` `Input.insertText`/`text`/`unmodifiedText`, `screenshot` CDP fallback + `full_page: true` with immediate debugger detach, `TABBEAM_BROWSER_DATA_DIR` & `TABBEAM_BROWSER_OUTPUT_DIR` with `0700`/`0600` permissions, `scheduleReconnect()` on missing `wsUrl` + `.unref()`, and actionable `daemon_unreachable` MCP guidance.
- Added default-OFF multi-session concurrent AI Cursor (`chrome.storage.local.aiCursorEnabled` + popup toggle + per-call `cursor` override) keyed by session name, using pure inline styles + `element.animate()` outside `<body>` with `[data-tabbeam-ui]` excluded from snapshots/reads/occlusion/motion probes and viewport anti-jitter `scrollIntoView` guards.

## 1.4.4 - 2026-12-11

- Compact `snapshot` defaults to concise text lines (`interactive`, `selector`, `depth`, and `delta` incremental diffing supported; `format: "tree"` preserved for structured compatibility) and appends `<select>` `<option>` value/label summaries plus `<label>`/`#id` hints.
- Added `fill_form` batch form-filling (with single-call frame-0 fast path and multi-frame fallback) and `batch` `compact: true` / per-action `snapshot: true` piggyback options, alongside slimmer MCP schemas and `TABBEAM_MCP_TOOLSET=slim`.
- `click` now detects disabled/`aria-disabled`/hidden elements and `elementFromPoint` overlay occlusion (`covered by ...`), unless `force: true` is passed.
- Added `fill(..., { type: true, clear, press_enter, delay_ms })` for real CDP keyboard events on comboboxes, `drag` for stepped CDP mouse drag, and `wait_for_download` / `list_downloads` via `chrome.downloads` (`extension/manifest.json` adds `"downloads"` permission) with `read_text` preview in `daemon/server.mjs`; CDP attach remains on-demand and detaches immediately.
- Added closed Shadow DOM traversal via MV3 `chrome.dom.openOrClosedShadowRoot`, nested multi-frame handling with stale-ref diagnostics, transient `Execution context was destroyed` retries, and tighter `wait`/`scroll` settle intervals.

## 1.4.3 - 2026-12-11

- `fill` now supports `<select>` elements via `HTMLSelectElement.prototype`, matching by option `value`, text, or label and dispatching bubbling `input` and `change` events for controlled components.
- `snapshot`, `find`, `read_page`, `click`, `fill`, `wait`, `hover`, `mouse_click`, `screenshot`, `scroll`, and `upload` now traverse Open Shadow DOM recursively and target same-origin and cross-origin iframes via MV3 `chrome.scripting.executeScript({ allFrames: true })` and `@ef<frameId>-<n>` refs without attaching `chrome.debugger`.
- `scroll` now uses instant scrolling and scrollable-container detection in hidden background tabs (`document.hidden`) and avoids attaching `chrome.debugger` for background `delta_y` scrolls, unblocking lazy-loading pages.
- Added native JS `alert`/`confirm`/`prompt` dialog handling: `click`/`mouse_click`/`send_keys`/`evaluate` accept `dialog: "accept" | "dismiss" | { action, promptText }`, plus a standalone `handle_dialog` tool/action that detaches `chrome.debugger` immediately after handling.
- `close_tab`, `close_session`, `finish_browser_work`, `handle_dialog`, and `detach_debugger` now bypass `tabQueues` and wipe per-tab runtime state, while `executeScript`, `cdpSend`, `withTabQueue`, and `handleCommand` enforce bounded timeouts to prevent tab deadlocks and leaks.

## Unreleased

- The extension probes the daemon's `/status` over HTTP before opening the WebSocket. A stopped daemon now shows as "守护进程未运行" in the popup with the start command, instead of only failing WebSocket attempts.
- `snapshot` no longer drops nodes beyond its 400-node limit silently: replies carry `nodes_truncated`, `node_limit` and `candidates_total`, and aria output ends with a `[truncated]` line.
- README: `start` runs in the foreground, the MCP process does not start the daemon, Windows has no built-in background option, and `ERR_CONNECTION_REFUSED` on the extension error page means the daemon is not listening.

## 1.4.2 - 2026-12-11

- `evaluate` falls back to the debugger's `Runtime.evaluate` on pages whose CSP forbids `unsafe-eval`, then detaches immediately. It also no longer re-runs code that threw at runtime.
- `navigate` waits for a real navigation before reporting completion, so it no longer returns early on the previous page's `complete` state. `background: false` also brings an existing tab forward.
- Each MCP process now gets its own session by default, so parallel agents do not share or close each other's tabs.
- The MCP adapter's socket timeout now stays above the daemon's batch budget, and its reported version follows `package.json`.
- Windows: fixed the daemon entry check and made `send_keys` map `mod` to Ctrl outside macOS.
- Daemon, CLI, MCP, and the extension now share validated host and port configuration, including the legacy `LANBO_BRIDGE_*` names. Pairing files record the active WebSocket address.
- Commands targeting one tab are serialized, session ownership is checked, and batch responses retain completed steps and failure indexes.
- Screenshot, PDF, motion capture, upload cleanup, request-body aborts, and process shutdown paths now handle concurrent or interrupted work safely.

## 1.4.0 - 2026-12-11

- Added an optional `TABBEAM_BROWSER_API_TOKEN` for local HTTP callers.
- Added automatic bearer-token forwarding in the MCP stdio adapter.
- Added a temporary mouse-pointer favicon while an operation is running on a page.
- Restored the original favicon when the operation completes.
- Added open-source packaging files and installation, security, and testing documentation.
- Kept the existing tab-closing behavior unchanged.
- Renamed the project to Tabbeam Browser and kept legacy LANBO_BRIDGE environment names and pairing files readable during migration.
- Redacted common sensitive fields returned by the normal network inspection tool.

## 1.4.9 - 2026-12-12

- Added fast navigation readiness with `wait_until` and `wait_for` selector or text conditions.
- Added optional terminal compact delta snapshots to `batch` and concise page state summaries to write receipts.
- Refined the multi-agent Studio canvas with live composition, nested preview, drag-and-drop modules, cursor choreography, and opt-in audio feedback.
