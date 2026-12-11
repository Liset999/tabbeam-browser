#!/usr/bin/env python3
"""Generate a unified 2x2 publication-style matplotlib benchmark figure (5 tools).

Run with uv (no global install needed):
    uv run --with matplotlib --with numpy python3 scripts/generate_charts.py
"""
import os
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Rectangle

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "docs", "assets")
os.makedirs(OUT_DIR, exist_ok=True)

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

BLUE = "#1D5BF5"
GRAY = "#CBD5E1"
GRAY_DARK = "#64748B"
TEXT_DARK = "#0F172A"
TEXT_MUTED = "#475569"
GRID_COLOR = "#E2E8F0"


def style_ax(ax, title, ylabel, direction_hint, xlabel=None, hint_loc="left"):
    ax.set_title(title, fontsize=12.5, fontweight="bold", color=TEXT_DARK, loc="left", pad=12)
    ax.set_ylabel(ylabel, fontsize=10, color=TEXT_MUTED, fontweight="bold")
    if xlabel:
        ax.set_xlabel(xlabel, fontsize=10, color=TEXT_MUTED, fontweight="bold")
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.spines["left"].set_color("#CBD5E1")
    ax.spines["bottom"].set_color("#94A3B8")
    ax.yaxis.grid(True, linestyle="--", linewidth=0.75, alpha=0.7, color=GRID_COLOR)
    ax.set_axisbelow(True)
    ax.tick_params(axis="x", colors="#1E293B", labelsize=8.8)
    ax.tick_params(axis="y", colors="#475569", labelsize=9.0)
    hx, ha = (0.02, "left") if hint_loc == "left" else (0.98, "right")
    ax.text(
        hx,
        0.96,
        direction_hint,
        transform=ax.transAxes,
        ha=ha,
        va="top",
        fontsize=9.0,
        fontweight="bold",
        color=BLUE,
        bbox=dict(boxstyle="round,pad=0.3", facecolor="#EFF6FF", edgecolor="#BFDBFE", linewidth=0.9),
    )


