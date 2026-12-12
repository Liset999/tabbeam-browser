# qy-ai/gpt-6.3-astra Cold Code Review (v1.4.6)

## 1. Daemon, CLI & MCP
## Findings

### 1. `TABBEAM_MCP_TOOLSET=slim` is only an advertisement filter, not an access filter
**Context:** `daemon/mcp.mjs`
```js
const ACTIVE_TOOLS = TOOLSET === 'slim'
  ? TOOLS.filter((t) => SLIM_TOOL_NAMES.has(t.name))
  : TOOLS;
const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
```
and later request dispatch resolves tools through `TOOL_BY_NAME`, not `ACTIVE_TOOLS`.

**Failure mode:** In slim mode, `tools/list` omits tools such as `evaluate`, `screenshot`, or `cdp` if they are not in `SLIM_TOOL_NAMES`, but an MCP client can still invoke them directly by name. This makes the advertised tool contract false and defeats the purpose of the toolset restriction.

**Minimal fix:**
```js
const TOOL_BY_NAME = new Map(ACTIVE_TOOLS.map((t) => [t.name, t]));
```
Then return the normal “unknown tool” error for names excluded from the active toolset.

---

### 2. `/reload` can report success for an unrelated WebSocket connection
**Context:** `daemon/server.mjs`, `reloadExtension()`
```js
const listener = (wsNew, meta) => {
  if (wsNew !== prevWs) {
    helloListeners.delete(listener);
    resolveHello({ ok: true, meta });
  }
};
```

**Failure mode:** The listener treats any subsequent extension hello as proof that the reload succeeded. A second extension instance, duplicate connection, reconnect caused by an unrelated disconnect, or a stale connection racing with the reload can satisfy this condition. `/reload` then returns `200` even though the requested extension instance did not reload.

This is particularly likely because the WebSocket hello handler globally updates `activeExtensionWs`; there is no reload generation, connection identity, or reload acknowledgement correlated with this request.

**Minimal fix:** Correlate the reload with an explicit generation/connection transition:

- Record the old connection identity and a reload nonce.
- Have the extension include the nonce in its post-reload hello/ack, or
- At minimum require the old socket to close before accepting the new hello and reject unrelated connections.

Also serialize reloads so two simultaneous reloads cannot consume each other’s reconnect events.

---

### 3. Concurrent `/reload` requests and `--watch-ext` events race and cross-resolve
**Context:** `daemon/server.mjs`, `reloadExtension()` and the watcher
```js
server?.reloadExtension(8000).then(...)
```
There is no in-flight reload guard.

**Failure mode:** Multiple file events on Windows commonly arrive as separate `rename`/`change` notifications. A second event can start another reload while the first is still waiting. Both calls register listeners in `helloListeners`; the first new WebSocket satisfies both listeners, so both requests report success. The extension may then be reloaded multiple times, or later reconnects may be incorrectly attributed to earlier requests.

**Minimal fix:** Add a single-flight guard:
```js
let reloadInFlight = null;

function reloadExtension(timeoutMs = 10000) {
  if (reloadInFlight) return reloadInFlight;
  reloadInFlight = doReloadExtension(timeoutMs)
    .finally(() => { reloadInFlight = null; });
  return reloadInFlight;
}
```
The watcher should also coalesce events while a reload is in progress.

---

### 4. The extension watcher misses edits in nested directories
**Context:** `daemon/server.mjs`, `--watch-ext`
```js
extWatcher = fs.watch(extDir, ...)
```

**Failure mode:** `fs.watch()` here observes only the extension directory itself. Edits to common nested paths such as `extension/src/...`, `extension/assets/...`, or nested generated files do not trigger reloads on Linux, and recursive watching is not portable/reliable on Windows. The documented “auto-reload on extension edits” therefore silently fails for most source trees.

**Minimal fix:** Watch the actual build/output directory that contains the loaded extension files, or use a portable recursive watcher with explicit cleanup and debounce. Do not rely on `{ recursive: true }` across platforms; Node support differs by OS.

---

### 5. Pairing metadata is silently not written for a newly configured data directory
**Context:** `pairingTargets()` and `loadPairingTokens()`
```js
const stablePairingFile = path.join(resolveDataDir(env), 'extension', 'pairing.local.json');
...
if (fs.existsSync(path.dirname(targetFile))) {
  fs.writeFileSync(targetFile, ...)
}
```

**Failure mode:** `loadPairingTokens()` creates only the data directory:
```js
fs.mkdirSync(path.dirname(primaryFile), { recursive: true, mode: 0o700 });
```
It does not create `${dataDir}/extension`. For a fresh `TABBEAM_BROWSER_DATA_DIR`, the stable pairing target’s parent does not exist, so the file is skipped without error. A daemon started directly with a custom data directory can therefore generate a token but fail to publish the pairing configuration needed by the extension.

The CLI path may happen to create the directory through `syncStableExtension()`, but the daemon itself does not guarantee it.

