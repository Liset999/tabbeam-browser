# Installation and upgrade feedback

This document records issues observed while installing Tabbeam Browser 1.4.7 on Windows through the npm package and connecting the Chrome extension. It is intended for reproducible maintenance and release verification.

## Installation issues

### Git clone failed with Schannel credentials error

`git clone https://github.com/Liset999/tabbeam-browser.git` failed with `SEC_E_NO_CREDENTIALS` in a managed Windows environment.

Workaround used: install the published package with npm through the configured local proxy. A source ZIP was later used for source-level tests.

### npm cache permission error

The configured npm cache returned `EPERM` while fetching the package.

Workaround used: set `npm_config_cache` to a writable workspace cache before running `npm install`.

### User configuration directories were not writable in the managed environment

Creating the default user configuration directory returned `EPERM`.

Workaround used: set `npm_config_cache` and `TABBEAM_BROWSER_DATA_DIR` to writable, user-owned directories. This is a deployment-environment workaround, not a product requirement.

### Default daemon ports were rejected

Ports `10088` and `10089` returned `permission was denied` when the daemon tried to listen in that managed environment. A user-selected high port succeeded.

Workaround used: set `TABBEAM_BROWSER_PORT` to an available user-selected port and verify `/status` before connecting MCP.

### Extension must be loaded manually

Installing the npm package does not automatically install the unpacked Chrome extension into the active Profile. The extension must be loaded from the generated extension directory through `chrome://extensions` with Developer mode enabled.

The daemon reported `extension_connected: false` until this step was completed, then reported `extension_connected: true` with extension version `1.4.7`.

## Upgrade verification

1. Check daemon `/status` and require `running=true` and `extension_connected=true`.
2. Open the unpacked extension directory in the target Chrome Profile.
3. Run the local Swarm Ops demo and verify the active tab title.
4. Verify multi-agent events, real page operations, final rows, and metrics.
5. Run source tests from a source checkout. The npm package intentionally omits `test/` and challenge scripts.
6. Run `git diff --check` and ensure pairing files, screenshots, caches, and runtime output are excluded.

## Security handling

Do not commit pairing tokens, cookies, screenshots containing private data, npm caches, or user-specific Chrome state. The paths and environment variables above describe setup only.
