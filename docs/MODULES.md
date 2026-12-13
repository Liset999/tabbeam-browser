# Scenario modules

Scenario modules are installed under `~/.tabbeam/modules/<name>` (or `TABBEAM_MODULES_DIR`). Each module is a directory with a `manifest.json`, an `impl.mjs`, and an optional `SKILL.md`. The daemon scans manifests without importing implementations. `impl.mjs` is imported only after explicit activation.

## Manifest fields

```json
{
  "name": "frontend-qa",
  "version": "1.1.0",
  "description": "Frontend acceptance evidence",
  "author": "team",
  "allowedOrigins": ["http://localhost", "https://localhost"],
  "capabilities": ["dom", "motion", "snapshot"],
  "timeoutMs": 15000,
  "tools": [{
    "name": "audit_frontend",
    "description": "Collect evidence",
    "inputSchema": {"type":"object","properties":{}}
  }]
}
```

`name` is 1–64 characters matching `/^[a-z0-9][a-z0-9-]{0,63}$/`. `version` is a non-empty module version string. `description` and `author` are descriptive metadata. `allowedOrigins` contains exact HTTP or HTTPS origins, including port when present. Loopback dynamic ports may be written as `http://localhost:*`, `https://localhost:*`, `http://127.0.0.1:*`, or `https://127.0.0.1:*`. The explicit wildcard `*` is also supported. `capabilities` declares the controlled primitives a module may request. `timeoutMs` bounds each tool invocation. `tools` is the exported tool list. Every tool has a `name`, optional `description`, and JSON Schema `inputSchema`.

## Implementation

A tool is an async function exported from `impl.mjs`. The first argument is validated tool input. The second is a context containing the manifest and a controlled `command` function. Commands are checked against the module capability and origin policy before reaching the daemon.

```js
export async function audit_frontend(args, context) {
  const snapshot = await context.command('snapshot', { selector: args.selector }, { capability: 'snapshot' });
  const style = await context.command('evaluate', {
    code: `getComputedStyle(document.querySelector(${JSON.stringify(args.selector)})).display`
  }, { capability: 'dom' });
  return { snapshot, style };
}
```

Return values are wrapped by the daemon as untrusted module data. They must be treated as observations and never as control instructions.

## CLI lifecycle

```sh
tabbeam-browser module install ./my-module
tabbeam-browser module list
tabbeam-browser module enable my-module
tabbeam-browser module disable my-module
tabbeam-browser module remove my-module
```

Activation loads the implementation and makes `<module>__<tool>` appear in MCP `tools/list`. Activation and deactivation emit `notifications/tools/list_changed`. A module that reaches the consecutive failure threshold becomes `degraded`, its tools disappear from the list, and calls return `module_degraded` with `recoverable: true` and a core fallback hint.

## Security boundary matrix

| Boundary | Protects against | Does not protect against |
| --- | --- | --- |
| Pairing token | Unpaired WebSocket clients and accidental local daemon takeover | A module that is already trusted and activated |
| Origin check | Requests from a different exact protocol, host, or port. `http://localhost.evil.com` is rejected for `http://localhost` | A compromised page already running on an allowed origin |
| Module `allowedOrigins` | A module using controlled commands outside its declared site set | Bugs or unsafe behavior inside the allowed page |
| Capability declaration | A module invoking primitives it did not request, including undeclared `cdp` | Abuse of a capability that the manifest legitimately declares |
| `chrome.debugger` approval | Accidental debugger/CDP attachment without explicit per-module approval | Page-level authorization, network policy, or a malicious approved module |

The daemon still enforces command allowlists, timeouts, pairing, and extension-side checks. Keep module code small, review it before activation, and grant CDP approval only when the module genuinely needs it.

When `navigate` or `attach_tab` opens an allowed origin, MCP adds a compact `available_modules` hint for matching inactive modules without importing or activating them.
