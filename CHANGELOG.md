# Changelog

## [Unreleased]

## [1.5.7] - 2026-12-21

### Added

- Added the on-demand `easyeda` Scenario Module with read-only `list_frames`, `wait_ready`, and `classify_error` tools. The module uses exact origin checks for `lceda.cn`, `easyeda.com`, and `www.easyeda.com`, reports same-origin `frame_*` cache/SVG diagnostics, and keeps the default MCP tool count at 29.

### Fixed

- Added explicit session recovery with `auto_attach` for known tabs while keeping `close_tab` outside automatic claims.
- Bounded large `evaluate` replies with `max_chars`, corrected escaped-string length accounting, and added the module host sleep bridge so readiness polling backs off when a page wait fails.
- Counted EasyEDA's lowercase schematic dictionaries (`schlib`, `wire`, `netlabel`) and uppercase PCB dictionaries, excluding `frame_lib_*` from schematic part counts and reading `head.docType`.

### Release checklist

- Static validation, unit tests, and `npm pack --dry-run` are complete.
- Real EasyEDA page interaction and Windows service/extension reload have not been run for this candidate. They remain required before tagging or publishing.

## [1.5.6] - 2026-12-20

### Fixed

- Preserved the resolved data directory, host, and port in Windows logon startup launchers.
- Reported schtasks failures when installation falls back to the Startup folder and covered fallback lifecycle boundaries.

## [1.5.5] - 2026-12-19

### Added

- Added cross-platform user-level daemon service management (`tabbeam-browser service install|uninstall|status|start|stop`): Windows uses non-admin `ONLOGON` Task Scheduler tasks with Startup folder fallback, hidden VBS launcher, 5-second crash restart backoff, and user data-dir logs (`TABBEAM_BROWSER_DATA_DIR/logs/`); macOS/Linux map to user-level `launchd` and `systemd --user`.

### Fixed

- Unified host/port resolution across daemon, MCP bridge, and `doctor`, adding drift detection for legacy `18765` MCP client entries and `tabbeam-browser doctor --fix` to surgically update only the `tabbeam-browser` MCP entry without touching other configs or open tabs.

## [1.5.4] - 2026-12-19

### Fixed

- Added lifecycle and diagnostics coverage for `close_tab`, `close_session`, and `list_browser_tabs` with its deterministic `windows` summary. Session-backed MCP calls remain serialized per session.
- Made the browser-independent `sleep({ ms })` tool bypass the `DEFAULT_SESSION` queue, with `browser_status` bypassing that queue as well, so long waits do not delay browser calls.
- Added DOM readback verification for plain `fill`, including native `<select>` and OTP writes, plus `fill_form`; mismatches return `fill_verify_failed`.
- Kept password input values private by omitting both `value` and `actual_preview` from `fill` success and failure responses. Successful `fill_form` responses omit `value` and use the compact `{ success, completed, total, status }` shape.

### Verified

- Slice 2 real-web acceptance measured `sleep(1500)` at `1555.6ms`, concurrent `browser_status` at `27.5ms`, and concurrent `list_browser_tabs` at `31.4ms`; the latter returned one `windows` summary.
- A GitHub incognito `#password` field accepted the dummy fill through both `fill` and `fill_form` without echoing `value` or `actual_preview`. A live native `<select>` on `https://the-internet.herokuapp.com/dropdown` and a controlled Vue input on `https://element-plus.org/en-US/component/input` accepted the readback-verified `fill` checks and compact `fill_form` checks.
- `close_session` closed all 4/4 tabs opened by the acceptance session with `failedTabs=[]`; the baseline and final inventories both contained 3 tabs with identical IDs. The live MCP `fill_form` wrapper exposed `success`, `completed`, `total`, and `status` without a per-entry `verified` field.

## [1.5.3] - 2026-12-15

### Release candidate

### Verified

- Real external ten-task run with DeepSeek-Flash-1214 recorded in docs/assets/tabbeam-v1.5.3-realweb.json. The daemon and Chrome extension both reported 1.5.3, completing 10/10 page-receipt tasks with 157,371 tokens, 36 turns, and 114.8 seconds. The GitHub repository task now waits for the Latest commit data before the AI loop.

- Synchronized package, extension manifest, MCP-reported, and packaged skill metadata to version 1.5.3.
- Kept the date-picker production fix and CqInput main-world experiment out of this candidate pending separate validation.

- Cross-tool real-web receipt in docs/assets/tabbeam-v1.5.3-cross-tool.json used the same DeepSeek-Flash-1214 multi-turn loop through qy-ai/qy-deepseek-flash with local_fixture=false. Tabbeam 1.5.3, ego-browser, Playwright MCP, and Chrome DevTools MCP each completed 6/6.

