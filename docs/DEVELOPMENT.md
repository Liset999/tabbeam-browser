# Tabbeam Browser 开发文档

本文档记录项目的架构、真实使用场景、开发入口和复线验收方法。代码行为以当前仓库为准，历史记录只用于说明为什么保留某些设计。

## 1. 项目定位

Tabbeam Browser 是一个把 MCP Agent 接入指定 Chrome Profile 的本地浏览器桥。页面继续运行在用户自己的 Chrome 中，现有登录态、Cookie 和浏览器扩展由 Chrome 管理。Agent 通过 MCP 调用本地 daemon，再由 Chrome MV3 扩展执行页面操作。

项目的价值来自完整工作链路。

- 找到已经登录的课程、作业、业务后台或内容平台页面。
- 在后台打开临时页，读取页面，填写表单，点击操作并核对结果。
- 把固定的多步操作压成一次 `batch` 调用，减少模型往返和重复传输。
- 复用同一个 Chrome Profile 执行需要登录态的后台任务。
- 在需要时观察网页连续动效，提取触发条件、时间曲线、CSS Transition 和 Web Animations API 参数。
- 把网络检查、文件上传、PDF、原始 CDP 作为按需能力使用。
- 任务结束时清理自己创建的临时页，同时保留借用页、交付页和交接页。

通用 Browser Use 工具仍然适合内置浏览器、免扩展安装和免本地 daemon 的工作流。Tabbeam 适合需要真实 Chrome 登录态、后台运行、批量编排、跨 Agent session 隔离和动效调试的工作流。

## 2. 代码结构

```text
MCP Client / Agent
        │ stdio JSON-RPC
        ▼
daemon/mcp.mjs
        │ HTTP POST /command
        ▼
daemon/server.mjs
        │ WebSocket /ws + pairing token
        ▼
extension/background.js
        │ chrome.tabs / scripting / debugger / CDP
        ▼
指定 Chrome Profile
```

| 路径 | 责任 |
|---|---|
| `bin/cli.mjs` | npm CLI，启动 daemon、同步稳定扩展目录、启动 MCP、打印扩展路径 |
| `daemon/server.mjs` | 本地 HTTP/WebSocket daemon、配对、请求转发、batch 编排、截图/PDF 写盘 |
| `daemon/mcp.mjs` | MCP stdio 适配器、工具定义、session 默认值、HTTP 超时 |
| `extension/background.js` | MV3 Service Worker、WebSocket 重连、session/tab 生命周期、页面操作和 CDP 能力 |
| `extension/popup.*` | 显示连接状态、手动配对和重连 |
| `extension/redaction.js` | network 结果中的敏感字段脱敏 |
| `scripts/benchmark.mjs` | 本地 benchmark 入口 |
| `test/protocol_test.mjs` | daemon、WebSocket、MCP、batch、motion 协议测试 |
| `test/redaction_test.mjs` | network 脱敏测试 |

## 3. 请求和 session 模型

每一个 MCP stdio 进程默认生成一个独立 session 名称，格式为 `mcp-<pid>-<随机值>`。这使多个 Agent 可以共享一个 Chrome Profile，同时各自管理自己的临时页。需要明确共享标签页时，才显式设置相同的 `TABBEAM_BROWSER_SESSION`。

daemon 当前只保留一个活动扩展 WebSocket。新的扩展连接会替换旧连接。项目的运行边界是一个 daemon、一个指定 Chrome Profile、一个活动扩展连接。多 Agent 隔离通过 session 和 tab 生命周期完成，多 Profile 并行需要不同 daemon 端口和独立扩展配置。

页面处理按风险和成本分层。

- `snapshot`、`find`、`read_page`、`click`、`fill` 使用 `chrome.scripting`。
- `navigate`、`attach_tab`、`close_session`、`finish_browser_work` 管理标签页和任务边界。
- `mouse_click`、`send_keys`、`upload`、`save_as_pdf`、`network`、`cdp` 在需要时使用 `chrome.debugger`。
- `evaluate` 先走页面脚本执行，遇到 CSP 相关阻断时回退到 CDP `Runtime.evaluate`，返回值带有执行路径信息。
- `motion_observe` 需要可见前台页面，因为后台页面会暂停 `requestAnimationFrame`。

## 4. 真实业务场景

### 4.1 抖音观看历史增量同步

历史接入位于外部项目 `/Users/a1/KnowledgeBase/Mingri/sync_douyin_history.py`。它通过 `POST /command` 使用固定 session `douyin-feed-sync`，在指定 Chrome Profile 中复用已登录的抖音页面。

流程如下。