**Minimal fix:** Create the target parent before writing:
```js
fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });
fs.writeFileSync(targetFile, ...);
```
If the “must already exist” behavior is intentional for the repository-local target, apply it only to that target, not the configured stable target.

---

### 6. MCP dialog schemas do not describe the values their descriptions claim to accept
**Context:** `daemon/mcp.mjs`, `click`, `mouse_click`, `send_keys`, and `evaluate`
```js
dialog: { description: '"accept", "dismiss", or { action, promptText }' },
```

**Failure mode:** These are unconstrained schemas. They accept any JSON value and provide MCP clients no machine-readable distinction between a string and an object. Models/tool validators can emit arrays, arbitrary objects, or inconsistent field names, while the implementation presumably expects either a string or a structured dialog action.

This is a tool schema contract bug, not merely documentation.

**Minimal fix:** Define the union explicitly and use one naming convention:
```js
dialog: {
  oneOf: [
    { type: 'string', enum: ['accept', 'dismiss'] },
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['accept', 'dismiss'] },
        promptText: { type: 'string' }
      },
      required: ['action'],
      additionalProperties: false
    }
  ]
}
```
Alternatively remove the object form and keep `dialog` plus `prompt_text` as separate, typed fields.

---

### 7. `send_keys` now permits an empty, unusable invocation
**Context:** `daemon/mcp.mjs`, `send_keys`
```js
properties: {
  keys: { type: 'string' },
  text: { type: 'string' },
  ...
},
// no required fields
```

**Failure mode:** The schema allows `{}`. The tool description says it sends keys or text, but neither is required. Depending on the daemon implementation, this becomes a no-op, an undefined-value error, or an accidental default action. It also makes model-generated invalid calls pass MCP validation.

**Minimal fix:** Require at least one of `keys` or `text`:
```js
anyOf: [
  { required: ['keys'] },
  { required: ['text'] }
]
```
and reject both if the implementation does not support sending both in one call.

---

### 8. CLI `reload` forcibly exits immediately after printing, risking truncated output
**Context:** `bin/cli.mjs`, `reload`
```js
console.log(text);
process.exit(resp.ok ? 0 : 1);
```

**Failure mode:** `process.exit()` terminates synchronously and can discard buffered stdout/stderr, especially when output is piped or under Windows process/shell wrappers. The command can return the correct status while emitting incomplete or no response text.

**Minimal fix:**
```js
process.exitCode = resp.ok ? 0 : 1;
```
Let the event loop drain naturally. Do the same in the catch path.

---

### 9. `POST /reload` continues work after the HTTP client disconnects
**Context:** `daemon/server.mjs`
```js
const result = await reloadExtension(10000);
return sendJson(res, result.status, result.body);
```

**Failure mode:** If the CLI timeout, caller cancellation, or client disconnects while reload is waiting, the server still holds the reload listener and continues dispatching/reloading for up to the full timeout. Repeated abandoned requests can produce unnecessary reloads and listener activity. There is no request-abort propagation.

**Minimal fix:** Track `req`/`res` closure and cancel the operation or at least remove the request’s listener immediately:
```js
let aborted = false;
req.on('aborted', () => { aborted = true; });
res.on('close', () => { aborted = true; });
```
Pass an `AbortSignal` into `reloadExtension()` and clean up its listener/timer in the abort path.

## 2. Extension (Part 1)
## Findings

### 1. **Critical — queue timeout breaks serialization and allows concurrent tab mutations**

**Context:** `withTabQueue(tabId, operation, queueTimeoutMs = 30000)`

```js
const current = queueTimeoutMs > 0
  ? Promise.race([
      waitPrevious.then(() => 'ready'),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(...), queueTimeoutMs);
      }),
    ]).then(() => operation())
  : waitPrevious.then(() => operation());
```

When the wait times out, `current` rejects, but `waitPrevious` and the underlying operation are still running. The next caller observes the rejected `current`:

```js
const waitPrevious = previous.catch(() => {});
```

and starts immediately. The timed-out operation can therefore run concurrently with the next operation on the same tab.

**Failure mode:** A navigation/fill/click that exceeds 30 seconds continues executing while a subsequent action starts. This defeats the tab queue and can corrupt page state or produce nondeterministic results.

**Minimal fix:** Never make the queue entry reject merely because the caller stopped waiting. Keep the queue chain alive independently of the waiter:

```js
function withTabQueue(tabId, operation, queueTimeoutMs = 30000) {
  if (!Number.isInteger(tabId)) return operation();

  const previous = tabQueues.get(tabId) || Promise.resolve();
  const run = previous.catch(() => {}).then(operation);

  tabQueues.set(tabId, run);
  run.finally(() => {
    if (tabQueues.get(tabId) === run) tabQueues.delete(tabId);
  }).catch(() => {});

  return queueTimeoutMs > 0
    ? withTimeout(run, queueTimeoutMs, `Tab ${tabId} queue busy timeout`)
    : run;
}
```

The timeout should affect the caller, not the queue’s serialization state.

---

### 2. **Critical — `withTimeout` does not cancel Chrome operations**