- Added the v1.5.3 candidate cross-tool real-web scripts, JSON receipt, and bilingual charts. The receipt records the 1.5.3 live daemon and extension versions after the real-machine rerun, uses DeepSeek-Flash-1214 through qy-ai/qy-deepseek-flash, and preserves integration failures without fabricating page results.

## [1.5.2] - 2026-12-15

### Fixed

- Hardened DOM and CDP primitives for Feishu, React, and Ant Design controls, including controlled inputs, comboboxes, shadow DOM, iframes, and real keyboard/mouse dispatch.
- Added incremental MutationObserver references and safer background-page unthrottling with `domcontentloaded` readiness probes.
- Isolated incognito windows and expanded diagnostics for tab ownership and lifecycle state.
- Recovered service-worker sessions across extension reloads with a bounded 60-second handoff.
- Routed `args.session` consistently and added Playwright-compatible `:has-text()` and `text=` selector handling.
- Added dynamic download timeouts and camelCase argument aliases.
- Fixed clean-install packaging so the recursively synchronized extension matches the packaged daemon.
- Fixed click error serialization so structured `blocked`/`coveredBy` failures keep a readable message instead of `[object Object]`. Real W3C ARIA combobox option targeting now supports typing `al`, selecting Alabama, and verifying the final value.

### Verified

- Real-web AI tool-calling benchmark with DeepSeek-Flash-1214 completed 6/6 tasks on Tabbeam in 168,625 tokens, 40 turns, and 93.3 seconds.

## [1.5.1] - 2026-12-14

### Changed

- Added official `16/32/48/128px` Tabbeam Browser icons to `extension/icons/` and wired `icons` + `action.default_icon` in `extension/manifest.json` so Chrome toolbar and extension cards render the Tabbeam logo instead of a fallback letter icon.
- Added the Tabbeam logo to `extension/popup.html` and polished the popup toggle labels (`AI 光标提示` / `操作提示音`).
- Updated README and benchmark assets, and added automated CI plus tag-driven Release and OIDC npm publish workflows.

## [1.5.0] - 2026-12-14

### Added

- Added progressive MCP tool exposure with `core`, `slim`, and `full` tiers. The default `slim` tier exposes 26 tools, while inactive Scenario Module implementations contribute no module-tool schemas. `run_script` is opt-in through `TABBEAM_MCP_CAPS=script`.
- Added the daemon-side Scenario Module protocol with zero-permission `node:vm` execution, exact live-tab Origin verification, capability allowlists, bounded timeouts, automatic `degraded` state, and core fallback.
- Added the five official modules `form-ops`, `frontend-qa`, `scroll-collector`, `webmcp-bridge`, and `api-spy`, plus the `tabbeam module distill` trajectory compiler.
- Added `fetch_with_cookies`, native `role=` / `loc=role:` locators, `scroll` target loops with selector or text matching, automatic `opened_tabs` receipts, hover focus emulation, and Chrome 160 WebMCP probing.

### Changed

- Promoted first-observation fusion and L1 bounded batches to the default AI challenge stack, while retaining positive switches and adding negative switches. `--no-batch` disables both optimizations. (c54677e)
- Added `TABBEAM_ACTION_POLICY` with `read-only`, `confirm-destructive`, and `allow` modes across HTTP atomic commands, `batch`, `run_script`, and module bridges.
- Added daemon-side `run_script` helpers for `page.*` and `browser.*`, with a 40-step limit, timeout and output bounds, explicit capability gating, and session circuit-breaker recovery.
- Added bounded reconnect buffering during `/reload`, background-tab wake and hydration after navigation, fast navigation receipts with `createdNewTab`, and minimized-window screenshot handling with bounded CDP capture.

### Fixed

- Added top-level `await` support to `evaluate` without replaying runtime evaluation errors, including the strict-CSP CDP path. (7deea3e)
- Added a single 1000 ms MutationObserver grace window when hidden-page scrolling reaches a boundary, while preserving timer-free MessageChannel progress and avoiding focus changes. (c7cc194)
- Added `scripts/challenge/summarize_ab.mjs` to validate paired challenge receipts, summarize A/B results, and redact failure details. (f0c1a4d)
- Hardened contenteditable readback and read-only/disabled guards, first-write observation baselines, popup capture, container-scroll stall detection, and WebMCP `getTools()` probing.

### Security

- Enforced exact or approved loopback-dynamic module Origins and rejected wildcard host Origins.
- Restricted Scenario Module bridges to declared capabilities and command/log host bridges inside the sandbox.
- Applied the action policy gate consistently at HTTP, batch, script, and module entry points. Pairing tokens remain local with restrictive file permissions, and network capture redacts common authentication and secret fields.

