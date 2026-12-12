# Tabbeam Browser L1–L8 压测修复前后对比报告（v1.4.2 基线 vs v1.4.3 修复后）

Generated: 2026-12-11T15:34:35.949Z
Chrome: Google Chrome 158.0.8127.108 | Node: v22.23.4 | OS: Darwin 27.2.0 arm64
Baseline files preserved: `docs/assets/challenge-matrix.json`, `docs/assets/challenge-matrix.md`, `docs/assets/challenge-scripted-tabbeam.json`, `docs/assets/challenge-ai-tabbeam-deepseek.json`.

## 1. Scheme A — 脚本驱动总览（3 轮，每关取中位数）

| Tool | Passed | Pass Rate | Sum Wall Time (ms) | Total Tool Calls | Tool Payload (Bytes) | Est. Payload Tokens | Cleanup Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Tabbeam Browser v1.4.2 (Baseline) | 5/12 | 41.7% | 37,302 | 108 | 40,658 | 10,165 | `{"leaked_before_sweep":0,"remaining_after_sweep":0}` |
| Tabbeam Browser v1.4.3 (After Fix) | 12/12 | 100.0% | 16,105.1 | 104 | 45,386 | 11,347 | `{"leaked_before_sweep":0,"remaining_after_sweep":0}` |
| Chrome DevTools MCP | 12/12 | 100.0% | 15,484.1 | 92 | 568,352 | 142,088 | `{"open_pages_remaining":1}` |
| ego-browser | 12/12 | 100.0% | 21,552.2 | 99 | 458,232 | 114,558 | `{"remaining_challenge_spaces":0}` |
| Playwright | 12/12 | 100.0% | 4,373.3 | 96 | 251,221 | 62,805 | `{"context_isolated":true,"remaining_contexts":0}` |

### Scheme A — 分关卡明细（Pass / Median Wall ms / Payload Bytes）

| Level | Title | Tabbeam v1.4.2 | Tabbeam v1.4.3 | Chrome DevTools MCP | ego-browser | Playwright |
| --- | --- | --- | --- | --- | --- | --- |
| `L1_long_form` | Long Dynamic Form & Validation Retry | FAIL(0/3) (5776.7ms, 5,179B) | PASS (1218.5ms, 5,299B) | PASS (3457.6ms, 36,613B) | PASS (4885.1ms, 4,296B) | PASS (453.5ms, 3,316B) |
| `L2_controlled_input` | React-Style Controlled Inputs | FAIL(0/3) (3997.2ms, 1,095B) | PASS (531.2ms, 1,146B) | PASS (791.8ms, 3,328B) | PASS (1088.6ms, 1,129B) | PASS (119ms, 1,050B) |
| `L3a_shadow_dom` | Open Shadow DOM Form | FAIL(0/3) (512.4ms, 567B) | PASS (469.9ms, 726B) | PASS (661.4ms, 2,126B) | PASS (1063.7ms, 652B) | PASS (126.6ms, 603B) |
| `L3b_iframe_same_origin` | Same-Origin Iframe Form | FAIL(0/3) (537.5ms, 646B) | PASS (590.3ms, 960B) | PASS (691.6ms, 2,381B) | PASS (1165.2ms, 704B) | PASS (102.9ms, 382B) |
| `L3c_iframe_cross_origin` | Cross-Origin Iframe Form | FAIL(0/3) (281.1ms, 723B) | PASS (480.7ms, 1,090B) | PASS (700ms, 2,593B) | PASS (1006.6ms, 1,685B) | PASS (102.5ms, 432B) |
| `L4_async_lazy` | Async Wait, Toast & Lazy List | FAIL(0/3) (22661.5ms, 3,839B) | PASS (8769.3ms, 4,860B) | PASS (4822.8ms, 20,420B) | PASS (3139.3ms, 183B) | PASS (2385.1ms, 437B) |
| `L5_strict_csp` | Strict CSP Page Evaluate | PASS (537.3ms, 488B) | PASS (533.4ms, 488B) | PASS (890.5ms, 3,920B) | PASS (1179.3ms, 26B) | PASS (129ms, 223B) |
| `L6_large_list` | 3000-Item Large List Targeting | PASS (594.2ms, 22,831B) | PASS (642.7ms, 22,831B) | PASS (1173.9ms, 486,999B) | PASS (2983.1ms, 449,146B) | PASS (478.6ms, 244,198B) |
| `L7_new_tab` | New Tab (target=_blank) Flow | PASS (962.8ms, 3,894B) | PASS (1036.1ms, 6,717B) | PASS (954.8ms, 3,643B) | PASS (1630ms, 153B) | PASS (199.3ms, 157B) |
| `L8a_file_upload` | File Input Upload | PASS (508.2ms, 349B) | PASS (781ms, 349B) | PASS (446.1ms, 1,967B) | PASS (1169.5ms, 10B) | PASS (97ms, 141B) |
| `L8b_js_dialog` | Native JS Confirm Dialog | FAIL(0/3) (465.4ms, 673B) | PASS (549.4ms, 546B) | PASS (240.8ms, 2,096B) | PASS (1206.1ms, 238B) | PASS (67.5ms, 137B) |
| `L8c_contenteditable` | ContentEditable Rich Editor | PASS (467.7ms, 374B) | PASS (502.6ms, 374B) | PASS (652.8ms, 2,266B) | PASS (1035.7ms, 10B) | PASS (112.3ms, 145B) |

## 2. Scheme B — AI 驱动总览（`qy-ai/qy-deepseek-flash`，1 轮）

