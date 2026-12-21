---
name: tabbeam-browser
description: |
  Control the user's real, logged-in Chrome profile via Tabbeam Browser MCP tools or its local HTTP bridge
  (`http://127.0.0.1:10088`). Zero tab-group clutter, zero permission popups, default background tabs,
  and no debugger banner for read/evaluate/snapshot/click/fill. Use when automating web tasks, testing
  web apps, reading authenticated pages, handling downloads, or running multi-account incognito flows.
metadata:
  version: "1.5.7"
---

# Tabbeam Browser (`tabbeam-browser`)

Local Chrome extension + Node.js daemon & MCP bridge for letting AI agents work inside a real Chrome profile with minimal token overhead.

- **Local daemon**: `http://127.0.0.1:10088` (`/status`, `/command`, `/reload`, `/ws`)

## User-level background service

Run `tabbeam-browser service install` to install a per-user service. Windows creates an `ONLOGON` Task Scheduler task and a hidden VBS launcher under the resolved data directory. It uses no elevation and writes `logs/daemon.log` and `logs/daemon.err.log`; the launcher retries after a five-second crash backoff. If Task Scheduler is unavailable, the installer falls back to the current user's Startup directory. macOS uses `~/Library/LaunchAgents/com.tabbeam.browser.plist` and Linux uses `systemd --user`.

Use `tabbeam-browser service status|start|stop|uninstall` to manage it. Run `tabbeam-browser doctor --fix` when an MCP client has a stale endpoint. The repair edits only the `tabbeam-browser` entry and preserves all other MCP servers.
- **Setup / Doctor**: `npx tabbeam-browser doctor` / `npx tabbeam-browser install`

## Core Efficiency Rules

1. **Batch deterministic steps**: Combine consecutive form fills, clicks, and waits in the same page into a single `fill_form` or `batch` (`compact: true`, `include_snapshot: true`) instead of round-tripping one tool call per click.
2. **Observe semantically, screenshot sparingly**: Use `snapshot` (`interactive: true`, `viewport_only: true`, `delta: true`, `collapse_repeats: true`), `read_page` (`mode: "structured"`), or `evaluate` for normal DOM work. Reserve `screenshot` for Canvas/WebGL or visual layout QA.
3. **Incremental DOM observation for popovers & submenus (`v1.5.2+`)**: Pass `observe_changes: true` (and optional `settle_ms: 500`) directly on `click` or `hover` when opening dropdowns, popovers, or cascading menus (React/AntD/Radix/Feishu `rc-menu`). Tabbeam returns `state_changes.added_elements` with ready-to-use `@e` refs without re-snapshotting the whole page.
4. **Treat fill success as a readback contract (`v1.5.3+`)**: Plain `fill` returns `verified: true` with `verification: "dom"` for verified input, textarea, select, and OTP writes. `fill_form` enforces DOM readback internally and fails with `fill_verify_failed` on a mismatch, then returns compact `{ success, completed, total, status }` on success without echoing `value`; DOM verification still does not prove a framework's private model accepted the value, so use a page-specific postcondition when submitting controlled forms. Password inputs omit both `value` and `actual_preview` on success and failure.
5. **Conditional waits & explicit delays**: Prefer `navigate({ wait_until: "domcontentloaded", wait_for: "<selector>" })` or `wait({ selector })` / `wait({ text })`. For browser-independent long waits, use `sleep({ ms })`, which bypasses the session queue and does not touch Chrome; `browser_status` also bypasses that queue. For short page pauses, pass `wait({ ms: 300 })`.
6. **Bounded batch reads**: Pass `return_all: true` (or `capture: true` per step) and `max_total_ms` (default `42000`) when chaining multiple `read_page` / `evaluate` calls so partial results return cleanly before timeout.
7. **Progressive Scenario Modules (`v1.5+`)**: When `navigate` or `attach_tab` reports `available_modules`, call `modules_activate(name)` to load domain tools (`<module>__<tool>`), and `modules_deactivate` when finished. Built-in `api-spy` supports HTTPS origins for `fetch`/`XHR` inspection.
8. **Incognito isolation, keep-awake & selectors (`v1.5.2+`)**:
   - Use `navigate({ url, incognito: true })` for isolated multi-account / clean-cookie flows (requires "Allow in Incognito" enabled on the extension; `finish_browser_work` closes incognito session windows automatically).
   - Pass `keep_awake: true` (or `wake_background: true`) for video/heavy SPA pages throttled in background tabs.
   - `click`, `hover`, and `fill` support `:has-text("...")` / `text=...` selectors and prefer the first visible match.
   - `wait_for_download` dynamically extends outer HTTP/MCP timeout beyond 15s for slow downloads; camelCase aliases (`timeoutMs`, `observeChanges`, `settleMs`, `maxChars`, `waitUntil`, `wakeBackground`) are accepted.