## [1.4.9] - 2026-12-12

- Added fast navigation readiness with `wait_until` and `wait_for` selector or text conditions.
- Added optional terminal compact delta snapshots to `batch` and concise page state summaries to write receipts.
- Refined the multi-agent Studio canvas with live composition, nested preview, drag-and-drop modules, cursor choreography, and opt-in audio feedback.

## [1.4.8] - 2026-12-12

- Added the local Swarm Ops demo with API-token forwarding, daemon-port discovery, live SSE metrics, and demo-tab reuse to avoid duplicate tabs.
- Sanitized installation feedback so it contains reproducible guidance without personal machine paths.
- Added `status` and `doctor` CLI diagnostics with actionable daemon and extension setup guidance.
- Added bounded `find` results with explicit truncation metadata and a short-lived per-tab snapshot cache that invalidates on writes and tab cleanup.

- Switched multi-session AI Cursor (`aiCursorEnabled`) to default-ON (sound remains default-OFF; background tabs still skip rendering; `cursor: false` disables per call) and automatically hide `[data-tabbeam-ui]` during `screenshot` unless `include_cursor: true` is passed.
- Fixed `fill` and `fill_form` `<select>` handling when `type: true`, added `scrollDelta` / `contentHeight` / `contentHeightDelta` feedback to `scroll`, and hardened `withTabQueue` timeouts, `withTimeout` cancellation, debugger attach/detach deduplication, dialog cleanup, AI cursor fade-animation races, `/reload` & `--watch-ext` races, `TABBEAM_MCP_TOOLSET=slim` call-time enforcement, first-run `pairing.local.json` writes under `TABBEAM_BROWSER_DATA_DIR`, `send_keys` schema, and CLI `reload` stdout flushing (`bin/cli.mjs`, `daemon/mcp.mjs`, `daemon/server.mjs`, `extension/background.js`).
- Added an independent browser capability verification matrix with zero leaked tabs.

## [1.4.6] - 2026-12-12

- Upgraded the default-OFF AI Cursor to a Figma-style vector pointer with smooth curved trajectory interpolation, target highlight box, click ripple, and an optional default-OFF Web Audio stereo Demo Sound toggle (`extension/popup.html`, `extension/popup.js`, `extension/background.js`); added `scripts/demo_multi_cursor.mjs` for 4-session concurrent same-page demo.
- Added `list_browser_tabs` filtering and pagination (`query`, `url_contains`, `title_contains`, `current_window_only`, `limit` default 20, `offset`, `totalCount`) sorted by active + newest tab ID to eliminate multi-tab token bloat.
- Added `snapshot` `collapse_repeats: true` to fold long repetitive sibling runs and `read_page` `mode: "structured"` for single-call structured extraction of headings, forms, tables, lists, and links.

## [1.4.5] - 2026-12-12

- Added hot reload (`reload_extension` in extension, `POST /reload` + `--watch-ext` in daemon, and `tabbeam-browser reload` CLI) so extension updates reload cleanly without manual `chrome://extensions` clicks.
- Added `viewport_only` filtering to `snapshot` and tightened AI/MCP tool schemas for lower token usage.
- Merged cross-platform Windows & robustness improvements: complete `resolveKeySpec` key table + `send_keys` `Input.insertText`/`text`/`unmodifiedText`, `screenshot` CDP fallback + `full_page: true` with immediate debugger detach, `TABBEAM_BROWSER_DATA_DIR` & `TABBEAM_BROWSER_OUTPUT_DIR` with `0700`/`0600` permissions, `scheduleReconnect()` on missing `wsUrl` + `.unref()`, and actionable `daemon_unreachable` MCP guidance.
- Added default-OFF multi-session concurrent AI Cursor (`chrome.storage.local.aiCursorEnabled` + popup toggle + per-call `cursor` override) keyed by session name, using pure inline styles + `element.animate()` outside `<body>` with `[data-tabbeam-ui]` excluded from snapshots/reads/occlusion/motion probes and viewport anti-jitter `scrollIntoView` guards.

## [1.4.4] - 2026-12-11

