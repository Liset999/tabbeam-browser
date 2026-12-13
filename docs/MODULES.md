# Scenario Modules

A module is a directory containing `manifest.json`, `impl.mjs`, and an optional `SKILL.md`. The manifest declares `name`, `version`, `description`, `allowedOrigins`, `capabilities`, `timeoutMs`, and `tools`. Implementations export one function per tool. Modules are scanned lazily and imported only after `module enable` or MCP `modules_activate`.

Install and manage modules with `tabbeam-browser module list`, `install <local-path>`, `enable <name>`, `disable <name>`, and `remove <name>`. Set `TABBEAM_MODULES_DIR` for an isolated directory in tests. The daemon enforces origin and capability declarations, global timeouts, and a three-failure degraded state. Page text and module results are returned under explicit `page` or `module` boundaries.

Pairing tokens authenticate the extension WebSocket and prevent another local profile from controlling the bridge. Origin allowlists restrict a module to declared sites. Module capability declarations restrict DOM, network, cookies/fetch, and CDP access. `chrome.debugger` remains disabled until local approval. These controls do not make an untrusted browser page safe, and they do not replace operating-system or Chrome profile permissions.

WebMCP integration may use `document.modelContext.registerTool` as a read-only probe. It is an optional hook and never activates a module or expands its allowlist automatically.