| Tool | Passed | Pass Rate | Sum Wall Time (ms) | LLM Turns | Tool Calls | Tool Payload (Bytes) | LLM Total Tokens | Cleanup Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Tabbeam Browser v1.4.2 (Baseline) | 8/12 | 66.7% | 327,154.1 | 122 | 143 | 62,510 | 441,384 | `{"leaked_before_sweep":1,"remaining_after_sweep":1}` |
| Tabbeam Browser v1.4.3 (After Fix) | 12/12 | 100.0% | 99,441.6 | 76 | 98 | 51,046 | 213,843 | `{"leaked_before_sweep":0,"remaining_after_sweep":0}` |
| Chrome DevTools MCP | 12/12 | 100.0% | 109,558 | 70 | 70 | 344,572 | 263,719 | `{"open_pages_remaining":2}` |
| ego-browser | 12/12 | 100.0% | 79,678.2 | 62 | 83 | 26,685 | 143,320 | `{"remaining_challenge_spaces":0}` |
| Playwright | 12/12 | 100.0% | 68,343.2 | 60 | 84 | 23,030 | 126,196 | `{"context_isolated":true,"remaining_contexts":0}` |

### Scheme B — 分关卡明细（Pass / Wall ms / Turns / LLM Tokens）

| Level | Title | Tabbeam v1.4.2 | Tabbeam v1.4.3 | Chrome DevTools MCP | ego-browser | Playwright |
| --- | --- | --- | --- | --- | --- | --- |
| `L1_long_form` | Long Dynamic Form & Validation Retry | PASS (21717.5ms, 13t, 61,230 tok) | PASS (17708.4ms, 12t, 62,303 tok) | PASS (26753.3ms, 20t, 106,644 tok) | PASS (18414.7ms, 13t, 69,294 tok) | PASS (14345.5ms, 11t, 47,589 tok) |
| `L2_controlled_input` | React-Style Controlled Inputs | FAIL (27717.3ms, 16t, 55,061 tok) | PASS (13091.1ms, 8t, 26,014 tok) | PASS (5941.9ms, 4t, 7,933 tok) | PASS (5007ms, 4t, 6,259 tok) | PASS (4873.6ms, 4t, 6,826 tok) |
| `L3a_shadow_dom` | Open Shadow DOM Form | FAIL (35404.2ms, 16t, 67,803 tok) | PASS (4688.6ms, 4t, 7,266 tok) | PASS (3236.9ms, 3t, 4,262 tok) | PASS (4043.2ms, 3t, 3,512 tok) | PASS (2689.5ms, 3t, 3,617 tok) |
| `L3b_iframe_same_origin` | Same-Origin Iframe Form | PASS (18009.9ms, 10t, 31,604 tok) | PASS (4517.1ms, 4t, 7,706 tok) | PASS (3991.1ms, 3t, 4,507 tok) | PASS (3285ms, 3t, 3,619 tok) | PASS (4535.8ms, 4t, 5,444 tok) |
| `L3c_iframe_cross_origin` | Cross-Origin Iframe Form | FAIL (32091.9ms, 16t, 85,693 tok) | PASS (5395.1ms, 5t, 10,623 tok) | PASS (3656.5ms, 3t, 4,650 tok) | PASS (4068.1ms, 3t, 3,743 tok) | PASS (4917.2ms, 5t, 6,611 tok) |
| `L4_async_lazy` | Async Wait, Toast & Lazy List | FAIL (136074.5ms, 16t, 54,491 tok) | PASS (19710.9ms, 14t, 36,118 tok) | PASS (13088.4ms, 9t, 28,601 tok) | PASS (16352.2ms, 14t, 28,486 tok) | PASS (14897ms, 12t, 24,580 tok) |
| `L5_strict_csp` | Strict CSP Page Evaluate | PASS (7025.2ms, 5t, 8,357 tok) | PASS (4827.1ms, 5t, 9,745 tok) | PASS (5726.2ms, 4t, 6,207 tok) | PASS (4597.9ms, 4t, 5,244 tok) | PASS (4086.9ms, 4t, 5,270 tok) |
| `L6_large_list` | 3000-Item Large List Targeting | PASS (3940.5ms, 3t, 8,503 tok) | PASS (5222.7ms, 4t, 12,993 tok) | PASS (27462.5ms, 8t, 75,357 tok) | PASS (3042.4ms, 1t, 988 tok) | PASS (4747.9ms, 4t, 11,282 tok) |
| `L7_new_tab` | New Tab (target=_blank) Flow | PASS (10084.6ms, 8t, 19,235 tok) | PASS (9263.3ms, 7t, 17,068 tok) | PASS (6493.9ms, 6t, 10,442 tok) | PASS (7155.2ms, 6t, 8,594 tok) | PASS (5591.3ms, 5t, 5,938 tok) |
| `L8a_file_upload` | File Input Upload | PASS (7307ms, 6t, 11,946 tok) | PASS (5654.6ms, 5t, 9,529 tok) | PASS (3519.2ms, 3t, 4,477 tok) | PASS (3857.4ms, 3t, 3,694 tok) | PASS (2854.2ms, 3t, 3,329 tok) |
| `L8b_js_dialog` | Native JS Confirm Dialog | PASS (20507.1ms, 8t, 28,902 tok) | PASS (3758.1ms, 3t, 5,002 tok) | PASS (4058.8ms, 3t, 4,126 tok) | PASS (5223.7ms, 4t, 4,753 tok) | PASS (2088.5ms, 2t, 2,131 tok) |
| `L8c_contenteditable` | ContentEditable Rich Editor | PASS (7274.4ms, 5t, 8,559 tok) | PASS (5604.6ms, 5t, 9,476 tok) | PASS (5629.3ms, 4t, 6,513 tok) | PASS (4631.4ms, 4t, 5,134 tok) | PASS (2715.8ms, 3t, 3,579 tok) |
