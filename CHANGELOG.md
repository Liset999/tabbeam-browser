# Changelog

## Unreleased

- The extension probes the daemon's `/status` over HTTP before opening the WebSocket. A stopped daemon now shows as "守护进程未运行" in the popup with the start command, instead of only failing WebSocket attempts.
- `snapshot` no longer drops nodes beyond its 400-node limit silently: replies carry `nodes_truncated`, `node_limit` and `candidates_total`, and aria output ends with a `[truncated]` line.
- README: `start` runs in the foreground, the MCP process does not start the daemon, Windows has no built-in background option, and `ERR_CONNECTION_REFUSED` on the extension error page means the daemon is not listening.
- `fill` now supports `<select>` elements (matching by option `value` or visible label) instead of throwing `Illegal invocation` on `HTMLInputElement.prototype`.
- `send_keys` now supports full navigation/editing/function keys (`ArrowLeft`/`ArrowRight`, `Delete`, `Home`, `End`, `PageUp`/`PageDown`, `Insert`, `F1`–`F12`), accurate `Digit0`–`Digit9` and US punctuation key codes, printable `text` dispatch on `keyDown`, literal `+` chords (`Ctrl++`), and an optional `text` mode via `Input.insertText`.
- `screenshot` now falls back to CDP `Page.captureScreenshot` when `chrome.tabs.captureVisibleTab` fails (e.g. minimized or occluded windows) and supports `full_page: true` (`captureBeyondViewport`).
- Added optional `TABBEAM_BROWSER_DATA_DIR` and `TABBEAM_BROWSER_OUTPUT_DIR` environment overrides and restricted default screenshot/PDF artifact permissions (`0600` on POSIX).
- Improved MCP `daemon_unreachable` error messages with actionable startup steps, ensured the extension schedules reconnect when loaded before `pairing.local.json` exists, and fixed Windows test isolation (`USERPROFILE` / `TABBEAM_BROWSER_DATA_DIR`) and shutdown assertions.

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
