# Tabbeam Browser 1.5.7 发版与两端同步执行单

当前本地准备状态已经完成，包含功能提交、1.5.7 release-prep、`sleepBridge` 原型清理与 Mac 端真实嘉立创只读实测记录。`origin/main` 核实停在 `9ad7699` 后再推进 `main` 与 `v1.5.7` 标签。

## 放行前静态与真机门禁

```sh
git status --short --branch
node --check daemon/modules.mjs
npm test
npm pack --dry-run
```

- 静态门禁：Node 语法检查通过，`npm test` **255/255** 全绿，`npm pack --dry-run` 版本 `1.5.7` 且包含 `modules/easyeda/`、`extension/lib/evaluate-response.js` 和 `skills/tabbeam-browser/SKILL.md`。
- Mac 端真实只读实测（2026-12-21，保护原有 4060 与 ESP8266 文档零修改）：
  - `com.tabbeam.browser` 重启并 `POST /reload` 后，`extension_version` 从 `1.5.5` 升至 `1.5.7`（`reconnected_in_ms: 212`）；
  - 使用官方 CLI `module install` 将 `easyeda` 安装到 `~/.tabbeam/modules/easyeda/` 后，HTTP `module_list` 与 Magpie MCP `lanbo-browser__modules_list` 均立即可见 `easyeda`（默认未激活，不改变 29 个默认工具数）；
  - 真实嘉立创标签页（`1329205362`）：`easyeda__list_frames` 准确扫出全部 4 个 frame（4060 原理图 `9/16`、ESP8266 原理图 `30/86/30`、4060 PCB `9/18`、ESP8266 PCB `30/177/39`）；`easyeda__wait_ready` 分别在 `29ms` / `42ms` / `33ms` 返回 `ready: true`；`easyeda__classify_error` 准确返回 `site_runtime_error` / `empty_frame_cache`；`evaluate({ auto_attach: true, max_chars: 200 })` 精准截断 `5000 -> 200`；无害临时 `data:` 标签页验证 `close_tab` 跨会话越权被拒并安全清理。

## 关键注意点（实测发现）

1. **必须安装 `easyeda` 到 `~/.tabbeam/modules/`**：`ModuleManager` 只扫描 `~/.tabbeam/modules/`（或 `TABBEAM_MODULES_DIR`），不会直接扫描仓库或 npm 包内的 `modules/`。若跳过 `module install`，调用会返回 `module_not_found`。
2. **Mac 端启动方式**：若本机未安装全局 `tabbeam-browser` 命令，且 LaunchAgent `com.tabbeam.browser` 直跑仓库 `daemon/server.mjs`，请用 `launchctl kickstart -k gui/$(id -u)/com.tabbeam.browser` 重启守护进程，再调 `POST http://127.0.0.1:10088/reload` 热重载扩展。
3. **EasyEDA PCB `svg_children` 实测值**：真实嘉立创 PCB iframe 顶层 `svg_children` 仅 `1`（原理图为 `18`）。调用 `easyeda__wait_ready` 校验 PCB 时，可用 `require_svg: true` 配合 `min_footprints`/`min_tracks`，不要将 `min_svg_children` 设为 `> 1`。

## a. GitHub Actions tag workflow

在干净的本地 `main` 执行：

```sh
git push origin main
git tag -a v1.5.7 -m "Tabbeam Browser v1.5.7"
git push origin v1.5.7
```

该动作触发仓库的 tag-driven Release workflow。发布前再次确认 `package.json`、`package-lock.json`、`extension/manifest.json` 和 tag 都是 `1.5.7`。

## b. Mac 端同步（已完成 2026-12-21）

```sh
# 1. 备份并合并更新本机 Skill（保留 lanbo-browser 本地命名与 Magpie 入口，勿直接整文件覆写）
SKILL="$HOME/.gemini/config/skills/lanbo-browser/SKILL.md"
cp -a "$SKILL" "/path/to/backup/lanbo-browser-SKILL.md.bak"

# 2. 安装 EasyEDA 模块到 ~/.tabbeam/modules/
/Users/a1/.local/bin/node /Users/a1/Projects/tabbeam-browser/bin/cli.mjs module install /Users/a1/Projects/tabbeam-browser/modules/easyeda

# 3. 重启守护进程并热重载扩展（无全局 CLI 场景）
launchctl kickstart -k "gui/$(id -u)/com.tabbeam.browser"
sleep 3
curl -fsS -X POST http://127.0.0.1:10088/reload
curl -fsS http://127.0.0.1:10088/status
```

（若已安装全局 `tabbeam-browser`，也可走 `tabbeam-browser service stop && tabbeam-browser service start && tabbeam-browser reload && tabbeam-browser status`。）

## c. Windows GPTwin / ROG 同步与验收（待节点上线后执行）

在每台 Windows 机器上使用当前用户权限完成升级，并同步 Skill（通常是 `%USERPROFILE%\.gemini\config\skills\lanbo-browser\SKILL.md`）：

```powershell
npm install -g tabbeam-browser@1.5.7
$pkgRoot = Join-Path (npm root -g) "tabbeam-browser"
tabbeam-browser module install (Join-Path $pkgRoot "modules\easyeda")
tabbeam-browser service stop
tabbeam-browser service start
$skill = "$env:USERPROFILE\.gemini\config\skills\lanbo-browser\SKILL.md"
Copy-Item $skill "$skill.bak-$(Get-Date -Format yyyyMMddHHmmss)"
# 按 1.5.7 skills/tabbeam-browser/SKILL.md 合并更新 $skill（保留本地 Skill 名称与入口）
tabbeam-browser status
Invoke-WebRequest http://127.0.0.1:10088/status -UseBasicParsing
```

Windows 验收顺序：

1. 确认 daemon status、extension version 都是 `1.5.7`，且 `module_list` 包含 `easyeda`。
2. 访问一个公开基础站点，执行 `snapshot`、`read_page` 和无害 `evaluate`，确认普通桥接工作。
3. 在新的、无害的 EasyEDA 测试标签页中激活 `easyeda`，执行 `easyeda__list_frames`。
4. 使用明确的 `frameId` 和 `min_parts`/`min_wires`（或 PCB 用 `min_footprints`/`min_tracks` + `require_svg: true`，勿设 `min_svg_children > 1`）调用 `easyeda__wait_ready`，记录 `ready`、耗时和最终摘要。
5. 记录 `easyeda__classify_error` 对 `ratLineMgr is not defined`、空缓存和超时的分类结果。
6. 关闭临时测试标签页，保留 `status`、版本、frame 摘要和 Skill 备份收据。

## 未决限制

- Windows GPTwin / ROG 节点当前尚未完成 `1.5.7` 升级、模块安装、Skill 同步与真机验收。
