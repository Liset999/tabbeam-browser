# Tabbeam Browser

Tabbeam Browser connects a local MCP server to a Chrome extension. It is designed for local browser automation where the user keeps control of a normal Chrome profile.

## What it provides

- background navigation and tab lifecycle management
- semantic and ARIA snapshots with reusable element references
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

The default listener is `127.0.0.1:10088`. The daemon creates a pairing token at `~/.config/tabbeam-browser/pairing-token` with mode `0600`. During migration it also accepts an existing `~/.config/lanbo-browser-bridge/pairing-token` file.

Load `extension/` as an unpacked extension at `chrome://extensions`, then open the extension popup and select the pairing-token file if pairing is required.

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
- `test/` protocol and integration tests
