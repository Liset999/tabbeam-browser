# Tabbeam Browser

Tabbeam Browser connects a local MCP server to a Chrome extension. It is designed for local browser automation where the user keeps control of a normal Chrome profile.

## What it provides

- background navigation and tab lifecycle management
- semantic and ARIA snapshots with reusable element references
- single-round `batch` execution to chain multiple actions in one tool call
- click, fill, keyboard, screenshot, PDF and file upload operations
- optional Chrome DevTools Protocol and network inspection tools
- pairing between the extension and a local daemon
- an optional local HTTP API token for callers of `/status` and `/command`
- a temporary mouse-pointer favicon while a page is being operated

The pointer favicon is page-local and is restored after each command. It is a visual activity indicator only.

## Requirements

- Node.js 18 or newer
- Google Chrome with permission to load an unpacked extension
- an MCP client that can launch a stdio server

## Install

```sh
npm install
```

Start the daemon:

```sh
npm start
```

The default listener is `127.0.0.1:10088`. On startup, the daemon creates a pairing token at `~/.config/tabbeam-browser/pairing-token` (mode `0600`) and mirrors it to `extension/pairing.local.json` (gitignored, mode `0600`). During migration it also accepts an existing `~/.config/lanbo-browser-bridge/pairing-token` file.

Load `extension/` as an unpacked extension at `chrome://extensions`. The extension automatically reads `pairing.local.json` and connects without manual pairing. Manual pairing via the extension popup remains available as a fallback.

## MCP configuration

Configure your MCP client to launch:

```sh
node /absolute/path/to/tabbeam-browser/daemon/mcp.mjs
```

The client inherits `TABBEAM_BROWSER_HOST`, `TABBEAM_BROWSER_PORT`, `TABBEAM_BROWSER_SESSION`, and `TABBEAM_BROWSER_API_TOKEN` from its environment. The old `LANBO_BRIDGE_*` names remain accepted for migration.

## Local API authentication

By default the daemon only listens on loopback. Set `TABBEAM_BROWSER_API_TOKEN` when other local processes should prove their identity before calling `/status` or `/command`.

```sh
TABBEAM_BROWSER_API_TOKEN='replace-with-a-random-secret' npm start
```

Callers send either `Authorization: Bearer <token>` or `X-Tabbeam-Browser-Token: <token>`. The legacy `X-Lanbo-Bridge-Token` header is accepted during migration. The MCP stdio bridge sends a bearer token only when an API token environment variable is explicitly set.

The WebSocket extension pairing still uses the pairing token. Keep both tokens private.

## Benchmarks

Run the reproducible local + remote benchmark against your own Chrome profile:

```sh
npm run bench
```

Single-machine reference measurement (macOS arm64, same Chrome profile, same fixture & public GitHub repo page, 2026-12-11):

### Local 30-card interactive fixture (6 steps: open → snapshot → fill → click → read → cleanup)

| Tool | `snapshot` time | `snapshot` size | `fill` + `click` | Total payload (est. tokens) | Footprint |
|---|---:|---:|---:|---:|---|
| **Tabbeam 1.4.0** | 27.4 ms | **3,895 B (~974 tok)** | **44.4 ms** | **4,417 B (~1,104 tok)** | Unpacked MV3 extension in your existing Chrome |
| **ego lite 2.3.1** | **14.6 ms** | **3,766 B (~941 tok)** | 829.5 ms | ~4,000 B (~1,000 tok) | Separate 155 MB Chromium app |
| **Kimi WebBridge 2.0.41** | 42.4 ms | 12,204 B (~3,051 tok) | 102.7 ms | 12,864 B (~3,216 tok) | Extension (defaults to foreground / tab groups) |
| **Chrome DevTools MCP** | — | 6,279 B (~1,570 tok) | — | ~10,080 B (~2,520 tok) | Echoes all open Chrome tab URLs on page open/close |

### Real page: `https://github.com/Liset999/tabbeam-browser` (open → snapshot → cleanup)

| Tool | `snapshot` time | `snapshot` size | Total payload (est. tokens) | Relative size |
|---|---:|---:|---:|---:|
| **Tabbeam 1.4.0** | 146.8 ms | **6,237 B (~1,559 tok)** | **6,541 B (~1,635 tok)** | **1.0x** |
| **ego lite 2.3.1** | **33.3 ms** | 20,332 B (~5,083 tok) | ~20,400 B (~5,100 tok) | 3.12x |
| **Chrome DevTools MCP** | — | 16,777 B (~4,194 tok) | ~20,577 B (~5,144 tok) | 3.15x |
| **Kimi WebBridge 2.0.41** | 78.8 ms | 21,200 B (~5,300 tok) | 21,525 B (~5,381 tok) | 3.29x |

Trade-offs observed in this run: Tabbeam produces ~3x smaller snapshots on complex pages and keeps interactions fast without requiring a separate browser app; `ego lite` has faster engine-level snapshot extraction on large pages and supports single-round JS scripting.

With Tabbeam's `batch` tool (`navigate → fill → click → evaluate(capture) → finish_browser_work` in a single round-trip), the same local fixture flow completes in **1 tool call** returning **605 B (~151 tokens)**.

## Tests

```sh
npm test
```

Tests use an in-process fake extension and do not open the real Chrome profile.

## Security and privacy

This project can execute JavaScript in pages, send trusted input, upload local files, inspect network traffic, and send raw CDP commands. Treat a running daemon as a powerful local control surface. Keep it bound to loopback, protect the API token, and review MCP tool access before exposing it to another process.

Network inspection may encounter credentials or personal data. The normal `network` tool redacts common authorization, cookie, token, secret, password, and API-key fields in headers, URLs, JSON bodies, and form-like bodies. Raw `cdp` calls can still request unredacted browser data, so treat them as a privileged local operation. Do not publish captured network output, pairing tokens, screenshots, browser profiles, or local launch-agent files in a repository.

## Project layout

- `extension/` Chrome Manifest V3 extension
- `daemon/server.mjs` local HTTP and WebSocket daemon
- `daemon/mcp.mjs` MCP stdio adapter
- `scripts/benchmark.mjs` reproducible latency and payload benchmark
- `test/` protocol and integration tests
