#!/usr/bin/env python3
"""Render the v1.5.3 ten-task results and provide the shared chart style."""
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager

ASSETS = Path(__file__).resolve().parents[1] / 'docs/assets'
BG, PANEL, BLUE, GREEN, RED = '#0B0C0F', '#15161B', '#3D7BFF', '#10B981', '#F59E0B'
TEXT, MUTED = '#F4F4F5', '#A1A1AA'
for font_path in ['/System/Library/Fonts/Hiragino Sans GB.ttc',
                  '/System/Library/Fonts/STHeiti Medium.ttc',
                  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf']:
    if Path(font_path).exists():
        font_manager.fontManager.addfont(font_path)
        plt.rcParams['font.family'] = font_manager.FontProperties(fname=font_path).get_name()
        break


def chart(title, subtitle, names):
    fig, axes = plt.subplots(1, 2, sharey=True, figsize=(14, 7), dpi=220, facecolor=BG)
    fig.subplots_adjust(left=.17, right=.96, top=.78, bottom=.20, wspace=.10)
    fig.text(.04, .92, f'Tabbeam Browser v1.5.3 — {title}', color=TEXT, fontsize=17, weight='bold')
    fig.text(.04, .87, subtitle, color=MUTED, fontsize=10)
    axes[0].set_yticks(range(len(names)), labels=names)
    axes[0].set_ylim(len(names) - .5, -.5)
    for ax in axes:
        ax.set_facecolor(PANEL)
        ax.tick_params(colors=MUTED, labelsize=9, length=0, pad=8)
        ax.tick_params(axis='y', colors=TEXT, labelsize=10)
        for spine in ax.spines.values():
            spine.set_color('#30343F')
        ax.grid(axis='x', color='#262830', alpha=.8)
        ax.set_axisbelow(True)
    return fig, axes


def panel(ax, title, values, labels, color, headroom):
    ax.set_title(title, color=TEXT, loc='left', weight='bold', pad=12)
    ax.set_xlim(0, max(values) * headroom)
    ax.barh(range(len(values)), values, height=.58, color=color)
    for index, (value, label) in enumerate(zip(values, labels)):
        ax.annotate(label, (value, index), xytext=(7, 0), textcoords='offset points',
                    va='center', color=TEXT, fontsize=9.5)


def save_chart(fig, dataset, lang):
    suffix = '.en' if lang == 'en' else ''
    output = ASSETS / f'tabbeam-v1.5.3-{dataset}{suffix}.png'
    fig.savefig(output, dpi=220)
    plt.close(fig)
    print(output)


def render(data, lang):
    zh = lang == 'zh'
    tasks = data['tasks']
    totals = data['totals']
    title = '真实外网十题' if zh else 'Ten Real-Web Tasks'
    subtitle = '实机 daemon 与扩展 1.5.3' if zh else 'Live daemon and extension 1.5.3'
    fig, (left, right) = chart(title, f"{data['benchmark']['model_formal_name']} · {subtitle}",
                               [task['site'] for task in tasks])
    tokens = [task['total_tokens'] / 1000 for task in tasks]
    turns = [task['llm_turns'] for task in tasks]
    colors = [GREEN if task['passed'] else RED for task in tasks]
    panel(left, '每题 Token 消耗 (k)' if zh else 'Tokens per task (k)', tokens,
          [f'{value:.1f}k · {count}t' for value, count in zip(tokens, turns)], colors, 1.32)
    panel(right, '模型调用轮次' if zh else 'Model turns', turns, list(map(str, turns)), BLUE, 1.12)
    result = '任务通过' if zh else 'tasks passed'
    summary = (f"{totals['passed']}/{totals['total']} {result} · {totals['total_tokens']:,} tokens · "
               f"{totals['total_turns']} turns · {totals['total_wall_ms'] / 1000:.1f}s")
    fig.text(.04, .075, summary, color=TEXT, fontsize=10, weight='bold')
    save_chart(fig, 'realweb', lang)


if __name__ == '__main__':
    receipt = json.loads((ASSETS / 'tabbeam-v1.5.3-realweb.json').read_text(encoding='utf-8'))
    for language in ('zh', 'en'):
        render(receipt, language)
