# Tabbeam v1.4.4 演进对比 & 7 工具 L1–L12 (16 关) 横向成绩单

- 生成时间：2026-12-11T17:09:39.848Z
- AI 模型：`qy-ai/qy-deepseek-flash`（`http://127.0.0.1:3425/v1`）
- 基线保护：`challenge-matrix.*` (v1.4.2) 与 `challenge-before-after.md` (v1.4.3) 均保持原样未改动。

## 1. Tabbeam 纵向演进（原 12 关 L1–L8）

| 版本 / 配置 | 脚本通过 | 脚本总耗时(ms) | 脚本总响应字节 | AI 通过 | AI 总 Tokens | 较 v1.4.3 Token 变化 | AI 总轮数 | AI 总耗时(ms) | 泄漏 Tab |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| v1.4.2 基线 | 5/12 | 37302 | 40658 | 8/12 | 441384 | +106.4% | 122 | 327154.1 | n/a |
| v1.4.3 修复后 | 12/12 | 16105.1 | 45386 | 12/12 | 213843 | 0.0% | 76 | 99441.6 | n/a |
| v1.4.4 (no-batch) | 12/12 | 13448 | 54106 | 11/12 | 494735 | +131.4% | 100 | 117937.2 | n/a |
| v1.4.4 (batch+fill_form) | 12/12 | 13448 | 54106 | 12/12 | 267705 | +25.2% | 78 | 82547.4 | n/a |

## 2. L1–L12（16 关）7 工具横向总榜

| 工具 | 脚本通过(全3轮) | 脚本中位耗时合计(ms) | AI 通过 | AI 总 Tokens | AI 总轮数 | AI 总耗时(ms) |
|---|---:|---:|---:|---:|---:|---:|
| Tabbeam v1.4.4 | 16/16 | 17121.4 | 16/16 | 352669 | 107 | 121731.3 |
| Playwright | 15/16 | 9339.2 | 15/16 | 333054 | 109 | 268990.1 |
| ego-browser | 16/16 | 17176.5 | 15/16 | 268302 | 100 | 116521.9 |
| Chrome DevTools MCP | 13/16 | 33382.2 | 15/16 | 470874 | 107 | 180723.8 |
| Browser MCP | 12/16 | 50971.3 | 15/16 | 397636 | 96 | 208403.3 |
| Kimi WebBridge | 0/16 | 171622.7 | 0/16 | 1259333 | 140 | 265588.7 |
| OpenCLI | 0/16 | 173035.7 | 0/16 | 40211 | 16 | 207294.4 |
| *Tabbeam v1.4.4 (no-batch 对照)* | *16/16* | *17121.4* | *15/16* | *594448* | *135* | *155288.3* |

## 3. 逐关明细分表（L1–L12，脚本 & AI）