1. 复用当前 `www.douyin.com` 页面，找不到时后台创建临时页。
2. 在页面上下文中读取观看历史接口，按 watermark 做增量提取。
3. 写入 lifelog 的 `content_feed.jsonl` 和 watermark 文件。
4. 任务完成后关闭临时页，避免抢焦点和残留标签组。

环境变量 `LANBO_BRIDGE_URL` 可以覆盖默认的 `http://127.0.0.1:10088`。定时器位于外部的 `lifelog_supervisor.py`，当前抖音同步周期是 3 小时，B 站同步仍是独立的 15 分钟周期。

复线时只检查以下事实。

```bash
curl -s http://127.0.0.1:10088/status
python3 /Users/a1/KnowledgeBase/Mingri/sync_douyin_history.py
```

验收关注 `extension_connected`、同步日志、watermark 是否前进、是否出现新增记录、是否留下临时标签页。不要把“0 new items”写成同步失败，先看页面是否正常、watermark 是否已经覆盖当前历史。

### 4.2 刷课、作业和业务后台

这类任务的主路径是 `list_browser_tabs` → `attach_tab` 或 `navigate` → `snapshot`/`read_page` → `fill`/`click` → `wait` → 结果核对 → `finish_browser_work`。

需要读取用户正在看的页面时，先列出所有标签页，再用 `attach_tab`。借用页默认保留，不应在任务结束时误关。新建工作页默认使用后台模式，除非任务需要视觉检查、真实鼠标或动效采样。

### 4.3 网页动效复刻

复线流程是 `navigate(background:false)` → `motion_observe(start)` → `hover`/`click`/`scroll`/`send_keys` → `motion_observe(stop)`。记录触发动作、目标选择器、持续时间、delay、easing、keyframes、scroll position 和页面前后台状态。

动效 benchmark 不能只保存一张截图。截图适合视觉验收，动效复刻需要保存探针结果和触发动作序列。

## 5. 本地开发流程

### 安装依赖和测试

```bash
cd /Users/a1/Projects/tabbeam-browser
npm install
npm test
```

当前测试覆盖 daemon 协议、WebSocket 配对、MCP stdio、截图写盘、API token、batch、motion 编排和脱敏。它不等价于真实 Chrome 扩展验收，真实扩展仍需要在指定 Chrome Profile 中重新加载后检查 `/status`。

### 启动 daemon

```bash
node daemon/server.mjs
```

或使用 CLI。

```bash
node bin/cli.mjs start
```

CLI 会把扩展同步到 `~/.config/tabbeam-browser/extension`。从 npm 使用时，对应命令是 `npx -y tabbeam-browser`。`npm start` 和 `tabbeam-browser start` 走同一条 CLI 启动路径。daemon 默认监听 `127.0.0.1:10088`，并把实际 `wsUrl` 写进扩展目录中的 `pairing.local.json`。

`TABBEAM_BROWSER_HOST`、`TABBEAM_BROWSER_PORT`、`TABBEAM_BROWSER_API_TOKEN` 是当前配置名，`LANBO_BRIDGE_HOST`、`LANBO_BRIDGE_PORT`、`LANBO_BRIDGE_API_TOKEN` 继续兼容。当前配置名优先。扩展从 `pairing.local.json` 读取 `token` 和 `wsUrl`，稳定扩展目录与源码扩展目录都由 daemon 写入。端口必须在 1 到 65535 之间。端口被占用或配置非法时，启动命令会输出包含地址、原因和下一步配置变量的人话错误。

### 启动 MCP stdio

```bash
node daemon/mcp.mjs
```

MCP 客户端配置使用 `npx -y tabbeam-browser mcp` 或本地 `node /绝对路径/daemon/mcp.mjs`。设置 `TABBEAM_BROWSER_API_TOKEN` 时，MCP 进程也必须继承同一个环境变量。

### Chrome 扩展重新加载

1. 打开目标 Chrome Profile 的 `chrome://extensions`。
2. 开启开发者模式。
3. 点击 Tabbeam Browser 的刷新按钮。
4. 检查扩展弹窗状态。
5. 执行 `curl -s http://127.0.0.1:10088/status`，确认 `extension_connected: true`。

扩展读的是其目录中的 `pairing.local.json` 或 Chrome storage 中的 pairing token。`pairing.local.json` 和 `pairing-token` 只属于本机运行态，不要提交、发布或复制到公开仓库。

## 6. benchmark 复线

benchmark 的目的有两个。

1. 测量固定页面和固定流程中的调用耗时、响应字节数和额外内存。
2. 验证 `batch` 是否减少模型往返和重复页面传输。

