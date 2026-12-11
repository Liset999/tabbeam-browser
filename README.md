# Tabbeam Browser

**Fast, token-efficient Chrome automation via MCP — using your existing Chrome profile, without stealing focus.**

Tabbeam Browser pairs a lightweight Chrome Manifest V3 extension with a local daemon and MCP stdio server. Your agents work in background tabs with compact snapshots and single-round `batch` execution while you keep browsing normally.

## Key Features

- **Keep your Chrome**: Attaches directly to your chosen Chrome profile with existing logins and extensions—no separate Chromium browser to install or migrate data into.
- **Zero-disruption background tabs**: New tabs open in the background by default, without creating tab groups or stealing window focus. Temporary tabs clean up automatically when work finishes.
- **Token-efficient snapshots**: Returns compact structured snapshots with reusable `@e` element references—smaller than full accessibility trees and without echoing unrelated browser tabs.
- **Single-round `batch` execution**: Chain `navigate`, `fill`, `click`, `wait`, `evaluate`, and cleanup into a single MCP call to eliminate multi-turn LLM round-trips.
- **On-demand debugging**: Standard DOM actions (`snapshot`, `find`, `click`, `fill`, `read_page`, `evaluate`) run via `chrome.scripting` with no debugger banner. `chrome.debugger` attaches only when you call trusted input, file upload, PDF, network capture, or raw CDP.
- **Zero-config local pairing**: Starting the daemon syncs a local pairing token automatically—just load `extension/` in Chrome and it connects immediately.

## Requirements

- Node.js 18+
- Google Chrome
- Any MCP client (Claude Code, Codex, Cursor, OpenCode, etc.)

## Quick Start

### 1. Install and start the daemon

```bash
git clone https://github.com/Liset999/tabbeam-browser.git
cd tabbeam-browser
npm install
npm start
```

The daemon listens on `127.0.0.1:10088` and writes a local pairing token automatically.

### 2. Load the Chrome extension

1. Open `chrome://extensions` in the Chrome profile you want agents to use.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.

The extension reads the local pairing file and connects automatically.

### 3. Add to your MCP client

```json
{
  "mcpServers": {
    "tabbeam-browser": {
      "command": "node",
      "args": ["/absolute/path/to/tabbeam-browser/daemon/mcp.mjs"]
    }
  }
}
```

## Single-Round Batch Execution

Instead of spending 5 separate LLM turns to open a page, fill a form, click submit, read the result, and close the tab, send one `batch` call:

```json
{
  "action": "batch",
  "args": {
    "steps": [
      { "action": "navigate", "args": { "url": "https://example.com/search", "newTab": true, "background": true } },
      { "action": "fill", "args": { "selector": "#query", "value": "tabbeam" } },
      { "action": "click", "args": { "selector": "#run-search" } },
      { "action": "evaluate", "args": { "code": "document.querySelector('#result').textContent" }, "capture": true },
      { "action": "finish_browser_work" }
    ]
  }
}
```

`tabId` propagates automatically from `navigate` to subsequent steps, and `return_mode: "last"` (default) keeps the response compact by returning only step statuses, `captured` outputs, and the final result.

## Tools

| Category | Tools |
|---|---|
| **Navigation & Lifecycle** | `browser_status`, `navigate`, `find_tab`, `list_tabs`, `list_browser_tabs`, `attach_tab`, `mark_tab`, `close_tab`, `close_session`, `finish_browser_work` |
| **Reading & Interaction** | `snapshot`, `find`, `read_page`, `wait`, `click`, `fill`, `evaluate`, `batch`, `screenshot`, `motion_test` |
| **On-Demand Debugger** | `mouse_click`, `send_keys`, `upload`, `save_as_pdf`, `network`, `cdp`, `detach_debugger` |

## Benchmarks

Controlled local benchmark (macOS arm64, 3-run median, identical HTML served from `127.0.0.1` with zero network variance or login-state differences). Note: `ego lite` runs in its own bundled Chromium app while the other tools run against Chrome.

### Fixture A: 30-card interactive page (open → snapshot → fill → click → read → cleanup)

| Tool | `snapshot` time | `snapshot` size | `fill` + `click` | Total time | Total payload (est. tokens) |
|---|---:|---:|---:|---:|---:|
| **Tabbeam 1.4.0 (`batch`, 1 call)** | — | — | — | **513.2 ms** | **604 B (~151 tok)** |
| **Tabbeam 1.4.0 (sequential)** | **25.1 ms** | 3,895 B | 32.4 ms | 647.7 ms | 4,417 B (~1,104 tok) |
| **ego lite 2.3.1** | 61.4 ms | **3,766 B** | 727.7 ms | 1,934.0 ms | ~4,000 B (~1,000 tok) |
| **Kimi WebBridge 2.0.41** | 46.7 ms | 12,204 B | **16.6 ms** | 586.7 ms | 12,894 B (~3,224 tok) |

### Fixture B: 256 KB static GitHub repo page snapshot

| Tool | `snapshot` time | `snapshot` size | Relative size |
|---|---:|---:|---:|
| **Tabbeam 1.4.0** | **39.0 ms** | **7,802 B (~1,951 tok)** | **1.0x** |
| **ego lite 2.3.1** | 44.2 ms | 11,512 B (~2,878 tok) | 1.48x |
| **Kimi WebBridge 2.0.41** | 87.3 ms | 32,920 B (~8,230 tok) | 4.22x |

Run the benchmark on your own machine:

```bash
npm run bench
```

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `TABBEAM_BROWSER_HOST` | `127.0.0.1` | Daemon bind host |
| `TABBEAM_BROWSER_PORT` | `10088` | Daemon HTTP/WebSocket port |
| `TABBEAM_BROWSER_SESSION` | `mcp-default` | Default MCP session name |
| `TABBEAM_BROWSER_API_TOKEN` | *(empty)* | Optional bearer token (`Authorization: Bearer <token>`) for `/status` and `/command` |

## Security

- Binds to `127.0.0.1` only, with a `0600` pairing token between the daemon and extension.
- Optional `TABBEAM_BROWSER_API_TOKEN` authenticates local HTTP/MCP callers.
- `network` redacts common authorization headers, cookies, tokens, and secret fields automatically.

## Development

```bash
npm test
```

## License

MIT