def build_overview():
    fig, axes = plt.subplots(2, 2, figsize=(13.6, 9.0), dpi=240)
    (ax_pareto, ax_light), (ax_inter, ax_mem) = axes

    fig.suptitle(
        "Tabbeam Browser 1.4.0 vs 4 款主流浏览器自动化方案（控制变量基准）",
        fontsize=15.5,
        fontweight="bold",
        color=TEXT_DARK,
        y=0.978,
    )
    fig.text(
        0.5,
        0.930,
        "macOS arm64 · 同一份本地 127.0.0.1 静态 HTML（零公网/登录态差异）· 连续 3 轮中位数 · 蓝色为 Tabbeam，灰色为竞品",
        ha="center",
        fontsize=9.5,
        color=TEXT_MUTED,
    )

    # ------------------------------------------------------------------
    # 1. Top-Left: Pareto Scatter (256 KB Page: Latency vs Payload Size)
    # ------------------------------------------------------------------
    style_ax(
        ax_pareto,
        "① 大页快照效率：速度 × Token 体积 (256 KB 页面)",
        "单次 snapshot 载荷 (KB)",
        "↙ 越靠左下角越好（更快 + 更省 Token）",
        xlabel="单次 snapshot 耗时 (ms)",
        hint_loc="right",
    )
    ax_pareto.xaxis.grid(True, linestyle="--", linewidth=0.75, alpha=0.7, color=GRID_COLOR)
    ax_pareto.set_xlim(0, 108)
    ax_pareto.set_ylim(0, 44)

    # Shaded optimal lower-left quadrant
    ax_pareto.add_patch(
        Rectangle((0, 0), 28, 12, facecolor="#EFF6FF", edgecolor="#93C5FD", linestyle=":", linewidth=1.0, alpha=0.65, zorder=1)
    )

    pts = [
        ("Tabbeam 1.4.0\n18.1 ms · 7.8 KB (1.0x)", 18.1, 7.80, BLUE, 155, (3.0, 20.5), "left", True),
        ("ego lite 2.3.1\n44.2 ms · 11.5 KB (1.48x)", 44.2, 11.51, GRAY_DARK, 95, (44.2, 1.8), "center", True),
        ("Chrome DevTools MCP\n53.3 ms · 19.1 KB (2.45x)", 53.3, 19.11, GRAY_DARK, 95, (61.5, 13.5), "left", True),
        ("agent-browser CLI\n43.9 ms · 23.9 KB (3.06x)", 43.9, 23.90, GRAY_DARK, 95, (25.0, 31.8), "center", True),
        ("Kimi WebBridge 2.0.41\n87.3 ms · 32.9 KB (4.22x)", 87.3, 32.92, GRAY_DARK, 95, (105.0, 24.5), "right", True),
    ]
    for label, px, py, col, sz, text_xy, ha, use_arrow in pts:
        ax_pareto.scatter([px], [py], s=sz, color=col, edgecolors="#FFFFFF", linewidths=1.5, zorder=4)
        ax_pareto.annotate(
            label,
            xy=(px, py),
            xytext=text_xy,
            textcoords="data",
            ha=ha,
            va="bottom",
            fontsize=8.2,
            fontweight="bold" if col == BLUE else "normal",
            color=BLUE if col == BLUE else "#334155",
            arrowprops=dict(arrowstyle="-", color=BLUE if col == BLUE else "#94A3B8", lw=0.9, alpha=0.8) if use_arrow else None,
            zorder=5,
        )

    # ------------------------------------------------------------------
    # 2. Top-Right: Light Page Snapshot Latency (5 tools, sorted)
    # ------------------------------------------------------------------
    l_tools = ["Tabbeam\n1.4.0", "agent-browser\nCLI", "Chrome\nDevTools MCP", "Kimi\nWebBridge", "ego lite\n2.3.1"]
    l_ms = [7.8, 16.2, 16.3, 46.7, 61.4]
    l_ratios = ["1.0x", "2.1x", "2.1x", "6.0x", "7.9x"]
    x_l = np.arange(len(l_tools))
    bars_l = ax_light.bar(x_l, l_ms, width=0.52, color=[BLUE, GRAY, GRAY, GRAY, GRAY], edgecolor="#64748B", linewidth=0.6)
    bars_l[0].set_edgecolor(BLUE)

    style_ax(ax_light, "② 轻页快照延迟 (30 卡片交互页)", "耗时 (ms)", "↓ 越低越好", hint_loc="left")
    ax_light.set_xticks(x_l)
    ax_light.set_xticklabels(l_tools)
    ax_light.set_ylim(0, 78)

    for idx, (b, r) in enumerate(zip(bars_l, l_ratios)):
        h = b.get_height()
        ax_light.text(
            b.get_x() + b.get_width() / 2,
            h + 1.6,
            f"{h:.1f} ms\n({r})",
            ha="center",
            va="bottom",
            fontsize=8.6,
            fontweight="bold" if idx == 0 else "normal",
            color=BLUE if idx == 0 else "#334155",
        )

    # ------------------------------------------------------------------
    # 3. Bottom-Left: fill + click Interaction Latency (5 tools, sorted)
    # ------------------------------------------------------------------
    i_tools = ["Tabbeam\n1.4.0", "Kimi\nWebBridge", "agent-browser\nCLI", "Chrome\nDevTools MCP", "ego lite\n2.3.1"]
    i_ms = [14.8, 16.6, 36.0, 501.9, 727.7]
    i_ratios = ["1.0x", "1.1x", "2.4x", "33.9x", "49.2x"]
    x_i = np.arange(len(i_tools))
    bars_i = ax_inter.bar(x_i, i_ms, width=0.52, color=[BLUE, GRAY, GRAY, GRAY, GRAY], edgecolor="#64748B", linewidth=0.6)
    bars_i[0].set_edgecolor(BLUE)

    style_ax(ax_inter, "③ 表单交互延迟 (fill + click 同口径)", "耗时 (ms)", "↓ 越低越好", hint_loc="left")
    ax_inter.set_xticks(x_i)
    ax_inter.set_xticklabels(i_tools)
    ax_inter.set_ylim(0, 880)

    for idx, (b, r) in enumerate(zip(bars_i, i_ratios)):
        h = b.get_height()
        ax_inter.text(
            b.get_x() + b.get_width() / 2,
            h + 18,
            f"{h:.1f} ms\n({r})",
            ha="center",
            va="bottom",
            fontsize=8.6,
            fontweight="bold" if idx == 0 else "normal",
            color=BLUE if idx == 0 else "#334155",
        )

    # ------------------------------------------------------------------
    # 4. Bottom-Right: Extra Resident Memory (RSS, 4 tools, sorted)
    # ------------------------------------------------------------------
    m_labels = [
        "Tabbeam 1.4.0\n(1 进程 · 复用Chrome)",
        "Chrome DevTools\nMCP (8 进程 · 隔离)",
        "ego lite 2.3.1\n(19 进程 · 独立App)",
        "agent-browser CLI\n(13 进程 · 独立壳)",
    ]
    m_mb = [49.0, 701.3, 1142.8, 1344.1]
    m_ratios = ["1.0x", "14.3x", "23.3x", "27.4x"]
    x_m = np.arange(len(m_labels))
    bars_m = ax_mem.bar(x_m, m_mb, width=0.48, color=[BLUE, GRAY, GRAY, GRAY], edgecolor="#64748B", linewidth=0.6)
    bars_m[0].set_edgecolor(BLUE)

    style_ax(ax_mem, "④ 后台常驻额外内存占用 (RSS)", "额外内存 (MB)", "↓ 越低越好", hint_loc="left")
    ax_mem.set_xticks(x_m)
    ax_mem.set_xticklabels(m_labels, fontsize=8.3)
    ax_mem.set_ylim(0, 1620)

    for idx, (b, r) in enumerate(zip(bars_m, m_ratios)):
        h = b.get_height()
        ax_mem.text(
            b.get_x() + b.get_width() / 2,
            h + 30,
            f"{h:,.0f} MB\n({r})",
            ha="center",
            va="bottom",
            fontsize=8.8,
            fontweight="bold" if idx == 0 else "normal",
            color=BLUE if idx == 0 else "#334155",
        )

    fig.text(
        0.5,
        0.012,
        "注：Tabbeam 与 Kimi 复用现有 Chrome Profile；Chrome DevTools MCP（隔离无头）、ego lite（独立 App）、agent-browser（独立无头）各自启动独立浏览器进程树。",
        ha="center",
        fontsize=8.5,
        color="#64748B",
    )

    plt.tight_layout(rect=[0.01, 0.035, 0.99, 0.915], h_pad=2.5, w_pad=2.2)
    out = os.path.join(OUT_DIR, "benchmark-overview.png")
    fig.savefig(out, dpi=240)
    plt.close(fig)
    print(f"Saved {out} ({os.path.getsize(out)} bytes)")


if __name__ == "__main__":
    build_overview()