9. **Recover a known tab after session drift (`v1.5.7+`)**: When a long-running SPA workflow is resumed by a new MCP process, pass `auto_attach: true` together with an explicit `tabId` on `evaluate`, `batch`, or `run_script`. Tabbeam reattaches that known tab as borrowed before a write. The flag is opt-in and does not weaken ordinary session isolation.
10. **Bound large evaluate replies (`v1.5.7+`)**: Pass `evaluate({ max_chars: 60000 })` for large JSON or source inspection. If the cap is exceeded, the reply sets `truncated: true`, preserves a bounded string preview, and reports `original_type` and `original_chars` so the next probe can target a smaller field.
11. **EasyEDA multi-frame readiness (`v1.5.7+`)**: Install the bundled module once via `tabbeam-browser module install <pkg-or-repo>/modules/easyeda` (since `ModuleManager` scans `~/.tabbeam/modules/`). On `lceda.cn`, `easyeda.com`, or `www.easyeda.com`, activate the suggested `easyeda` module on demand. Use `easyeda__list_frames` for a read-only inventory of same-origin `frame_*` editors, `easyeda__wait_ready` with explicit `min_parts`/`min_wires`/`min_footprints`/`require_svg` postconditions instead of fixed sleeps (note: real EasyEDA PCB iframes expose `svg_children: 1` vs `18` on schematics, so avoid `min_svg_children > 1` for PCBs), and `easyeda__classify_error` for structured site-runtime, empty-cache, API-shape, and not-ready diagnostics. The module never writes or saves documents.

## Tool Surface (MCP)

- **Tabs & sessions**: `browser_status`, `list_browser_tabs` (supports `query`, `url_contains`, `limit`), `list_tabs`, `navigate`, `find_tab`, `attach_tab`, `close_tab`, `close_session`, `mark_tab`, `finish_browser_work`
- **Observation & wait (no debugger banner)**: `snapshot` (`format: "compact"|"tree"|"aria"`), `find`, `read_page`, `wait`, `evaluate`
- **Interaction & export**: `click`, `fill`, `fill_form`, `batch`, `drag`, `hover`, `screenshot`, `mouse_click`, `send_keys`, `upload`, `wait_for_download`, `handle_dialog`, `save_as_pdf`, `network`, `cdp`, `detach_debugger`
- **On-demand EasyEDA module**: `modules_activate({ name: "easyeda" })` exposes `easyeda__list_frames`, `easyeda__wait_ready`, and `easyeda__classify_error` only after origin verification. The default MCP tool count remains unchanged.

## Cleanup

- Use `sleep({ ms })` for long-running external agent or page tasks. It waits without touching Chrome or the current browser session, so it is safer than repeatedly probing a page or using native screen control.
- Always close temporary working tabs with `close_tab` or `finish_browser_work`.
- `close_tab` and `close_session` are available in the default slim MCP surface. They serialize with other calls in the same `session`, so a cleanup followed by `list_browser_tabs` returns an up-to-date inventory.
- `close_session` closes only tabs owned by the current session. Borrowed, deliverable, and handoff tabs are returned in separate fields and remain open.
- `list_browser_tabs` returns a deterministic `windows` summary with each window's `state`, `focused`, `incognito`, `type`, and available screen bounds. Use it to diagnose minimized, fullscreen, or externally positioned windows before screenshot or UI work.
- If `mouse_click`, `send_keys`, `network`, or `save_as_pdf` attached `chrome.debugger`, call `detach_debugger` when done.

## Direct HTTP Bridge (Scripts)

- Status: `GET http://127.0.0.1:10088/status`
- Command: `POST http://127.0.0.1:10088/command` with `{"action": "...", "args": {...}, "session": "..."}` (`session` is accepted at top-level or inside `args.session`; conflicting values return HTTP `400 session_conflict`).