- Compact `snapshot` defaults to concise text lines (`interactive`, `selector`, `depth`, and `delta` incremental diffing supported; `format: "tree"` preserved for structured compatibility) and appends `<select>` `<option>` value/label summaries plus `<label>`/`#id` hints.
- Added `fill_form` batch form-filling (with single-call frame-0 fast path and multi-frame fallback) and `batch` `compact: true` / per-action `snapshot: true` piggyback options, alongside slimmer MCP schemas and `TABBEAM_MCP_TOOLSET=slim`.
- `click` now detects disabled/`aria-disabled`/hidden elements and `elementFromPoint` overlay occlusion (`covered by ...`), unless `force: true` is passed.
- Added `fill(..., { type: true, clear, press_enter, delay_ms })` for real CDP keyboard events on comboboxes, `drag` for stepped CDP mouse drag, and `wait_for_download` / `list_downloads` via `chrome.downloads` (`extension/manifest.json` adds `"downloads"` permission) with `read_text` preview in `daemon/server.mjs`; CDP attach remains on-demand and detaches immediately.
- Added closed Shadow DOM traversal via MV3 `chrome.dom.openOrClosedShadowRoot`, nested multi-frame handling with stale-ref diagnostics, transient `Execution context was destroyed` retries, and tighter `wait`/`scroll` settle intervals.

## [1.4.3] - 2026-12-11

- `fill` now supports `<select>` elements via `HTMLSelectElement.prototype`, matching by option `value`, text, or label and dispatching bubbling `input` and `change` events for controlled components.
- `snapshot`, `find`, `read_page`, `click`, `fill`, `wait`, `hover`, `mouse_click`, `screenshot`, `scroll`, and `upload` now traverse Open Shadow DOM recursively and target same-origin and cross-origin iframes via MV3 `chrome.scripting.executeScript({ allFrames: true })` and `@ef<frameId>-<n>` refs without attaching `chrome.debugger`.
- `scroll` now uses instant scrolling and scrollable-container detection in hidden background tabs (`document.hidden`) and avoids attaching `chrome.debugger` for background `delta_y` scrolls, unblocking lazy-loading pages.
- Added native JS `alert`/`confirm`/`prompt` dialog handling: `click`/`mouse_click`/`send_keys`/`evaluate` accept `dialog: "accept" | "dismiss" | { action, promptText }`, plus a standalone `handle_dialog` tool/action that detaches `chrome.debugger` immediately after handling.
- `close_tab`, `close_session`, `finish_browser_work`, `handle_dialog`, and `detach_debugger` now bypass `tabQueues` and wipe per-tab runtime state, while `executeScript`, `cdpSend`, `withTabQueue`, and `handleCommand` enforce bounded timeouts to prevent tab deadlocks and leaks.

## [1.4.2] - 2026-12-11

- `evaluate` falls back to the debugger's `Runtime.evaluate` on pages whose CSP forbids `unsafe-eval`, then detaches immediately. It also no longer re-runs code that threw at runtime.
- `navigate` waits for a real navigation before reporting completion, so it no longer returns early on the previous page's `complete` state. `background: false` also brings an existing tab forward.
- Each MCP process now gets its own session by default, so parallel agents do not share or close each other's tabs.
- The MCP adapter's socket timeout now stays above the daemon's batch budget, and its reported version follows `package.json`.
- Windows: fixed the daemon entry check and made `send_keys` map `mod` to Ctrl outside macOS.
- Daemon, CLI, MCP, and the extension now share validated host and port configuration, including the legacy `LANBO_BRIDGE_*` names. Pairing files record the active WebSocket address.
- Commands targeting one tab are serialized, session ownership is checked, and batch responses retain completed steps and failure indexes.
- Screenshot, PDF, motion capture, upload cleanup, request-body aborts, and process shutdown paths now handle concurrent or interrupted work safely.

## [1.4.0] - 2026-12-11

- Added an optional `TABBEAM_BROWSER_API_TOKEN` for local HTTP callers.
- Added automatic bearer-token forwarding in the MCP stdio adapter.
- Added a temporary mouse-pointer favicon while an operation is running on a page.
- Restored the original favicon when the operation completes.
- Added open-source packaging files and installation, security, and testing documentation.
- Kept the existing tab-closing behavior unchanged.
- Renamed the project to Tabbeam Browser and kept legacy LANBO_BRIDGE environment names and pairing files readable during migration.
- Redacted common sensitive fields returned by the normal network inspection tool.

## Historical notes (version unconfirmed)

Commit `acdb466` recorded these changes as unreleased. The `v1.4.7` tag still listed them that way.

- The extension probes the daemon's `/status` over HTTP before opening the WebSocket. A stopped daemon now shows as "守护进程未运行" in the popup with the start command, instead of only failing WebSocket attempts.
- `snapshot` no longer drops nodes beyond its 400-node limit silently: replies carry `nodes_truncated`, `node_limit` and `candidates_total`, and aria output ends with a `[truncated]` line.
- README: `start` runs in the foreground, the MCP process does not start the daemon, Windows has no built-in background option, and `ERR_CONNECTION_REFUSED` on the extension error page means the daemon is not listening.