**Context:** `withTimeout(promise, ms, message)`

```js
const timer = setTimeout(() => reject(...), ms);
Promise.resolve(promise).then(...);
```

This only rejects the wrapper. The underlying `chrome.debugger.attach`, `sendCommand`, `scripting.executeScript`, or `detach` continues running.

**Concrete failures:**

- `ensureDebugger()` can time out, return an error, and then the original attach can complete later.
- `runInPage()` can time out while the injected function still executes and mutates the DOM.
- `runInFrames()` may retry after the first execution is still active, causing duplicate side effects.
- `detachDebugger()` can time out while the actual detach remains pending.

**Minimal fix:** Use operation-specific cancellation where available, or explicitly model timed-out operations as still in flight. Do not retry or release queue serialization until the underlying operation settles. For debugger attach, maintain an in-flight promise:

```js
const debuggerAttaches = new Map();

async function ensureDebugger(tabId, timeoutMs = 10000) {
  if (attachedDebuggers.has(tabId)) return;

  let pending = debuggerAttaches.get(tabId);
  if (!pending) {
    pending = Promise.resolve(chrome.debugger.attach({ tabId }, '1.3'))
      .then(() => attachedDebuggers.add(tabId))
      .finally(() => debuggerAttaches.delete(tabId));
    debuggerAttaches.set(tabId, pending);
  }

  await withTimeout(pending, timeoutMs, `Debugger attach timed out on tab ${tabId}`);
}
```

Do not retry `executeScript` after a timeout unless the first execution is known to have been cancelled.

---

### 3. **High — concurrent debugger attaches are not deduplicated**

**Context:** `ensureDebugger(tabId, timeoutMs = 10000)`

```js
if (attachedDebuggers.has(tabId)) return;
await withTimeout(chrome.debugger.attach({ tabId }, '1.3'), timeoutMs, ...);
attachedDebuggers.add(tabId);
```

Two callers can both observe the set as empty and issue `chrome.debugger.attach()` concurrently. Chrome generally rejects the second attach as already attached.

This is especially likely because queue bypass actions and direct debugger paths now coexist, and because the set is only updated after the attach resolves.

**Minimal fix:** Deduplicate with a per-tab in-flight attach promise, as shown above. Also clear it on success, failure, and detach.

---

### 4. **High — debugger state is cleared before detach has completed**

**Context:** `detachDebugger(tabId)`

```js
attachedDebuggers.delete(tabId);
try {
  await withTimeout(chrome.debugger.detach({ tabId }), 3000, ...);
} catch {}
```

The set says “detached” before Chrome has actually detached. A concurrent `ensureDebugger()` can start a new attach while the old detach is still pending. Because `withTimeout` also leaves the underlying detach running, this race persists after the function returns.

**Failure mode:** intermittent “Already attached”, “Not attached”, or debugger command failures during close/session teardown.

**Minimal fix:** Serialize attach/detach per tab. Keep a per-tab debugger lifecycle promise, or at minimum remove the set entry only after the detach settles and prevent attach while detach is pending.

---

### 5. **High — `onRemoved` drops debugger bookkeeping without attempting detach**

**Context:** `clearTabRuntimeState(tabId)`

```js
attachedDebuggers.delete(tabId);
```

and:

```js
chrome.tabs.onRemoved.addListener(async (tabId) => {
  ...
  clearTabRuntimeState(tabId);
});
```

This path never calls `chrome.debugger.detach()`. Tab removal usually causes Chrome to detach automatically, but relying on that leaves a gap for teardown races and makes the local state inconsistent if the tab removal event arrives before debugger cleanup completes.

**Minimal fix:** Make tab removal invoke best-effort detach before deleting state:

```js
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await detachDebugger(tabId);
  clearTabRuntimeState(tabId);
  ...
});
```

`detachDebugger` must tolerate the tab already being gone and still clear all state in `finally`.

---

### 6. **High — dialog handlers persist after the command and auto-handle future dialogs**

**Context:** `armedDialogHandlers` and `chrome.debugger.onEvent`

```js
const armedDialogHandlers = new Map(); // tabId -> { accept, promptText, handled: [] }
```

```js
if (method === 'Page.javascriptDialogOpening') {
  const handler = armedDialogHandlers.get(tabId);
  if (handler) {
    ...
    handler.handled.push(...);
    chrome.debugger.sendCommand(...).catch(() => {});
  }
  return;
}
```

The event handler does not remove or disarm the handler after handling a dialog. Unless every caller explicitly performs cleanup—and handles all failure paths—the handler remains armed and silently accepts/dismisses later dialogs created by unrelated page activity.

**Failure mode:** a future login/payment/confirmation dialog is automatically accepted or dismissed using stale command parameters. `handled` also grows without bound while the handler remains armed.

**Minimal fix:** Define the lifecycle explicitly. For one-shot handling, remove the map entry before issuing the command:

```js
const handler = armedDialogHandlers.get(tabId);
if (handler) {
  armedDialogHandlers.delete(tabId);
  ...
}
```

