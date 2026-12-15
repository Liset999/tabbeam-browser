#!/usr/bin/env python3
"""Generate honest v1.5.3 candidate / live 1.5.2 real-web receipts charts."""
import json, os
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'docs', 'assets', 'tabbeam-v1.5.3-realweb.json')
OUT = os.path.join(ROOT, 'docs', 'assets')
BG, PANEL, BLUE, GREEN, RED, TEXT, MUTED = '#0B0C0F', '#15161B', '#3D7BFF', '#10B981', '#F59E0B', '#F4F4F5', '#A1A1AA'
for font_path in ['/System/Library/Fonts/Hiragino Sans GB.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Supplemental/Arial Unicode.ttf']:
    if os.path.exists(font_path):
        font_manager.fontManager.addfont(font_path)
        plt.rcParams['font.family'] = font_manager.FontProperties(fname=font_path).get_name()
        break

def render(lang):
    d = json.load(open(DATA, encoding='utf-8'))
    tasks = d['tasks']
    zh = lang == 'zh'
    names = [t['site'] for t in tasks]
    vals = [t['total_tokens'] / 1000 for t in tasks]
    turns = [t['llm_turns'] for t in tasks]
    passed = [t['passed'] for t in tasks]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 7), dpi=220, facecolor=BG)
    fig.subplots_adjust(left=.08, right=.97, top=.80, bottom=.20, wspace=.32)
    fig.text(.05, .93, 'Tabbeam Browser v1.5.3 candidate — 真实外网六站' if zh else 'Tabbeam Browser v1.5.3 candidate — Six Real-Web Sites', color=TEXT, fontsize=17, weight='bold')
    fig.text(.05, .885, '模型: DeepSeek-Flash-1214 · 实际执行: live daemon / extension 1.5.2 · candidate 未部署，不能宣称线上 v1.5.3' if zh else 'Model: DeepSeek-Flash-1214 · Executed on live daemon / extension 1.5.2 · candidate not deployed, no live v1.5.3 claim', color=MUTED, fontsize=9.5)
    for ax in (ax1, ax2):
        ax.set_facecolor(PANEL)
        ax.tick_params(colors=MUTED, labelsize=9)
        for s in ax.spines.values(): s.set_color('#30343F')
        ax.grid(axis='y', color='#262830', alpha=.8)
        ax.set_axisbelow(True)
    colors = [GREEN if x else RED for x in passed]
    bars = ax1.barh(names, vals, color=colors)
    ax1.invert_yaxis(); ax1.set_xlabel('Total tokens (k)', color=MUTED)
    ax1.set_title('每题 Token 消耗' if zh else 'Tokens per task', color=TEXT, loc='left', weight='bold')
    for b, v, t in zip(bars, vals, turns): ax1.text(v + max(vals)*.02, b.get_y()+b.get_height()/2, f'{v:.1f}k · {t}t', va='center', color=TEXT, fontsize=9)
    bars2 = ax2.bar(names, turns, color=BLUE)
    ax2.set_ylabel('LLM turns', color=MUTED); ax2.set_title('模型调用轮次' if zh else 'Model turns', color=TEXT, loc='left', weight='bold'); ax2.tick_params(axis='x', rotation=32)
    for b, t in zip(bars2, turns): ax2.text(b.get_x()+b.get_width()/2, t+.15, str(t), ha='center', color=TEXT, fontsize=9)
    fig.text(.05, .075, f"{d['totals']['passed']}/{d['totals']['total']} 页面回执通关 · {d['totals']['total_tokens']:,} tokens · {d['totals']['total_turns']} turns · {d['totals']['total_wall_ms']/1000:.1f}s" if zh else f"{d['totals']['passed']}/{d['totals']['total']} receipt-backed passes · {d['totals']['total_tokens']:,} tokens · {d['totals']['total_turns']} turns · {d['totals']['total_wall_ms']/1000:.1f}s", color=TEXT, fontsize=10, weight='bold')
    fig.text(.05, .035, '绿色 = 页面回执满足任务条件 · W3C stop_reason=max_turns, pass derived from final UI receipt' if zh else 'Green = page receipts satisfy task conditions · W3C stop_reason=max_turns, pass derived from final UI receipt', color=RED, fontsize=8.5)
    out = os.path.join(OUT, f'tabbeam-v1.5.3-realweb{("" if zh else ".en")}.png')
    fig.savefig(out, facecolor=BG, bbox_inches='tight', pad_inches=.25); plt.close(fig); print(out)

render('zh'); render('en')
