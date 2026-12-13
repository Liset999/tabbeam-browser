# webmcp-bridge

Use `webmcp-bridge` when a page exposes Chrome 160 native WebMCP tools (`document.modelContext` / `navigator.modelContext`) so agents can invoke site actions directly without fragile CSS selectors.

Tools:
- `webmcp-bridge__discover_tools({ timeout_ms?, tabId? })`: Waits up to `timeout_ms` (default `2000` ms) via `waitForToolsUntil` if needed and extracts `{ name, description, inputSchema, source }` explicitly from `getTools()`.
- `webmcp-bridge__call_tool({ name, arguments?, tabId? })`: Looks up the named tool and executes `tool.execute(arguments)` or `modelContext.callTool(name, arguments)`, returning structured results or explicit `tool_not_found` / `webmcp_unavailable` errors.
