#!/usr/bin/env python3
"""Compare tokens and elapsed time across the six-site runs."""
import json

from generate_v153_realweb_charts import ASSETS, BLUE, GREEN, TEXT, chart, panel, save_chart

TOOL_ORDER = ('Tabbeam v1.5.3', 'ego-browser', 'Playwright MCP', 'Chrome DevTools MCP')


def render(data, lang):
    zh = lang == 'zh'
    summary = {row['tool']: row for row in data['summary']}
    rows = [summary[name] for name in TOOL_ORDER]
    benchmark = data['benchmark']
    sites = '个真实外网站点' if zh else 'real external sites'
    subtitle = (f"{benchmark['model_formal_name']} · {benchmark['api_model']} · "
                f"{benchmark['task_count']} {sites}")
    title = '真实外网跨工具同口径对比' if zh else 'Real-Web Comparison Across Tools on the Same Tasks'
    fig, (left, right) = chart(title, subtitle, TOOL_ORDER)
    tokens = [row['total_tokens'] / 1000 for row in rows]
    seconds = [row['total_wall_ms'] / 1000 for row in rows]
    labels = [f"{value:.1f}k · {row['total_turns']}t · {row['passed']}/{row['total']}"
              for value, row in zip(tokens, rows)]
    panel(left, '总 Token 消耗 (k)' if zh else 'Total tokens (k)', tokens, labels, GREEN, 1.47)
    panel(right, '总耗时 (s)' if zh else 'Total elapsed time (s)', seconds,
          [f'{value:.1f}s' for value in seconds], BLUE, 1.22)
    legend = ('k = 千 Token     ·     t = 模型调用轮数     ·     通过数 / 任务数由脚本按关键词判定'
              if zh else 'k = thousand tokens     ·     t = model turns     ·     Passes / tasks use keyword matching')
    fig.text(.04, .075, legend, color=TEXT, fontsize=10)
    save_chart(fig, 'cross-tool', lang)


if __name__ == '__main__':
    receipt = json.loads((ASSETS / 'tabbeam-v1.5.3-cross-tool.json').read_text(encoding='utf-8'))
    for language in ('zh', 'en'):
        render(receipt, language)
