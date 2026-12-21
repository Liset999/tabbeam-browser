# Tabbeam Browser 1.5.7 发版与两端同步执行单

当前本地准备状态已经完成，分支提交为 `b7f7a61`（EasyEDA/会话功能）和 `7a0c6a1`（1.5.7 release-prep）。`origin/main` 仍停在 `9ad7699`，本地正式 `main` 已从干净工作树安全 fast-forward 到 `7a0c6a1`。本执行单只记录待 Lanbo 放行的外部动作。

## 放行前静态门禁

```sh
git status --short --branch
node --check daemon/modules.mjs
npm test
npm pack --dry-run
```

本轮结果是 Node 语法检查通过，255/255 测试通过，npm 包版本 1.5.7，包含 `modules/easyeda/`、`extension/lib/evaluate-response.js` 和 `skills/tabbeam-browser/SKILL.md`。真实 EasyEDA 页面交互和 Windows 服务/扩展重载尚未实测，不能把静态结果当作部署成功。

## a. GitHub Actions tag workflow

得到最终放行后，在干净的本地 `main` 执行：

```sh
git push origin main
git tag v1.5.7
git push origin v1.5.7
```

该动作会触发仓库的 tag-driven Release workflow。发布前再次确认 `package.json`、`extension/manifest.json` 和 tag 都是 `1.5.7`。

## b. Mac 端同步与验收

以下命令等待放行后执行。当前用户 Skill 仍是 1.5.2，现阶段没有覆盖它。

```sh
SKILL="$HOME/.gemini/config/skills/lanbo-browser/SKILL.md"
cp -a "$SKILL" "$SKILL.bak.$(date +%Y%m%d%H%M%S)"
# 从已安装的 1.5.7 包或正式源码复制仓库内 skills/tabbeam-browser/SKILL.md 到 "$SKILL"

tabbeam-browser service stop
tabbeam-browser service start
tabbeam-browser reload
tabbeam-browser status
curl -fsS http://127.0.0.1:10088/status
```

验收点包括 daemon/extension 都报告 1.5.7、MCP tools/list 默认仍为 29 个、`easyeda` 只在激活后出现。需要保留 Skill 备份路径和 `/status` 回执。

## c. Windows GPTwin / ROG 同步与验收

在每台 Windows 机器上使用当前用户权限完成升级。Skill 目标路径按实际配置确认，通常是 `%USERPROFILE%\.gemini\config\skills\lanbo-browser\SKILL.md`。

```powershell
npm install -g tabbeam-browser@1.5.7
tabbeam-browser service stop
tabbeam-browser service start
$skill = "$env:USERPROFILE\.gemini\config\skills\lanbo-browser\SKILL.md"
Copy-Item $skill "$skill.bak-$(Get-Date -Format yyyyMMddHHmmss)"
# 从 1.5.7 包内 skills/tabbeam-browser/SKILL.md 复制到 $skill
tabbeam-browser status
Invoke-WebRequest http://127.0.0.1:10088/status -UseBasicParsing
```

Windows 验收顺序如下。

1. 确认服务日志、daemon status、extension version 都是 1.5.7。
2. 访问一个公开基础站点，执行 snapshot、read_page 和无害 evaluate，确认普通桥接工作。
3. 在新的、无害的 EasyEDA 测试标签页中激活 `easyeda`，执行 `easyeda__list_frames`。
4. 使用明确的 `frameId` 和 `min_parts`/`min_wires`/`min_footprints`/`require_svg` 调用 `easyeda__wait_ready`，记录 `ready`、耗时和最终摘要。
5. 记录 `easyeda__classify_error` 对页面运行时错误、空缓存和超时的分类结果。
6. 关闭临时测试标签页，保留 status、版本、frame 摘要和 Skill 备份收据。

## 未决限制

- 当前没有真实 EasyEDA 页面验收收据。
- 当前没有 Windows GPTwin / ROG 服务重启和 Skill 同步收据。
- 当前没有执行 tag、push、npm publish、Mac daemon 重启或用户目录 Skill 覆盖。