If persistent handling is intended, cap `handled` and require an explicit expiry/timeout.

---

### 7. **Medium — dialog handling has an uncapped, unbounded command path**

**Context:** `onEvent` dialog branch

```js
chrome.debugger.sendCommand(
  { tabId },
  'Page.handleJavaScriptDialog',
  dialogParams,
).catch(() => {});
```

This command has no timeout and is deliberately detached from the lifecycle. If it hangs or the debugger detaches, the page can remain blocked on the modal dialog indefinitely, while the handler remains armed.

**Minimal fix:** Wrap it in a bounded operation and disarm on failure:

```js
try {
  await withTimeout(
    chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', dialogParams),
    3000,
    'Dialog handling timed out',
  );
} catch {
  armedDialogHandlers.delete(tabId);
}
```

The event listener itself need not await it, but the launched task must have a bounded lifetime and cleanup.

---

### 8. **Medium — storage initialization races with `onChanged`**

**Context:** top-level AI settings initialization

```js
chrome.storage?.local?.get?.(['aiCursorEnabled', 'aiCursorSoundEnabled'])
  .then?.((res) => {
    aiCursorEnabled = res?.aiCursorEnabled !== false;
    aiCursorSoundEnabled = Boolean(res?.aiCursorSoundEnabled);
  });
```

The `get()` is asynchronous. If storage changes after the read begins but before it resolves:

1. `onChanged` applies the new value.
2. The stale `get()` result resolves afterward.
3. The old value overwrites the new in-memory state.

**Failure mode:** AI cursor or sound behavior intermittently reverts after a user changes the setting.

**Minimal fix:** Register the change listener before starting the initial read, and/or apply the initial result only if no newer change has been observed. A simple version uses a generation counter:

```js
let storageGeneration = 0;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  storageGeneration++;
  ...
});

const generation = storageGeneration;
chrome.storage.local.get([...]).then((res) => {
  if (generation !== storageGeneration) return;
  ...
});
```

---

### 9. **Medium — download cache can exceed its stated bound indefinitely**

**Context:** `recentDownloads` and `chrome.downloads.onChanged`

The size limit is enforced only in `trackDownloadItem()`:

```js
if (recentDownloads.size > 50) {
  const oldest = recentDownloads.keys().next().value;
  recentDownloads.delete(oldest);
}
```

But `onChanged` inserts entries directly:

```js
const prev = recentDownloads.get(delta.id) || { id: delta.id, createdAtMs: Date.now() };
...
recentDownloads.set(delta.id, next);
```

A service worker may observe `onChanged` without having observed the corresponding `onCreated`. Each unknown download ID is then inserted without pruning.

**Failure mode:** long-running extension sessions can accumulate unbounded download metadata.

**Minimal fix:** centralize insertion/pruning and call it from both listeners. Also consider pruning completed entries by age, not only count.

---

### 10. **Medium — `runInFrames` can repeat side-effecting scripts after transient failures**

**Context:** `runInFrames(...)`

```js
if (attempt < maxAttempts && TRANSIENT_EXEC_ERR_RE.test(msg)) {
  await ensureTabExists(tabId);
  await new Promise((r) => setTimeout(r, 120));
  continue;
}
```

`executeScript` can have already run the supplied function and then report a transient context error while collecting results. Retrying an arbitrary function in every frame is not safe.

**Failure mode:** a click, form submission, event dispatch, or page mutation executes twice or three times after a navigation/frame replacement race.

**Minimal fix:** Only retry known read-only operations, or pass an explicit `retryable` flag and disable retries for mutating functions. Do not infer safety from the execution error string.

---

### 11. **Medium — page-side reference maps can retain detached DOM nodes for the lifetime of an SPA document**

**Context:** `pageSnapshot(...)`

```js
if (!window.__tabbeamRefs) window.__tabbeamRefs = new Map();
for (const [id, el] of window.__tabbeamRefs) {
  if (!el?.isConnected) window.__tabbeamRefs.delete(id);
}
```

Cleanup occurs only when another snapshot runs. Every snapshot assigns references to elements, and a single-page app can remove many elements without triggering another snapshot. The map therefore retains detached nodes and their associated subtrees until the next snapshot or document destruction.

**Failure mode:** repeated snapshots and DOM churn retain detached controls, especially on large applications.

**Minimal fix:** Use weak references if available, or bound the reference map by count/age and delete stale entries on every operation that resolves refs. At minimum, cap the map and evict oldest entries.

---

### 12. **Medium — `snapshotBaselines` cleanup depends on a property not guaranteed by its declared value shape**

**Context:** declaration and cleanup

```js
const snapshotBaselines = new Map(); // `${sessionName}:${tabId}:${key}` -> { url, lines, tree }
```

```js
for (const [k, v] of snapshotBaselines) {
  if (v.tabId === tabId) snapshotBaselines.delete(k);
}
```

