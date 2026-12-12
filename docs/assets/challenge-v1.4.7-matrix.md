# Tabbeam v1.4.7 challenge matrix

Generated 2026-12-12 after the v1.4.7 hot reload. Historical v1.4.2-v1.4.6 assets remain unchanged.

## v1.4.7 verification

| Run | Scope | Passed | Median wall time sum (ms) | Calls | LLM turns | LLM tokens | Leaked tabs before/after sweep |
|---|---|---:|---:|---:|---:|---:|---|
| Scripted | 17 levels × 3 rounds | 17/17 | 24,759.6 | 135 | — | — | 0 / 0 |
| DeepSeek (`qy-ai/qy-deepseek-flash`) | 17 levels × 1 round | 17/17 | 153,924.6 | 124 | 118 | 437,539 | 0 / 0 |
| GPT-6.3 Astra (`qy-ai/gpt-6.3-astra`) | L2, L4, L10, L13 × 1 round | 4/4 | 238,762.3 | 31 | 26 | 53,185 | 0 / 0 |

Detailed receipts are in `challenge-scripted-tabbeam-v1.4.7.json`, `challenge-ai-tabbeam-deepseek-v1.4.7.json`, and `challenge-ai-tabbeam-63astra-v1.4.7.json`.

## Acceptance notes

- `aiCursorEnabled` remained enabled by default. Cursor sound remained disabled by default.
- `fill` and `fill_form` accept `<select>` controls when `type: true`, with the same value/label matching path as regular fill.
- Scroll responses include `scrollDelta`, `contentHeight`, and `contentHeightDelta` to make lazy-load progress observable.
- The daemon reported `extension_connected=true` and `extension_version=1.4.7` after hot reload on port 10088.
- The existing historical matrix `challenge-v1.4.6-matrix.md` and all v1.4.2-v1.4.6 result files were preserved without overwrite.
