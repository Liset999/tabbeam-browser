# Scenario modules

Scenario modules are installed under `~/.tabbeam/modules/<name>` (or `TABBEAM_MODULES_DIR`). Each module is a directory with a `manifest.json`, an `impl.mjs`, and an optional `SKILL.md`. The daemon scans manifests without loading implementations. After explicit activation it reads `impl.mjs` as text, rejects static and dynamic imports plus `require(...)`, and compiles supported exports in a `node:vm` context with string and WebAssembly code generation disabled. Module code does not receive host `process`, filesystem, child-process, network, `fetch`, timers, or `Buffer`; its only host interaction is through capability-checked `context.command(...)` and optional `context.log(...)`. Synchronous execution is bounded by a VM timeout, and each tool call is bounded by its manifest timeout and the daemon-wide hard limit.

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

`name` is 1–64 characters matching `/^[a-z0-9][a-z0-9-]{0,63}$/`. `version` is a non-empty module version string. `description` and `author` are descriptive metadata. `allowedOrigins` contains exact HTTP or HTTPS origins, including port when present. Host wildcards such as `*`, `http://*`, `https://*`, and `https://*.example.com` are rejected when a manifest is scanned or installed. Loopback dynamic ports remain supported as `http://localhost:*`, `https://localhost:*`, `http://127.0.0.1:*`, or `https://127.0.0.1:*`. `capabilities` declares the controlled primitives a module may request. `timeoutMs` bounds each tool invocation. `tools` is the exported tool list. Every tool has a `name`, optional `description`, and JSON Schema `inputSchema`.

## Implementation

A tool is a function exported from `impl.mjs` with `export default`, `export const`, `export function`, or `export async function`. The first argument is validated tool input. The second is an isolated context containing the manifest, a controlled `command` function, and an optional `log` function. Commands are checked against the module capability and origin policy before reaching the daemon. No Node modules or host globals are available to module code. This VM boundary protects daemon privileges; it does not make page content, allowed site behavior, or module return values trustworthy.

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
| VM module sandbox | Direct access to daemon Node APIs, filesystem, process environment, network APIs, and string or WebAssembly code generation | Resource exhaustion from code that evades timeout mechanisms, or unsafe behavior inside an allowed page |
| Capability declaration | A module invoking primitives it did not request, including undeclared `cdp` | Abuse of a capability that the manifest legitimately declares |
| `chrome.debugger` approval | Accidental debugger/CDP attachment without explicit per-module approval | Page-level authorization, network policy, or a malicious approved module |

The daemon still enforces command allowlists, timeouts, pairing, and extension-side checks. Keep module code small, review it before activation, and grant CDP approval only when the module genuinely needs it.

When `navigate` or `attach_tab` opens an allowed origin, MCP adds a compact `available_modules` hint for matching inactive modules without importing or activating them.