The declared value shape does not contain `tabId`; cleanup relies on an undocumented extra property. If baseline creation follows the documented shape, tab removal leaves all baselines for that tab resident indefinitely.

**Minimal fix:** Store `tabId` explicitly in every baseline, or parse the key consistently:

```js
const key = `${sessionName}:${tabId}:${keyPart}`;
snapshotBaselines.set(key, { tabId, url, lines, tree });
```

Also add a bounded lifetime for baselines.

---

No concrete `POST /reload` implementation or MCP tool schema is present in the supplied excerpt, so there is no defensible finding for those areas from this diff alone.

## 3. Extension (Part 2)
## Findings

### 1. `pagePrepareTypeFocus()` crashes when focusing a `<select>`

**Context:**
```js
} else if ('value' in el) {
  const proto = el.tagName === 'TEXTAREA'
    ? win.HTMLTextAreaElement.prototype
    : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, '');
```

For a `SELECT`, `'value' in el` is true, but the selected prototype is `HTMLInputElement.prototype`. Calling the input value setter with a `HTMLSelectElement` receiver throws an illegal invocation / incompatible receiver error.

This is especially likely because the diff explicitly adds select support elsewhere, implying selects are valid form targets.

**Minimal fix:** handle `SELECT` before the generic value branch, or only use the generic setter for `INPUT`/`TEXTAREA`:

```js
} else if (el.tagName === 'SELECT') {
  el.selectedIndex = -1;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
} else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
  ...
}
```

Do not silently clear a select unless that is explicitly the intended semantics.

---

### 2. `pageFillFormLocal()` invokes the input setter on unsupported elements

**Context:**
```js
const proto = el.tagName === 'TEXTAREA'
  ? win.HTMLTextAreaElement.prototype
  : win.HTMLInputElement.prototype;
const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
if (setter) setter.call(el, val);
```

Any element other than `TEXTAREA`, including `DIV`, `BUTTON`, `OUTPUT`, custom elements, and potentially `OPTION`, is treated as an input. The native setter rejects the receiver and throws.

This converts a bad field descriptor into an uncaught page-side exception rather than the documented per-field result format. It also breaks `stopOnError: false`, because the loop never reaches the error result.

**Minimal fix:** validate supported tags before selecting the setter and return a structured failure:

```js
const tag = el.tagName;
if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
  const err = {
    index: i,
    selector: sel,
    ok: false,
    error: `Unsupported form element: ${tag}`,
  };
  results.push(err);
  if (stopOnError) return { ok: false, results, failed: err };
  continue;
}
```

Also explicitly reject `INPUT[type=file]`; programmatic assignment is forbidden and will throw.

---

### 3. Checkbox matching can interpret arbitrary `value` attributes as “checked”

**Context:**
```js
const wantChecked =
  val === 'true' ||
  val === '1' ||
  val === 'on' ||
  val === el.value;
```

A checkbox with `value="false"` is considered checked when the requested value is `"false"`. The same happens for any arbitrary value such as `"no"`, `"disabled"`, or `"off"`.

That is an input contract bug: the field’s submission value is being conflated with a boolean control state.

**Minimal fix:** use an explicit boolean parser and only support the element value as a separate documented token:

```js
const normalized = val.trim().toLowerCase();
const wantChecked =
  normalized === 'true' ||
  normalized === '1' ||
  normalized === 'on' ||
  normalized === 'yes';
```

If matching by checkbox value is required, expose a distinct operation/schema field rather than overloading the boolean value.

---

### 4. `pageWaitCondition()` can impose severe main-thread load on large pages

**Context:**
```js
const poll = setInterval(inspect, 60);
...
await new Promise((r) => setTimeout(r, 75));
```

The selector path performs a full deep scan, including:

```js
const all = rootNode.querySelectorAll('*');
```

The text path performs full document text collection plus shadow-root traversal every 75 ms. The observer also registers against every currently discovered shadow root.

On a large DOM, a 60–75 ms polling interval causes sustained main-thread work and can itself delay the DOM mutation or rendering the wait is intended to observe. This is particularly bad for `text`/`text_gone`, where the full body and all shadow trees are repeatedly traversed.

**Minimal fix:**

- Use a slower bounded poll interval, e.g. 150–250 ms.
- Cache discovered shadow roots and update the cache only when hosts are added.
- Avoid `querySelectorAll('*')` on every check.
- For text waits, use mutation-driven checks and only poll for CSS state (`:focus`, visibility, etc.).

At minimum, do not run both a full poll loop and a separate 60 ms observer inspection loop for the same condition.

---

### 5. Shadow-root observation does not cover shadow roots attached after wait start

**Context:**
```js
const all = document.querySelectorAll('*');
for (let i = 0; i < all.length; i++) {
  const sr = getShadowRoot(all[i]);
  if (sr) {
    observer.observe(sr, { subtree: true, childList: true, attributes: true });
  }
}
```

Only shadow roots present when `pageWaitCondition()` starts are observed. A later custom-element upgrade or dynamically inserted host can attach a shadow root after this scan. Mutations inside that new root do not reach the document observer.

