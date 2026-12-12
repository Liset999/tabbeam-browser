# qy-ai/gpt-6.3-astra 实跑痛点 + 冷审高危发现交接报告（Tabbeam v1.4.6）

- 实跑模型：`qy-ai/gpt-6.3-astra`（`http://127.0.0.1:3425/v1`）
- 实跑产物：[challenge-ai-tabbeam-63astra-v1.4.6.json](file:///Users/a1/orca/workspaces/tabbeam-browser/kokanee/docs/assets/challenge-ai-tabbeam-63astra-v1.4.6.json)
- 完整冷审原文：[review-63astra.md](file:///Users/a1/orca/workspaces/tabbeam-browser/kokanee/docs/assets/review-63astra.md)

## 一、v1.4.6 全 17 关实跑总览与痛点

- **总成绩**：**17/17 全通**，总轮数 `99` 轮，总 Tokens **`195,030`**（较 DeepSeek v1.4.6 的 `348,830` 降低 44.1%），总耗时 `1,122,958 ms`，**泄漏 Tab = `0`**（`leaked_before_sweep: 0`, `remaining_after_sweep: 0`）。
- **逐关数据与实操痛点**：
  1. **L2_controlled_input（真实报错重试）**：`fill_form` 在 `[2] #ctrl-priority`（`<select>`）报错 `Fill target not found`——当模型在 `fill_form` 里对 `<select>` 传 `type: true` 时走 `pagePrepareTypeFocus`，而该函数未兼容 `<select>`（与冷审 Part 2 #1 完全吻合）；最终模型改用单步 `fill` 绕过通过（10 轮 / `20,537` tok）。
  2. **L4_async_lazy（多轮滚动瓶颈）**：`14` 轮 / `37,146` tok / `155.1 s`，占总 Token 近 19%，模型需反复小步 `scroll` + `read_page`/`wait` 确认 `#lazy-item-42` 加载。
  3. **L10_combobox_drag（多轮微调）**：`10` 轮 / `17,649` tok，联想输入与滑块拖拽需多次观察确认百分比。
  4. **L8c_contenteditable / L11_download_flow**：分别耗时 `7` 轮（`11,930` tok）与 `6` 轮（`9,242` tok），其中 `L11` 点击导出后需额外等待与读取下载文本。
  5. **其余关卡表现极佳**：`L6` 仅 `2` 轮 `2,362` tok、`L8b` `2` 轮 `2,177` tok、`L7` `6` 轮 `8,221` tok、`L9` `3` 轮 `3,402` tok、`L12` `5` 轮 `7,282` tok、`L13` `7` 轮 `14,998` tok。

## 二、冷审高危发现清单（供 GPT Worker 修复 v1.4.7）

### A. Extension 竞态、死锁与 Debugger 安全（`extension/background.js`）
1. **[Critical] `withTabQueue` 超时破坏串行保证**：超时仅 reject 外层 Promise，原任务仍在后台继续执行；后续命令立即进入同一 `tabId` 造成并发 DOM/CDP 竞态。
2. **[Critical] `withTimeout` 不取消底层 Chrome API**：`executeScript` / `cdpSend` 超时后仍在后台跑完并产生副作用。
3. **[High] 并发 `ensureDebugger` 未去重 + `detachDebugger` 先清状态后 detach**：同一 `tabId` 并发 attach 会抛错或互相 `detach`；`attachedDebuggers.delete(tabId)` 在 `chrome.debugger.detach` 完成前执行，导致并发 attach 竞态；`tabs.onRemoved` 未尝试清理残留状态外的额外边界。
4. **[High] `withOptionalDialogHandler` 异常/结束后 handler 持久化风险**：确认所有路径（尤其出错或超时后）严格清理 `armedDialogHandlers` 并 `detachDebugger`。
5. **[Medium] `pagePrepareTypeFocus` 对 `<select>` 崩溃 / `pageFillFormLocal` 对不支持元素调 setter**：与本次 L2 实跑报错直接对应；同时 `pageScrollToTarget` 缺少 `stale ref`（`!el.isConnected`）校验。
6. **[Medium] AI Cursor 动画与清理边界**：
   - 1.8s 淡出动画 `fade.onfinish = removeSelf` 与后续新 render 竞态（需保存 `entry.fadeAnim` 并在新 render 时 `.cancel()`，且 `onfinish` 校验 `entry.fadeAnim === fade`）；
   - 高亮框/波纹元素若 `animate()` 被 cancel 需在 `oncancel` + 保底 `setTimeout` 中 `.remove()`；
   - 调色板哈希 `(hash >>> 0) % palette.length` 避免 `Math.abs(-2147483648)` 负数索引。

### B. Daemon / CLI / MCP Schema（`daemon/server.mjs`, `daemon/mcp.mjs`, `bin/cli.mjs`）
1. **[High] `POST /reload` 与 `--watch-ext` 竞态与连接归属**：并发 `/reload` 或 `--watch-ext` 可能互相 resolve，且应验证重连的扩展连接确属新周期（而非旧 socket 残留）。
2. **[Medium] `--watch-ext` 未递归监听子目录**：只监听顶层 `extension/`，若未来有子目录改动会漏触发。
3. **[Medium] `TABBEAM_MCP_TOOLSET=slim` 仅过滤工具列表、未拦截直调**：`CallToolRequest` 未校验工具是否在允许集；`send_keys` schema 应约束 `keys` 或 `text` 至少其一；CLI `reload` 打印后应确保 stdout flush 再退出。
