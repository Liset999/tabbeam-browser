# Tabbeam v1.4.9 四维 challenge 压测矩阵

生成时间 2026-12-13T05:11:43.654Z。现役 daemon 为 127.0.0.1:10088，extension_version=1.4.9。历史 v1.4.6 和 v1.4.7 收据保持原样，历史 RSS 未采样。

## 汇总

| 版本 | 模式 | 通过 | 总耗时 ms | 工具调用 | AI 轮数 | AI Tokens | daemon/Chrome Renderer RSS（结束/峰值 KiB） | 泄漏（前/后） |
|---|---|---:|---:|---:|---:|---:|---|---|
| 1.4.6 | scripted | 17/17 | 23,691.7 | 135 | — | — | 未采样 | 0/0 |
| 1.4.7 | scripted | 17/17 | 24,759.6 | 135 | — | — | 未采样 | 0/0 |
| 1.4.9 | scripted | 17/17 | 24,564.4 | 134 | — | — | 27248/28640 KiB (Δ11072/12464); 3232832/4204688 KiB (Δ518832/1490688) | 0/0 |
| 1.4.6 | ai (on(default)) | 17/17 | 180,395.3 | 117 | 106 | 348,830 | 未采样 | 0/0 |
| 1.4.7 | ai (on(default)) | 17/17 | 153,924.6 | 124 | 118 | 437,539 | 未采样 | 0/0 |
| 1.4.9 | ai (on) | 17/17 | 130,168.2 | 101 | 97 | 341,412 | 22992/28608 KiB (Δ4448/10064); 2549504/3736880 KiB (Δ-35072/1152304) | 0/0 |
| 1.4.9 | ai (off) | 17/17 | 165,716.7 | 115 | 116 | 438,541 | 24256/26720 KiB (Δ3136/5600); 2728592/3389920 KiB (Δ77184/738512) | 0/0 |

## v1.4.9 结论

- 速度：Scripted 17/17 × 3 总耗时 24,564.4 ms，DeepSeek ON 为 130,168.2 ms，OFF 为 165,716.7 ms。
- 顺畅度：三套实测均 17/17 通过，三套都在每轮收尾后 0/0 泄漏。
- Token 效率：DeepSeek ON 341,412 tokens，OFF 438,541 tokens。OFF 本轮比 ON 多 28.4%，模型行为层面的光标开关收益需结合任务难度解释。
- 内存：RSS 采样按 10088 的 daemon Node 进程和全部 Chrome Renderer 汇总记录，分别见独立 JSON 的 round_metrics。表中写出每套最后采样与峰值 KiB。

## Tink 三条规则落点

1. 同页连续动作通过 fill_form/batch 合并，batch 支持 include_snapshot。
2. 普通 DOM 观察优先 snapshot，减少截图。
3. navigate 支持 wait_until/wait_for，挑战提示要求条件等待替代固定 sleep。

独立收据 `challenge-scripted-tabbeam-v1.4.9.json`、`challenge-ai-tabbeam-deepseek-v1.4.9.json`、`challenge-ai-tabbeam-deepseek-v1.4.9-nocursor.json`。
