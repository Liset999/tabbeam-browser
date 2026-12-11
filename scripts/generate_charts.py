#!/usr/bin/env python3
"""Generate publication-style matplotlib benchmark charts for Tabbeam Browser.

Run with uv (no global install needed):
    uv run --with matplotlib --with numpy python3 scripts/generate_charts.py
"""
import os
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "docs", "assets")
os.makedirs(OUT_DIR, exist_ok=True)

# Register macOS Hiragino Sans GB / fallback CJK font for crisp Chinese labels
for fp in [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
]:
    if os.path.exists(fp):
        font_manager.fontManager.addfont(fp)
        prop = font_manager.FontProperties(fname=fp)
        plt.rcParams["font.sans-serif"] = [prop.get_name(), "DejaVu Sans"]
        break

plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["figure.facecolor"] = "#FFFFFF"
plt.rcParams["axes.facecolor"] = "#FFFFFF"
plt.rcParams["axes.edgecolor"] = "#334155"
plt.rcParams["axes.linewidth"] = 0.9

BLUE = "#2563EB"
BLUE_LIGHT = "#60A5FA"
TEAL = "#0D9488"
SLATE = "#94A3B8"
SLATE_DARK = "#64748B"
AMBER = "#F59E0B"
CORAL = "#EF4444"


def style_ax(ax, ylabel, title):
    ax.set_title(title, fontsize=13, fontweight="bold", color="#0F172A", pad=14)
    ax.set_ylabel(ylabel, fontsize=10.5, color="#334155", fontweight="bold")
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.spines["left"].set_color("#CBD5E1")
    ax.spines["bottom"].set_color("#94A3B8")
    ax.yaxis.grid(True, linestyle="--", linewidth=0.7, alpha=0.65, color="#CBD5E1")
    ax.set_axisbelow(True)
    ax.tick_params(axis="x", colors="#1E293B", labelsize=9.5)
    ax.tick_params(axis="y", colors="#475569", labelsize=9.5)


def build_snapshot_chart():
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.6, 5.0), dpi=240)
    fig.suptitle(
        "网页快照基准对比（控制变量 · 3 轮中位数 · 越低越好）",
        fontsize=14.5,
        fontweight="bold",
        color="#0F172A",
        y=0.98,
    )

    # --- Left: Grouped bar chart for snapshot latency (Light vs Heavy page) ---
    tools = ["Tabbeam 1.4.0", "ego lite 2.3.1", "Kimi WebBridge\n2.0.41"]
    light_ms = [7.8, 61.4, 46.7]
    heavy_ms = [18.1, 44.2, 87.3]

    x = np.arange(len(tools))
    w = 0.34
    b1 = ax1.bar(x - w / 2, light_ms, width=w, label="30 卡片轻页", color=[BLUE_LIGHT, "#CBD5E1", "#CBD5E1"], edgecolor="#FFFFFF", linewidth=0.8)
    b2 = ax1.bar(x + w / 2, heavy_ms, width=w, label="256 KB GitHub 大页", color=[BLUE, SLATE_DARK, SLATE_DARK], edgecolor="#FFFFFF", linewidth=0.8)

    style_ax(ax1, "耗时 (ms)", "单次 snapshot 延迟对比")
    ax1.set_xticks(x)
    ax1.set_xticklabels(tools)
    ax1.set_ylim(0, 105)

    for bars in (b1, b2):
        for idx, bar in enumerate(bars):
            h = bar.get_height()
            ax1.text(
                bar.get_x() + bar.get_width() / 2,
                h + 2.0,
                f"{h:.1f}",
                ha="center",
                va="bottom",
                fontsize=9.5,
                fontweight="bold" if idx == 0 else "normal",
                color=BLUE if idx == 0 else "#334155",
            )

    # Custom clean legend
    from matplotlib.patches import Patch
    ax1.legend(
        handles=[
            Patch(facecolor=BLUE_LIGHT, label="30 卡片轻页 (Tabbeam 蓝 / 竞品浅灰)"),
            Patch(facecolor=BLUE, label="256 KB GitHub 大页 (Tabbeam 深蓝 / 竞品深灰)"),
        ],
        frameon=True,
        facecolor="#F8FAFC",
        edgecolor="#E2E8F0",
        fontsize=8.5,
        loc="upper left",
    )

    # --- Right: Vertical bar chart for 256 KB snapshot payload size ---
    p_tools = ["Tabbeam\n1.4.0", "ego lite\n2.3.1", "Chrome DevTools\nMCP", "Kimi WebBridge\n2.0.41"]
    sizes_kb = [7.80, 11.51, 16.78, 32.92]
    ratios = ["1.0x", "1.48x", "2.15x", "4.22x"]
    colors2 = [BLUE, SLATE, SLATE, SLATE_DARK]

    x2 = np.arange(len(p_tools))
    bars2 = ax2.bar(x2, sizes_kb, width=0.52, color=colors2, edgecolor="#FFFFFF", linewidth=0.8)

    style_ax(ax2, "返回体积 (KB)", "256 KB 大页 snapshot 载荷（直接决定 Token 成本）")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(p_tools)
    ax2.set_ylim(0, 39)

    for idx, (bar, ratio) in enumerate(zip(bars2, ratios)):
        h = bar.get_height()
        ax2.text(
            bar.get_x() + bar.get_width() / 2,
            h + 0.8,
            f"{h:.1f} KB\n({ratio})",
            ha="center",
            va="bottom",
            fontsize=9.2,
            fontweight="bold" if idx == 0 else "normal",
            color=BLUE if idx == 0 else "#334155",
        )

    fig.text(
        0.5,
        0.015,
        "测试环境：macOS arm64 · 本地 127.0.0.1 静态托管同一份 HTML · 零公网与登录态差异 · 3 轮中位数",
        ha="center",
        fontsize=8.5,
        color="#64748B",
    )
    plt.tight_layout(rect=[0, 0.045, 1, 0.93])
    out = os.path.join(OUT_DIR, "benchmark-snapshot.png")
    fig.savefig(out, dpi=240)
    plt.close(fig)
    print(f"Saved {out} ({os.path.getsize(out)} bytes)")


