#!/usr/bin/env python3
"""Generate a unified 2x2 publication-style matplotlib benchmark figure for Tabbeam Browser.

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
BLUE_MID = "#60A5FA"
GRAY = "#CBD5E1"
GRAY_DARK = "#94A3B8"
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
    ax.tick_params(axis="x", colors="#1E293B", labelsize=9.2)
    ax.tick_params(axis="y", colors="#475569", labelsize=9.2)
    hx, ha = (0.02, "left") if hint_loc == "left" else (0.98, "right")
    ax.text(
        hx,
        0.96,
        direction_hint,
        transform=ax.transAxes,
        ha=ha,
        va="top",
        fontsize=9.2,
        fontweight="bold",
        color=BLUE,
        bbox=dict(boxstyle="round,pad=0.3", facecolor="#EFF6FF", edgecolor="#BFDBFE", linewidth=0.9),
    )


def build_overview():
    fig, axes = plt.subplots(2, 2, figsize=(13.2, 8.8), dpi=240)
    (ax_pareto, ax_light), (ax_flow, ax_mem) = axes

    fig.suptitle(
        "Tabbeam Browser 1.4.0 多维度控制变量基准对比",
        fontsize=16,
        fontweight="bold",
        color=TEXT_DARK,
        y=0.978,
    )
    fig.text(
        0.5,
        0.928,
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

    # Shaded optimal lower-left quadrant hint
    ax_pareto.add_patch(
        Rectangle((0, 0), 30, 13, facecolor="#EFF6FF", edgecolor="#93C5FD", linestyle=":", linewidth=1.0, alpha=0.65, zorder=1)
    )

    pts = [
        ("Tabbeam 1.4.0\n18.1 ms · 7.8 KB (~1.9k tok)", 18.1, 7.80, BLUE, 150, (3, 21.5), "left", True),
        ("ego lite 2.3.1\n44.2 ms · 11.5 KB (1.48x)", 44.2, 11.51, GRAY_DARK, 100, (44.2, 2.2), "center", False),
        ("Kimi WebBridge 2.0.41\n87.3 ms · 32.9 KB (4.22x)", 87.3, 32.92, GRAY_DARK, 100, (82.0, 25.5), "right", False),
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
            fontsize=8.6,
            fontweight="bold" if col == BLUE else "normal",
            color=BLUE if col == BLUE else "#334155",
            arrowprops=dict(arrowstyle="-", color=BLUE, lw=1.0, alpha=0.7) if use_arrow else None,
            zorder=5,
        )

    # Reference horizontal line for Chrome DevTools MCP payload
    ax_pareto.axhline(16.78, color="#94A3B8", linestyle="-.", linewidth=1.0, alpha=0.8, zorder=2)
    ax_pareto.text(105, 17.6, "Chrome DevTools MCP 体积基线: 16.8 KB (2.15x)", ha="right", va="bottom", fontsize=8.2, color="#64748B")

    # ------------------------------------------------------------------
    # 2. Top-Right: Light Page Snapshot Latency (Sorted Best -> Worst)
    # ------------------------------------------------------------------
    l_tools = ["Tabbeam\n1.4.0", "Kimi WebBridge\n2.0.41", "ego lite\n2.3.1"]
    l_ms = [7.8, 46.7, 61.4]
    l_ratios = ["1.0x", "6.0x", "7.9x"]
    x_l = np.arange(len(l_tools))
    bars_l = ax_light.bar(x_l, l_ms, width=0.46, color=[BLUE, GRAY, GRAY], edgecolor="#64748B", linewidth=0.6)
    bars_l[0].set_edgecolor(BLUE)

    style_ax(ax_light, "② 轻页快照延迟 (30 卡片交互页)", "耗时 (ms)", "↓ 越低越好")
    ax_light.set_xticks(x_l)
    ax_light.set_xticklabels(l_tools)
    ax_light.set_ylim(0, 78)

    for idx, (b, r) in enumerate(zip(bars_l, l_ratios)):
        h = b.get_height()
        ax_light.text(
            b.get_x() + b.get_width() / 2,
            h + 1.8,
            f"{h:.1f} ms\n({r})",
            ha="center",
            va="bottom",
            fontsize=9.3,
            fontweight="bold" if idx == 0 else "normal",
            color=BLUE if idx == 0 else "#334155",
        )

    # ------------------------------------------------------------------
    # 3. Bottom-Left: Full 30-Card Flow Time (Sorted Best -> Worst)
    # ------------------------------------------------------------------
    f_labels = [
        "Tabbeam\nbatch 5步\n(复放)",
        "Tabbeam\nbatch 6步\n(含快照)",
        "Kimi\n6步逐条",
        "Tabbeam\n6步逐条",
        "ego lite\n6步 JS",
    ]
    f_ms = [509.1, 512.3, 586.7, 607.7, 1934.0]
    f_colors = [BLUE, BLUE, GRAY, BLUE_MID, GRAY]
    x_f = np.arange(len(f_labels))
    bars_f = ax_flow.bar(x_f, f_ms, width=0.52, color=f_colors, edgecolor="#64748B", linewidth=0.6)
    bars_f[0].set_edgecolor(BLUE)
    bars_f[1].set_edgecolor(BLUE)
    bars_f[3].set_edgecolor(BLUE_MID)

    style_ax(ax_flow, "③ 交互全流程总耗时 (开页→交互→读结果→清场)", "总耗时 (ms)", "↓ 越低越好")
    ax_flow.set_xticks(x_f)
    ax_flow.set_xticklabels(f_labels, fontsize=8.7)
    ax_flow.set_ylim(0, 2320)

    for idx, b in enumerate(bars_f):
        h = b.get_height()
        tag = "\n(3.8x)" if idx == 4 else ""
        ax_flow.text(
            b.get_x() + b.get_width() / 2,
            h + 40,
            f"{h:.0f} ms{tag}",
            ha="center",
            va="bottom",
            fontsize=9.0,
            fontweight="bold" if idx in (0, 1) else "normal",
            color=BLUE if idx in (0, 1) else "#334155",
        )

    # ------------------------------------------------------------------
    # 4. Bottom-Right: Extra Resident Memory (RSS)
    # ------------------------------------------------------------------
    m_labels = ["Tabbeam 1.4.0\n(1 个 Node 进程\n直接复用现有 Chrome)", "ego lite 2.3.1\n(19 个独立 Chromium\n浏览器进程)"]
    m_mb = [49.0, 1142.8]
    x_m = np.arange(len(m_labels))
    bars_m = ax_mem.bar(x_m, m_mb, width=0.40, color=[BLUE, GRAY], edgecolor="#64748B", linewidth=0.6)
    bars_m[0].set_edgecolor(BLUE)

    style_ax(ax_mem, "④ 后台常驻额外内存占用 (RSS)", "额外内存 (MB)", "↓ 越低越好")
    ax_mem.set_xticks(x_m)
    ax_mem.set_xticklabels(m_labels, fontsize=9.2)
    ax_mem.set_ylim(0, 1420)

    ax_mem.text(bars_m[0].get_x() + bars_m[0].get_width() / 2, 49 + 30, "49 MB\n(1.0x · 省 95.7%)", ha="center", va="bottom", fontsize=9.5, fontweight="bold", color=BLUE)
    ax_mem.text(bars_m[1].get_x() + bars_m[1].get_width() / 2, 1142.8 + 30, "1,143 MB\n(23.3x)", ha="center", va="bottom", fontsize=9.5, color="#334155")

    fig.text(
        0.5,
        0.012,
        "注：ego lite 运行在自带独立 Chromium App 中，其余工具运行在 Chrome Profile；fill + click 单步延迟 Tabbeam 14.8 ms vs Kimi 16.6 ms vs ego lite 727.7 ms。",
        ha="center",
        fontsize=8.6,
        color="#64748B",
    )

    plt.tight_layout(rect=[0.01, 0.035, 0.99, 0.915], h_pad=2.4, w_pad=2.2)
    out = os.path.join(OUT_DIR, "benchmark-overview.png")
    fig.savefig(out, dpi=240)
    plt.close(fig)
    print(f"Saved {out} ({os.path.getsize(out)} bytes)")


if __name__ == "__main__":
    build_overview()
