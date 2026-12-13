# scroll-collector

Use `scroll-collector__collect_list` when scraping long, lazy-loaded, or virtualized lists (where offscreen DOM nodes are recycled as you scroll) on an allowed origin.

Parameters:
- `selector` (optional): scroll container CSS selector (defaults to document scroll).
- `item_selector` (optional): CSS selector matching items (default `"[role=listitem], li, article, tr"`).
- `key_attr` (optional): attribute such as `"data-id"` used as the stable deduplication key (falls back to normalized text or `href`).
- `max_items` (default `200`), `max_scrolls` (default `20`), `interval_ms` (default `180`), `delta_y`, `include_attrs`, `tabId`.

Returns `{ items, count, scrolls, stalled, truncated }`, stopping early once `max_items` is reached or `scrollTop`/`scrollHeight` remain unchanged for 2 consecutive scrolls (`stalled: true`).