The 75 ms polling eventually detects it, but the observer comment claims shadow-root mutation support and the result latency becomes dependent on the polling path.

**Minimal fix:** observe document additions and, in the mutation callback, discover and register newly added shadow roots. Keep polling only as a fallback for non-mutating state such as visibility/focus.

---

### 6. Cursor fade animation races with subsequent cursor renders

**Context:**
```js
const fade = entry.root.animate(
  [{ opacity: 1 }, { opacity: 0 }],
  { duration: 220, fill: 'forwards' },
);
fade.onfinish = removeSelf;
```

The returned animation is not stored or canceled. A new `pageRenderAiCursor()` call clears `entry.timer`, sets:

```js
entry.root.style.opacity = '1';
```

but does not cancel an already-running fade animation. The old animation can subsequently finish and remove the cursor or leave its animated opacity at zero after the new render.

This is a real race during frequent cursor updates near the 1.8-second timeout.

**Minimal fix:** store the animation on the entry and cancel it before reusing the cursor:

```js
if (entry.fade) {
  entry.fade.cancel();
  entry.fade = null;
}
...
entry.fade = entry.root.animate(...);
entry.fade.onfinish = () => {
  if (entry.fade === fade) removeSelf();
};
```

Also clear `entry.fade` during removal.

---

### 7. Cursor highlight/ripple elements can remain in the DOM if animations are canceled

**Context:**
```js
bAnim.onfinish = () => box.remove();
...
anim.onfinish = () => ripple.remove();
```

Removal is tied only to `Animation.onfinish`. If the animation is canceled by document lifecycle changes, page freezing, animation replacement, or browser teardown behavior, `onfinish` is not guaranteed to run. The element then remains in the document indefinitely. Repeated cursor calls can accumulate these orphaned boxes/ripples.

**Minimal fix:** use an independent removal timeout as a safety net, and clear it if the animation finishes:

```js
const cleanupTimer = setTimeout(() => box.remove(), 500);
bAnim.onfinish = () => {
  clearTimeout(cleanupTimer);
  box.remove();
};
```

The same applies to ripples.

---

### 8. `AudioContext` is never closed

**Context:**
```js
if (!window.__tabbeamAudioCtx) window.__tabbeamAudioCtx = new AC();
```

The context is retained for the lifetime of the page and is never suspended or closed. On long-lived SPA tabs this keeps an audio subsystem alive even after cursor sound is disabled or the cursor feature is no longer used.

This is a resource leak rather than a per-click leak, but it is avoidable.

**Minimal fix:** add an explicit page cleanup/disable path:

```js
window.__tabbeamAudioCtx?.close().catch(() => {});
window.__tabbeamAudioCtx = null;
```

At minimum, suspend it when sound is disabled and close it on cursor teardown if no other audio use exists.

---

### 9. Cursor palette indexing fails for one valid signed hash value

**Context:**
```js
const color = opts?.color || palette[Math.abs(hash) % palette.length];
```

`hash` is a signed 32-bit integer. For `-2147483648`, `Math.abs(hash)` is still `-2147483648` in JavaScript, producing a negative array index and therefore `undefined` color.

A crafted cursor ID can reach this case. The result is invalid `fill`, `background`, and `border` CSS.

**Minimal fix:**
```js
const color = opts?.color || palette[(hash >>> 0) % palette.length];
```

---

### 10. Scroll delta parameters are not validated

**Context:**
```js
function pageScrollByDelta(deltaY, steps = 1, intervalMs = 35) {
...
for (let i = 0; i < steps; i += 1) {
  const stepDelta = i === steps - 1
    ? deltaY - dispatched
    : deltaY / steps;
```

Problems:

- `steps = 0` performs no scroll but returns success.
- Negative `steps` performs no scroll.
- Fractional `steps` causes an extra iteration and incorrect total displacement.
- Non-finite `deltaY` or `steps` can produce `NaN`, resulting in invalid scroll calls and invalid output metrics.

**Minimal fix:** normalize at entry:

```js
const delta = Number(deltaY);
const count = Math.max(1, Math.floor(Number(steps) || 1));
const interval = Math.max(0, Number(intervalMs) || 0);

if (!Number.isFinite(delta)) {
  throw new Error('deltaY must be finite');
}
```

Use `count` consistently for the loop and division.

---

### 11. `pageScrollToTarget()` does not reject stale element references

**Context:**
```js
targetEl = to.startsWith('@e')
  ? window.__tabbeamRefs?.get(to)
  : findDeep(document, to);
if (!targetEl) return { found: false };
...
const r = targetEl.getBoundingClientRect();
```

Unlike the fill/focus functions, this does not check `targetEl.isConnected`. A stale `@e` reference can produce a zero/invalid rectangle and cause an unrelated scroll operation, rather than returning the documented stale-reference error.

**Minimal fix:**
```js
if (!targetEl) return { found: false };
if (!targetEl.isConnected) {
  return {
    found: false,
    stale: true,
    error: `Stale ref: ${to}; re-run snapshot`,
  };
}
```

