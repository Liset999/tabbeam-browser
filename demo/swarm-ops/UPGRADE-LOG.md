# Swarm Ops 演示升级与复验记录

记录时间：2026-12-12（Asia/Shanghai）

## 本轮目标

把单次、快速闪现的 4 角色演示升级为可持续观看的真实多 Agent 浏览器任务。演示页面是本地订单工作台，Agent 通过 Tabbeam 操作真实 Chrome 页面，完成退款订单筛选、排序、导出提示和结果核验。

## 做了什么改动

### 1. 从 4 个角色扩展到 8 个角色

新增 Analytics、Risk、Exporter、Reporter，保留 Planner、Researcher、Executor、Verifier。

动机：让角色分工更接近实际任务编排，也让页面上能同时看到更多有明确身份的 Agent 光标。只读观察角色可以并行，写操作仍由 Executor 和 Exporter 按顺序执行，避免多个 Agent 同时修改同一个表单。

### 2. 增加持续光标巡检

新增 `cursorTour` 和 `pause`，研究阶段每个只读 Agent 会依次移动到多个真实页面元素，每个位置停留约 850ms。

动机：此前光标只执行一次 hover，很快就消失，用户只能看到瞬时闪烁。现在研究阶段持续约 20 秒，能看清不同颜色光标和角色状态。

### 3. 增加阶段节奏与状态事件

增加研究蜂群上线、研究完成、写操作锁交接、导出和核验等事件，并在筛选、输入、排序、导出之间加入短暂停顿。

动机：让控制台日志和页面上的真实操作时间线对应，方便演示和排障。

### 4. 增加 Agent 身份条

演示页显示 8 个带颜色的 Agent 芯片，颜色与 Tabbeam cursor 配置一致。

动机：用户可以把控制台里的角色、日志和页面中的光标对应起来。

### 5. 建立源码审计工作

从 `D:\Download\tabbeam-browser-main.zip` 解压建立源码审计目录，生成 npm 包与源码文件差异报告。

动机：npm 包包含运行核心，但不包含 `test/`、`scripts/challenge/`、开发文档和 benchmark 资产。后续升级复验必须以源码树为准，不能只在 npm 包中运行测试。

## 遇到的卡点与解决方式

### A. npm 包测试显示 0 个测试

原因：发布包按 `package.json` 的 `files` 白名单裁剪，没有包含 `test/`。

解决：使用源码压缩包建立 `work/source-audit/tabbeam-browser-main`，从源码运行完整测试。

### B. 源码测试第一轮缺少 `ws`

原因：npm 默认缓存指向 `D:\dev-cache\npm`，当前环境对该路径返回 EPERM，依赖安装未完整完成。

解决：把 `npm_config_cache` 指向工作区可写缓存，再执行 `npm install`。第二轮测试成功启动全部测试文件。

### C. 源码测试 52 项中有 1 项失败

失败项：`pairingTargets includes the repo-local file for a normal daemon`。

原因：当前沙箱的用户目录映射与测试预期的正常用户目录不同，属于运行环境假设差异。其余 51 项通过，包含 daemon、MCP、batch、CSRF、Shadow DOM、iframe、下载、上传、动效和多 session cursor 测试。

处理：没有修改源码去绕过环境假设。升级复验时应在正常用户终端重新运行该测试。

### D. 演示第一次持续模式直接失败

错误：`cursorTour is not defined`。

原因：调用点已经替换，但辅助函数补丁没有写入服务文件。

解决：补写 `pause` 和 `cursorTour` 定义，运行 `node --check server.mjs` 验证语法后重启服务。

### E. 用户看到黑屏或旧页面

原因：多次启动任务创建了多个本地演示标签，其中空白临时标签抢走了前台焦点。后台任务仍在原标签上运行，用户看到的标签不一定是当前演示标签。

解决：用 `list_browser_tabs` 检查真实 active 标签，使用 `navigate(..., background:false)` 把演示页重新置前，并截图确认页面已渲染。后续启动前应先复用或清理旧演示标签，避免重复打开。

### F. 旧演示标签无法通过 cleanup session 关闭

现象：对其他 session 创建的标签调用 `close_tab` 返回 `false`。

原因：Tabbeam 的标签生命周期按 session 隔离，cleanup session 没有这些标签的所有权。

处理：没有强行绕过隔离，也没有关闭用户原有标签。升级复验时应使用创建标签的原始 session 调用 `finish_browser_work`，或者在 Chrome 中手动关闭旧演示标签。

## 当前验证结果

- 演示站：`http://127.0.0.1:18990/`
- Tabbeam daemon：`http://127.0.0.1:18765/status`
- Chrome 扩展连接：`extension_connected: true`
- 演示角色：8 个
- 研究阶段：4 个只读 Agent 并行巡检
- 写操作：筛选、搜索、排序、导出按顺序执行
- 最终核验：读回前三笔退款订单
- 前台确认：`Swarm Ops · Tabbeam 实战演示` 已成为 active 标签

## 后续升级复验清单

1. 启动 Tabbeam daemon，检查 `/status` 的 `extension_connected: true`。
2. 启动 `outputs/server.mjs`，确认监听 `18990`。
3. 在 Chrome 打开 `http://127.0.0.1:18990/`，确认页面标题为 `Swarm Ops · Tabbeam 实战演示`。
4. 点击“启动真实任务”，观察 8 个 Agent 芯片和多色光标持续移动。
5. 确认研究阶段约 20 秒，随后进入 executing、exporting、verifying。
6. 检查 `/api/state` 最终为 `phase=complete` 且 `result.rows` 包含 3 条退款订单。
7. 用 `list_browser_tabs` 确认演示标签为 `active: true`。
8. 运行源码 `npm test`，记录测试总数和失败项，不用 npm 发布包的 0 测试结果替代源码测试。
9. 检查 `git diff --check`，确认没有提交 pairing token、缓存、截图或运行态文件。

## 效率版实测

在真实 Chrome 标签页上完成了一轮完整任务：

- Tabbeam 调用次数：32
- 请求载荷：4,488 bytes
- 响应载荷：3,999 bytes
- 总往返载荷：8,487 bytes，约 8.3 KB
- 任务耗时：约 12.6 秒，其中包含持续演示停顿
- 结果：4 行退款订单筛选成功，前三笔金额按降序读回
- 对比基线：按 32 次调用、每次传 12 KB 完整页面估算为 384 KB
- 估算载荷节省：98%

这个节省比例是页面载荷估算，用于说明紧凑 snapshot、局部操作和批处理的传输收益，不等同于任何模型供应商的实际计费 Token。
