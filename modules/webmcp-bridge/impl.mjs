function commandRequired(context) {
  if (typeof context?.command !== 'function') {
    throw new Error('webmcp-bridge requires a controlled command context');
  }
  return context.command;
}

function withTabId(args, tabId) {
  return tabId == null ? args : { ...args, tabId };
}

function commandValue(reply) {
  if (reply?.ok === false) {
    const msg = reply?.error?.message || reply?.error || 'webmcp-bridge evaluate failed';
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    if (reply?.error?.code) err.code = reply.error.code;
    throw err;
  }
  return reply?.data?.value ?? reply?.value ?? reply?.data ?? reply;
}

/**
 * Discover Chrome 160 WebMCP tools registered on document.modelContext or navigator.modelContext.
 */
export async function discover_tools(args = {}, context = {}) {
  const command = commandRequired(context);
  const rawTimeout = args.timeout_ms !== undefined ? Number(args.timeout_ms) : 2000;
  const timeoutMs = Math.min(15000, Math.max(0, Number.isFinite(rawTimeout) ? Math.round(rawTimeout) : 2000));

  const reply = await command(
    'evaluate',
    withTabId({
      timeout_ms: Math.max(5000, timeoutMs + 2000),
      code: `(async () => {
        const docCtx = typeof document !== 'undefined' ? document.modelContext : null;
        const navCtx = typeof navigator !== 'undefined' ? navigator.modelContext : null;
        const ctx = docCtx || navCtx || null;
        const hasWaitForToolsUntil = Boolean(
          (docCtx && typeof docCtx.waitForToolsUntil === 'function') ||
          (navCtx && typeof navCtx.waitForToolsUntil === 'function')
        );
        if (!ctx) {
          return {
            available: false,
            documentModelContext: false,
            navigatorModelContext: false,
            count: 0,
            tools: [],
            hasWaitForToolsUntil: false,
          };
        }

        const readList = async () => {
          if (typeof ctx.getTools !== 'function') return [];
          try {
            const list = await ctx.getTools();
            if (Array.isArray(list)) return list;
            if (list && typeof list[Symbol.iterator] === 'function') return Array.from(list);
          } catch {}
          return [];
        };

        let rawTools = await readList();
        const waitMs = ${JSON.stringify(timeoutMs)};
        if (rawTools.length === 0 && waitMs > 0 && typeof ctx.waitForToolsUntil === 'function') {
          let timer;
          try {
            await Promise.race([
              Promise.resolve()
                .then(() => ctx.waitForToolsUntil((tools) => (Array.isArray(tools) ? tools.length > 0 : Boolean(tools))))
                .catch(() => {}),
              new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          rawTools = await readList();
        }

        const tools = rawTools.slice(0, 100).map((tool) => ({
          name: tool?.name ?? null,
          description: tool?.description ?? '',
          inputSchema: tool?.inputSchema ?? null,
          source: tool?.source ?? tool?.window ?? null,
        }));

        return {
          available: true,
          documentModelContext: Boolean(docCtx),
          navigatorModelContext: Boolean(navCtx),
          count: rawTools.length,
          tools,
          hasWaitForToolsUntil,
        };
      })()`,
    }, args.tabId),
    { capability: 'dom' },
  );

  return commandValue(reply) || {
    available: false,
    documentModelContext: false,
    navigatorModelContext: false,
    count: 0,
    tools: [],
    hasWaitForToolsUntil: false,
  };
}

/**
 * Execute a discovered WebMCP tool by name inside the target tab.
 */
export async function call_tool(args = {}, context = {}) {
  const command = commandRequired(context);
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name) {
    return { ok: false, error: 'bad_request', message: 'call_tool requires a non-empty tool name' };
  }
  const toolArgs = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
    ? args.arguments
    : {};

  const reply = await command(
    'evaluate',
    withTabId({
      code: `(async () => {
        const toolName = ${JSON.stringify(name)};
        const toolArgs = ${JSON.stringify(toolArgs)};
        const docCtx = typeof document !== 'undefined' ? document.modelContext : null;
        const navCtx = typeof navigator !== 'undefined' ? navigator.modelContext : null;
        const ctx = docCtx || navCtx || null;
        if (!ctx) {
          return {
            ok: false,
            error: 'webmcp_unavailable',
            name: toolName,
            message: 'Neither document.modelContext nor navigator.modelContext is available',
          };
        }

        let rawTools = [];
        let hasGetTools = false;
        if (typeof ctx.getTools === 'function') {
          hasGetTools = true;
          try {
            const list = await ctx.getTools();
            if (Array.isArray(list)) rawTools = list;
            else if (list && typeof list[Symbol.iterator] === 'function') rawTools = Array.from(list);
          } catch {}
        }

        const targetTool = rawTools.find((t) => t?.name === toolName) || null;
        if (hasGetTools && !targetTool) {
          return {
            ok: false,
            error: 'tool_not_found',
            name: toolName,
            message: 'WebMCP tool "' + toolName + '" was not found',
            availableTools: rawTools.map((t) => t?.name).filter(Boolean),
          };
        }

        try {
          if (targetTool && typeof targetTool.execute === 'function') {
            const result = await targetTool.execute(toolArgs);
            return {
              ok: true,
              name: toolName,
              source: targetTool?.source ?? targetTool?.window ?? null,
              via: 'tool.execute',
              result: result === undefined ? null : result,
            };
          }
          if (typeof ctx.callTool === 'function') {
            const result = await ctx.callTool(toolName, toolArgs);
            return {
              ok: true,
              name: toolName,
              source: targetTool?.source ?? targetTool?.window ?? null,
              via: 'modelContext.callTool',
              result: result === undefined ? null : result,
            };
          }
          return {
            ok: false,
            error: 'tool_not_found',
            name: toolName,
            message: 'WebMCP tool "' + toolName + '" has no execute() handler and modelContext.callTool() is unavailable',
          };
        } catch (err) {
          return {
            ok: false,
            error: 'tool_execution_failed',
            name: toolName,
            message: err?.message || String(err),
          };
        }
      })()`,
    }, args.tabId),
    { capability: 'dom' },
  );

  return commandValue(reply) || {
    ok: false,
    error: 'webmcp_unavailable',
    name,
    message: 'WebMCP evaluation returned no value',
  };
}