| 关卡 | Tabbeam v1.4.4 | Playwright | ego-browser | Chrome DevTools MCP | Browser MCP | Kimi WebBridge | OpenCLI |
|---|---|---|---|---|---|---|---|
| L1_long_form | SC:3/3 / AI:PASS(67936tok) | SC:3/3 / AI:PASS(104413tok) | SC:3/3 / AI:PASS(85573tok) | SC:3/3 / AI:PASS(115399tok) | SC:3/3 / AI:PASS(66526tok) | SC:0/3 / AI:FAIL(323402tok) | SC:0/3 / AI:FAIL(0tok) |
| L2_controlled_input | SC:3/3 / AI:PASS(62296tok) | SC:3/3 / AI:PASS(6926tok) | SC:3/3 / AI:FAIL(50576tok) | SC:3/3 / AI:PASS(8441tok) | SC:3/3 / AI:PASS(5206tok) | SC:0/3 / AI:FAIL(145409tok) | SC:1/3 / AI:FAIL(0tok) |
| L3a_shadow_dom | SC:3/3 / AI:PASS(9867tok) | SC:3/3 / AI:PASS(4350tok) | SC:3/3 / AI:PASS(4298tok) | SC:3/3 / AI:PASS(5020tok) | SC:3/3 / AI:PASS(2108tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L3b_iframe_same_origin | SC:3/3 / AI:PASS(10048tok) | SC:3/3 / AI:PASS(5940tok) | SC:3/3 / AI:PASS(4553tok) | SC:3/3 / AI:PASS(5032tok) | SC:0/3 / AI:PASS(1911tok) | SC:0/3 / AI:FAIL(117626tok) | SC:0/3 / AI:FAIL(0tok) |
| L3c_iframe_cross_origin | SC:3/3 / AI:PASS(13488tok) | SC:3/3 / AI:PASS(5565tok) | SC:3/3 / AI:PASS(4668tok) | SC:3/3 / AI:PASS(5183tok) | SC:0/3 / AI:PASS(2237tok) | SC:0/3 / AI:FAIL(111722tok) | SC:2/3 / AI:FAIL(0tok) |
| L4_async_lazy | SC:3/3 / AI:PASS(35730tok) | SC:3/3 / AI:PASS(33986tok) | SC:3/3 / AI:PASS(27909tok) | SC:3/3 / AI:PASS(23210tok) | SC:3/3 / AI:PASS(22554tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L5_strict_csp | SC:3/3 / AI:PASS(12562tok) | SC:3/3 / AI:PASS(6038tok) | SC:3/3 / AI:PASS(6784tok) | SC:3/3 / AI:PASS(7523tok) | SC:3/3 / AI:PASS(6729tok) | SC:1/3 / AI:FAIL(150343tok) | SC:0/3 / AI:FAIL(40211tok) |
| L6_large_list | SC:3/3 / AI:PASS(5544tok) | SC:3/3 / AI:PASS(12294tok) | SC:3/3 / AI:PASS(1202tok) | SC:3/3 / AI:PASS(64941tok) | SC:3/3 / AI:PASS(10170tok) | SC:1/3 / AI:FAIL(100225tok) | SC:0/3 / AI:FAIL(0tok) |
| L7_new_tab | SC:3/3 / AI:PASS(24717tok) | SC:3/3 / AI:PASS(12416tok) | SC:3/3 / AI:PASS(10005tok) | SC:3/3 / AI:PASS(11835tok) | SC:3/3 / AI:PASS(9952tok) | SC:0/3 / AI:FAIL(105664tok) | SC:0/3 / AI:FAIL(0tok) |
| L8a_file_upload | SC:3/3 / AI:PASS(9260tok) | SC:3/3 / AI:PASS(7896tok) | SC:3/3 / AI:PASS(8108tok) | SC:3/3 / AI:PASS(5180tok) | SC:3/3 / AI:PASS(3784tok) | SC:0/3 / AI:FAIL(204942tok) | SC:0/3 / AI:FAIL(0tok) |
| L8b_js_dialog | SC:3/3 / AI:PASS(4195tok) | SC:3/3 / AI:PASS(1271tok) | SC:3/3 / AI:PASS(5804tok) | SC:3/3 / AI:PASS(4843tok) | SC:3/3 / AI:PASS(5377tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L8c_contenteditable | SC:3/3 / AI:PASS(12062tok) | SC:3/3 / AI:PASS(8358tok) | SC:3/3 / AI:PASS(8364tok) | SC:3/3 / AI:PASS(7612tok) | SC:3/3 / AI:PASS(6111tok) | SC:0/3 / AI:FAIL(0tok) | SC:1/3 / AI:FAIL(0tok) |
| L9_occluded_click | SC:3/3 / AI:PASS(25502tok) | SC:3/3 / AI:PASS(8178tok) | SC:3/3 / AI:PASS(6039tok) | SC:0/3 / AI:PASS(6844tok) | SC:3/3 / AI:PASS(3151tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L10_combobox_drag | SC:3/3 / AI:PASS(26538tok) | SC:3/3 / AI:PASS(41047tok) | SC:3/3 / AI:PASS(21691tok) | SC:0/3 / AI:PASS(55565tok) | SC:0/3 / AI:PASS(59866tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L11_download_flow | SC:3/3 / AI:PASS(14677tok) | SC:3/3 / AI:PASS(6178tok) | SC:3/3 / AI:PASS(6508tok) | SC:0/3 / AI:FAIL(134970tok) | SC:3/3 / AI:PASS(93444tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |
| L12_closed_shadow_nested_iframe | SC:3/3 / AI:PASS(18247tok) | SC:0/3 / AI:FAIL(68198tok) | SC:3/3 / AI:PASS(16220tok) | SC:3/3 / AI:PASS(9276tok) | SC:0/3 / AI:FAIL(98510tok) | SC:0/3 / AI:FAIL(0tok) | SC:0/3 / AI:FAIL(0tok) |

## 4. 失败原因与能力边界实录

- **Tabbeam v1.4.4**: 全 16 关通过
- **Playwright**: `L12_closed_shadow_nested_iframe` (SC:0/3, AI:FAIL: max_turns)
- **ego-browser**: `L2_controlled_input` (SC:3/3, AI:FAIL: max_turns)
- **Chrome DevTools MCP**: `L9_occluded_click` (SC:0/3, AI:PASS: FALSE POSITIVE: CDP click returned ok=true on occluded button)；`L10_combobox_drag` (SC:0/3, AI:PASS: Combobox choice mismatch: got "")；`L11_download_flow` (SC:0/3, AI:FAIL: unsupported: chrome-devtools-mcp lacks download-wait and downloaded-file-read tools)
- **Browser MCP**: `L3b_iframe_same_origin` (SC:0/3, AI:PASS: same-origin iframe elements not addressable via Browser MCP snapshot/CSS)；`L3c_iframe_cross_origin` (SC:0/3, AI:PASS: cross-origin iframe elements not addressable via Browser MCP snapshot/CSS)；`L10_combobox_drag` (SC:0/3, AI:PASS: server_passed)；`L12_closed_shadow_nested_iframe` (SC:0/3, AI:FAIL: closed Shadow DOM inside nested cross-origin iframe missing from snapshot)
- **Kimi WebBridge**: `L1_long_form` (SC:0/3, AI:FAIL: Field mismatches (4): country, department, experience, account_type)；`L2_controlled_input` (SC:0/3, AI:FAIL: Controlled state check failed (missingEvents=priority, mismatches=priority))；`L3a_shadow_dom` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L3b_iframe_same_origin` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L3c_iframe_cross_origin` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L4_async_lazy` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L5_strict_csp` (SC:1/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L6_large_list` (SC:1/3, AI:FAIL: max_turns)；`L7_new_tab` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L8a_file_upload` (SC:0/3, AI:FAIL: upload failed: upload needs Chrome's per-extension file access, which is off by default. Ask the user to open )；`L8b_js_dialog` (SC:0/3, AI:FAIL: navigate failed: timeout after 4000ms)；`L8c_contenteditable` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L9_occluded_click` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)；`L10_combobox_drag` (SC:0/3, AI:FAIL: Combobox choice mismatch: got "")；`L11_download_flow` (SC:0/3, AI:FAIL: wait_for_download unsupported/failed: Unknown tool: wait_for_download. Available: navigate, find_tab, find, ev)；`L12_closed_shadow_nested_iframe` (SC:0/3, AI:FAIL: navigate failed: timeout after 12000ms)
- **OpenCLI**: `L1_long_form` (SC:0/3, AI:FAIL: Target "#birth_date" is not a fillable input, textarea, or contenteditable element.)；`L2_controlled_input` (SC:1/3, AI:FAIL: runner_error)；`L3a_shadow_dom` (SC:0/3, AI:FAIL: CSS selector "#shadow-secret" matched 0 elements)；`L3b_iframe_same_origin` (SC:0/3, AI:FAIL: same-origin frame not found)；`L3c_iframe_cross_origin` (SC:2/3, AI:FAIL: runner_error)；`L4_async_lazy` (SC:0/3, AI:FAIL: Async readiness/commit sequence not completed on server)；`L5_strict_csp` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))；`L6_large_list` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))；`L7_new_tab` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))；`L8a_file_upload` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))；`L8b_js_dialog` (SC:0/3, AI:FAIL: Page not found: 93EBD0C387D097AA00CDC76E01712611 — stale page identity)；`L8c_contenteditable` (SC:1/3, AI:FAIL: runner_error)；`L9_occluded_click` (SC:0/3, AI:FAIL: Page not found: 5FE8EC9E08ABDE6A1A86C61597104A0A — stale page identity)；`L10_combobox_drag` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (wait))；`L11_download_flow` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))；`L12_closed_shadow_nested_iframe` (SC:0/3, AI:FAIL: OpenCLI call timeout after 12000ms (goto))