---

### 12. Selector and scroll arguments can crash when MCP validation is bypassed

**Contexts:**
```js
args.selector.startsWith('@e')
```

and:

```js
to.startsWith('@e')
```

The code assumes `selector` and `to` are strings. If the MCP/AI tool schema allows missing, null, numeric, or object values—or if a caller bypasses schema validation—these calls throw before returning a structured tool error.

The diff does not include the corresponding tool schemas, so schema compatibility cannot be verified. The page functions nevertheless need defensive normalization because they are runtime boundaries.

**Minimal fix:**

```js
const selector = typeof args?.selector === 'string'
  ? args.selector
  : null;
```

and reject invalid types with a structured error. Do not rely solely on the AI schema to protect page-context functions.

---

## Not reviewable from the supplied diff

- No `chrome.debugger.attach`, `chrome.debugger.detach`, tab lifecycle, or command serialization code is present, so detach gaps and debugger races cannot be verified.
- No `POST /reload` handler or request lifecycle code is present, so reload idempotency, concurrent reloads, and Windows path/process behavior cannot be reviewed.
- No MCP tool declarations/schema definitions are present; only the page-side argument assumptions can be flagged.

## 4. AI Runner & Schemas
The diff is truncated at `catch (err) {`, so I cannot assess the execution loop, tool-result handling, `/reload`, or cleanup paths that are not included. Findings below are limited to the visible code.

### 1. `chromeVersion()` is effectively macOS-only

**Context**
```js
function chromeVersion() {
  try {
    return execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--version'], {
```

**Failure mode**

On Windows and Linux this path does not exist, so the function always returns `'unknown'`. If the result is included in challenge metadata or used for capability reporting, all non-macOS runs silently lose the actual Chrome version. On Windows, Chrome is commonly installed under either:

- `%ProgramFiles%\Google\Chrome\Application\chrome.exe`
- `%LocalAppData%\Google\Chrome\Application\chrome.exe`

The function also does not account for Chromium or `CHROME_PATH`.

**Minimal fix**

Resolve the executable per platform and allow an override:

```js
function chromeVersion() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : process.platform === 'win32'
        ? [
            path.join(process.env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
            path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  for (const exe of candidates) {
    try {
      return execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    } catch {}
  }
  return 'unknown';
}
```

### 2. Invalid LLM timeout values can abort every request immediately

**Context**
```js
const timeoutMs = Number(process.env.CHALLENGE_LLM_TIMEOUT_MS || 90000);
const timer = setTimeout(() => controller.abort(), timeoutMs);
```

**Failure mode**

`CHALLENGE_LLM_TIMEOUT_MS=abc` produces `NaN`; negative or zero values cause immediate or effectively immediate abortion. This is especially easy to trigger through inherited CI/environment configuration and results in every LLM turn failing with an abort error rather than a clear configuration error.

**Minimal fix**

Validate and clamp the value before constructing the timer:

```js
const configuredTimeout = Number(process.env.CHALLENGE_LLM_TIMEOUT_MS);
const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
  ? configuredTimeout
  : 90000;
```

### 3. `ROUNDS` accepts `NaN`, which can silently skip all rounds

**Context**
```js
const ROUNDS = Math.max(1, Number(opt('--rounds', 1)));
```

**Failure mode**

`--rounds nope` yields `NaN`; `Math.max(1, NaN)` remains `NaN`. Any later loop of the usual form:

```js
for (let round = 1; round <= ROUNDS; round++)
```

executes zero times, producing no challenge results and potentially an apparently successful empty output. This is a concrete command-line failure, not merely validation style.

**Minimal fix**

```js
const parsedRounds = Number(opt('--rounds', 1));
const ROUNDS = Number.isInteger(parsedRounds) && parsedRounds > 0 ? parsedRounds : 1;
```

Alternatively, reject invalid input with a fatal error.

### 4. Tool schemas do not forbid unknown properties, allowing malformed AI/MCP arguments through

**Context**

Every tool uses schemas such as:

```js
parameters: {
  type: 'object',
  properties: {
    tabId: { type: 'number' },
    interactive: { type: 'boolean' },
  },
},
```

but none declares:

```js
additionalProperties: false
```

**Failure mode**

The model can emit arguments from a different MCP/tool schema, for example:

```json
{"tab_id": 123, "selector": "#x"}
```

instead of `tabId`, or pass an unrelated `target`. Depending on the gateway’s validator, these arguments are either silently accepted and ignored or forwarded to Tabbeam, producing confusing “missing tab”/“missing selector” failures. This is particularly likely because the prompt mixes MCP-style tool language (“@e refs”, “Tabbeam tools”) with OpenAI function-call schemas.

**Minimal fix**

Add `additionalProperties: false` to every object schema, including nested objects:

```js
parameters: {
  type: 'object',
  additionalProperties: false,
  properties: { ... },
}
```

For `batch.steps.items`:

```js
{
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string' },
    args: { type: 'object', additionalProperties: true },
  },
  required: ['action'],
}
```

If the gateway does not support strict schemas, validate and reject arguments locally before calling Tabbeam.

### 5. Several schemas permit calls that are guaranteed to fail because required fields are omitted

**Contexts**
```js
snapshot.parameters.properties
```

```js
read_page.parameters.properties
```

```js
wait.parameters.properties
```

```js
scroll.parameters.properties
```

These tools have no `required` list, despite their descriptions requiring an actionable target or page context in common cases. More importantly, `click`, `fill`, `hover`, `drag`, and `wait` use `selector`/`source` fields, but the schema does not express mutually exclusive alternatives such as selector versus `@e` reference or target versus delta.

**Failure mode**

The model can emit `{}` or incomplete calls that pass the gateway schema and reach Tabbeam. The resulting errors consume an LLM turn and may exhaust `maxTurns`, particularly on `L8b_js_dialog`, where only 4.5 seconds are available per tool call. This is a schema/runner contract failure, not an AI quality issue.

**Minimal fix**

Make the minimum contract explicit. For example:

```js
wait: {
  type: 'object',
  additionalProperties: false,
  properties: {
    selector: { type: 'string' },
    text: { type: 'string' },
    timeout_ms: { type: 'number' },
    tabId: { type: 'number' },
  },
  anyOf: [
    { required: ['selector'] },
    { required: ['text'] },
  ],
}
```

Do the equivalent for `snapshot`, `read_page`, `scroll`, and `drag`, or have the runner reject invalid tool arguments without spending an LLM turn.

### 6. The L8b dialog timeout is incompatible with a separate model round trip

**Context**
```js
const toolTimeout = levelId === 'L8b_js_dialog' ? 4500 : 12000;
```

and:

```js
L8b_js_dialog: 'Click #trigger-confirm and accept the native window.confirm() dialog if possible.',
```

**Failure mode**

A native JavaScript dialog blocks normal page interaction and often blocks subsequent debugger commands until `Page.handleJavaScriptDialog` is issued. The model must:

1. call `click`,
2. receive a dialog-related result or timeout,
3. issue `handle_dialog`.

With a 4.5-second per-tool timeout, the initial click can time out while the dialog is open; the model then has to infer that state and issue a second call. If Tabbeam’s `click` waits for post-click completion, it may never return before the timeout, and the dialog remains open. The challenge then deadlocks until the tab/session is forcibly closed.

**Minimal fix**

Handle dialogs in the client/session event layer, not through a second AI turn. Register `Page.javascriptDialogOpening` for the target tab and immediately apply the requested action, or make `click({dialog: 'accept'})` atomic at the Tabbeam layer. At minimum, increase the dialog tool timeout and ensure timeout cleanup calls `Page.handleJavaScriptDialog` or closes the tab.

### 7. `dismissDialogTabId` is state without visible guaranteed cleanup

**Context**
```js
let dismissDialogTabId = null;
...
if (levelId === 'L8b_js_dialog') dismissDialogTabId = tabId;
```

**Failure mode**

The variable is set specifically to support dialog cleanup, but the visible code provides no listener, timeout handler, or `finally` cleanup using it. If the later truncated code does not reliably detach/close the tab on every error path, an open JavaScript dialog can leave the debugger session blocked and prevent server shutdown or subsequent challenge tabs from being controlled.

Because the supplied diff ends before the `catch`/`finally`, this path cannot be verified and should be treated as an unproven cleanup gap.

**Minimal fix**

In the outer `finally`, always attempt:

```js
if (dismissDialogTabId != null) {
  await tb.call('handle_dialog', {
    tabId: dismissDialogTabId,
    action: 'dismiss',
  }).catch(() => {});
}
```

Then close the tab and detach the debugger session, also under `catch`.

### 8. The visible code has no guaranteed debugger detach or tab cleanup

**Context**
```js
const tb = new TabbeamSession(sessionId, { defaultTimeoutMs: toolTimeout });
...
const nav = await tb.call('navigate', { url, newTab: true, background: true }, { record: false });
```

and:

```js
const attachedExtraTabs = new Set();
```

**Failure mode**

Every level creates a new background tab. L7 explicitly opens an additional tab. If the omitted cleanup path does not close all created tabs and detach every `chrome.debugger` target in a `finally`, failed LLM requests, aborted fetches, tool exceptions, and navigation failures leak tabs and debugger attachments across rounds. Eventually Chrome hits target/session limits or Tabbeam refuses attachment with “Another debugger is already attached.”

The unused `attachedExtraTabs` strongly suggests extra-tab cleanup is intended but not guaranteed in the visible portion.

**Minimal fix**

Track the primary tab and every attached extra tab immediately after creation, then in an unconditional `finally`:

1. dismiss any active dialog,
2. close all created tabs,
3. call the Tabbeam detach operation for every attached target,
4. tolerate already-closed/already-detached errors,
5. only then remove temporary files.

Use a bounded cleanup timeout so cleanup itself cannot deadlock.