def build_flow_memory_chart():
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.6, 5.0), dpi=240, gridspec_kw={"width_ratios": [1.35, 1]})
    fig.suptitle(
        "完整交互耗时与后台常驻内存对比（越低越好）",
        fontsize=14.5,
        fontweight="bold",
        color="#0F172A",
        y=0.98,
    )

    # --- Left: End-to-end flow time ---
    labels = [
        "Tabbeam\nbatch 5步\n(1次调用)",
        "Tabbeam\nbatch 6步\n(含快照)",
        "Kimi\nWebBridge\n(6次调用)",
        "Tabbeam\n逐条 6步\n(6次调用)",
        "ego lite\n2.3.1\n(1次脚本)",
    ]
    times = [509.1, 512.3, 586.7, 607.7, 1934.0]
    colors1 = [BLUE, BLUE, SLATE, BLUE_LIGHT, SLATE_DARK]

    x1 = np.arange(len(labels))
    bars1 = ax1.bar(x1, times, width=0.55, color=colors1, edgecolor="#FFFFFF", linewidth=0.8)
    style_ax(ax1, "总耗时 (ms)", "30 卡片交互全流程耗时")
    ax1.set_xticks(x1)
    ax1.set_xticklabels(labels, fontsize=8.8)
    ax1.set_ylim(0, 2250)

    for idx, bar in enumerate(bars1):
        h = bar.get_height()
        extra = "\n(慢 3.8x)" if idx == 4 else ""
        ax1.text(
            bar.get_x() + bar.get_width() / 2,
            h + 35,
            f"{h:.0f} ms{extra}",
            ha="center",
            va="bottom",
            fontsize=9.2,
            fontweight="bold" if idx in (0, 1) else "normal",
            color=BLUE if idx in (0, 1) else "#334155",
        )

    # --- Right: Extra Resident Memory (RSS) ---
    m_labels = ["Tabbeam 1.4.0\n(仅 1 个 Node 进程\n复用现有 Chrome)", "ego lite 2.3.1\n(19 个独立 Chromium\n浏览器进程)"]
    m_vals = [49.0, 1142.8]
    x2 = np.arange(len(m_labels))
    bars2 = ax2.bar(x2, m_vals, width=0.45, color=[BLUE, CORAL], edgecolor="#FFFFFF", linewidth=0.8)

    style_ax(ax2, "额外内存占用 (MB RSS)", "后台常驻额外内存对比")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(m_labels, fontsize=9.2)
    ax2.set_ylim(0, 1340)

    ax2.text(bars2[0].get_x() + bars2[0].get_width() / 2, 49 + 28, "49 MB\n(1.0x)", ha="center", va="bottom", fontsize=10, fontweight="bold", color=BLUE)
    ax2.text(bars2[1].get_x() + bars2[1].get_width() / 2, 1142.8 + 28, "1,143 MB\n(23.3x)", ha="center", va="bottom", fontsize=10, fontweight="bold", color=CORAL)

    # Draw clean annotation pointing above the "49 MB (1.0x)" label (never crossing text)
    ax2.annotate(
        "节省 95.7% 额外内存",
        xy=(0.04, 265),
        xytext=(0.14, 760),
        arrowprops=dict(arrowstyle="->", color=BLUE, lw=1.4, connectionstyle="arc3,rad=0.14"),
        fontsize=9.5,
        fontweight="bold",
        color=BLUE,
        bbox=dict(boxstyle="round,pad=0.35", facecolor="#EFF6FF", edgecolor="#BFDBFE"),
    )

    fig.text(
        0.5,
        0.015,
        "注：fill + click 单步交互延迟 Tabbeam 14.8 ms vs Kimi 16.6 ms vs ego lite 727.7 ms；ego lite 运行在自带独立 Chromium App 中",
        ha="center",
        fontsize=8.5,
        color="#64748B",
    )
    plt.tight_layout(rect=[0, 0.045, 1, 0.93])
    out = os.path.join(OUT_DIR, "benchmark-flow-memory.png")
    fig.savefig(out, dpi=240)
    plt.close(fig)
    print(f"Saved {out} ({os.path.getsize(out)} bytes)")


if __name__ == "__main__":
    build_snapshot_chart()
    build_flow_memory_chart()