它不代表所有真实网站的体感速度。复线报告必须同时写出页面、流程、工具版本、Chrome 版本、Node 版本、运行次数、统计方法和失败样本。

```bash
cd /Users/a1/Projects/tabbeam-browser
npm run bench
```

对比时至少保留三类场景。

- 本机静态页面上的结构化读取和表单交互。
- 已登录真实网站上的后台临时页流程，例如抖音历史同步。
- 需要前台可见状态的动效采样和截图验收。

每个场景都要有成功判定、清场判定和异常记录。单个静态页面的结果只能说明协议层行为，不能直接写成“真实世界性能”。

## 7. 故障定位顺序

### daemon 不可达

```bash
curl -s http://127.0.0.1:10088/status
lsof -nP -iTCP:10088 -sTCP:LISTEN
```

先区分 daemon 未启动、端口被占用和 MCP 环境变量指向错误。不要只看 MCP 的 `ECONNREFUSED`。

### daemon 可达但扩展未连接

检查目标 Chrome Profile 是否加载了扩展、扩展是否刚刷新、Chrome 是否读到了最新 pairing 文件。再看扩展弹窗的“未连接”或“需要配对”状态。

### 严格 CSP 页面

优先使用 `snapshot`、`find`、`read_page`、`click`、`fill`。这些操作不依赖页面字符串求值。`evaluate` 失败时记录返回的 `via` 和 error code，区分页面 CSP、不可访问页面、DevTools 已被其他调试器占用和脚本自身异常。

### 标签页互相干扰

检查两个 MCP 进程是否显式复用了同一个 `TABBEAM_BROWSER_SESSION`。并行任务默认应该使用不同 session。清场只调用当前任务自己的 `finish_browser_work`。

### 动效观察没有数据

确认目标页面在前台可见，`navigate` 使用 `background:false`，观察期间没有切走窗口，也没有只调用 `screenshot` 代替 `motion_observe`。

## 8. 安全边界

这个扩展能读取和操作已登录页面，权限高于普通网页辅助插件。发布和复线时遵守这些边界。

- daemon 默认只监听回环地址，不要无理由改成公网地址。
- `TABBEAM_BROWSER_API_TOKEN` 用于保护本地 HTTP 调用，公开环境必须设置并通过环境变量传递。
- pairing token、Cookie、请求体、截图和 PDF 不进入 git、README、benchmark 原始数据或共享聊天。
- network 结果继续使用 `extension/redaction.js` 脱敏，但新增字段必须补测试。
- `evaluate`、`cdp`、`upload`、`network` 属于高权限操作，文档和变更记录要写清调用目的。
- 生产同步任务默认只读核验，修改服务、重启 LaunchAgent 或改变同步周期需要单独记录和授权。
- Kimi WebBridge 的 `10086` 仅作为历史对比基线。后续开发和日常任务使用 Tabbeam Browser，不重新拉起旧 daemon。

## 9. 当前已知缺口

这些项目是后续开发候选，尚未全部实现或在真实多平台环境验证。

- MCP daemon 未启动时的错误提示仍可进一步人话化。
- `package.json`、`package-lock.json`、npm latest 和 GitHub README 的版本一致性需要在发布前复核。
- Shadow DOM、跨源 iframe、复杂 frame 选择和页面结构读取边界需要独立 smoke test。
- Windows、Linux、Edge/Brave/Vivaldi、Node 18 的真实运行矩阵尚未在本机完成。
- MV3 Service Worker 休眠后的首次调用、debugger 重新附着、后台或最小化窗口截图需要真实 Chrome 验证。
- `send_keys` 的完整键名、标点、虚拟键码和输入文本行为需要跨平台测试。
- `captureVisibleTab` 与 CDP 截图互备、临时文件权限和路径隔离需要补测。

## 10. 改动后的最小验收清单

每次涉及 daemon、MCP、extension 或工具协议的改动，至少完成以下步骤。

1. `git diff --check`。
2. `npm test`。
3. `npm pack --dry-run`，确认运行态 pairing 文件没有进入包。
4. 复核 `README.md`、`README.en.md`、`CHANGELOG.md` 是否需要同步。
5. 重新加载目标 Chrome 扩展。
6. `curl /status` 确认 daemon 和扩展连接。
7. 完成一条 `navigate` → `snapshot` → `fill`/`click` → `wait` → `finish_browser_work` 流程。
8. 如果改到 CSP、CDP、动效、网络或文件能力，补跑对应专项场景并保留结果路径。
9. 检查临时标签页、标签组、日志和截图/PDF是否清理。
10. 在 `CHANGELOG.md` 记录用户可感知的行为变化，在本文件补充需要复线的步骤。
