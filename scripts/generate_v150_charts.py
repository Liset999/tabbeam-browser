#!/usr/bin/env python3
"""Generate Tabbeam Browser v1.5.0 dark editorial 2x2 benchmark & overview figures (ZH + EN).

Run with uv (no global install needed):
    uv run --with matplotlib --with numpy python3 scripts/generate_v150_charts.py
"""
import os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import FancyBboxPatch
import numpy as np

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def rel(*parts):
    return os.path.join(ROOT, *parts)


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

BG = "#0B0C0F"
PANEL = "#15161B"
CARD = "#1B1D25"
BORDER = "#2A2E3B"
BLUE = "#3D7BFF"
BLUE_SOFT = "#60A5FA"
EMERALD = "#10B981"
AMBER = "#F59E0B"
GRAY_BAR = "#4A505E"
GRAY_BAR_ALT = "#636A7A"
TEXT = "#F4F4F5"
TEXT_SOFT = "#D4D4D8"
TEXT_MUTED = "#9499A6"
GRID = "#262830"
AXIS = "#6B6F7A"

plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["figure.facecolor"] = BG
plt.rcParams["axes.facecolor"] = PANEL
plt.rcParams["text.color"] = TEXT


def style_ax(ax, title, subtitle=""):
    ax.set_facecolor(PANEL)
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)
    for sp in ("left", "bottom"):
        ax.spines[sp].set_color(AXIS)
        ax.spines[sp].set_linewidth(0.8)
    ax.tick_params(colors=TEXT_SOFT, labelsize=9.5, length=3)
    ax.grid(True, color=GRID, linewidth=0.65, alpha=0.85, zorder=0)
    ax.set_axisbelow(True)
    ax.text(
        0.0, 1.11, title,
        transform=ax.transAxes, fontsize=12.5, fontweight="bold",
        color=TEXT, va="bottom", ha="left",
    )
    if subtitle:
        ax.text(
            0.0, 1.03, subtitle,
            transform=ax.transAxes, fontsize=9.2,
            color=TEXT_MUTED, va="bottom", ha="left",
        )


def pill(ax, text, x, y, bg="#1E293B", fg=BLUE_SOFT, edge=BLUE, ha="right", fontsize=8.8):
    ax.text(
        x, y, text,
        transform=ax.transAxes,
        fontsize=fontsize, fontweight="bold", color=fg,
        ha=ha, va="top",
        bbox=dict(boxstyle="round,pad=0.35,rounding_size=0.25", facecolor=bg, edgecolor=edge, linewidth=0.9),
        zorder=10,
    )


def render_ablation(lang="zh"):
    is_zh = lang == "zh"
    fig, axes = plt.subplots(2, 2, figsize=(16.5, 9.8), dpi=220)
    fig.patch.set_facecolor(BG)
    fig.subplots_adjust(left=0.175, right=0.96, top=0.84, bottom=0.12, wspace=0.30, hspace=0.44)

    main_title = (
        "Tabbeam Browser v1.5.0 — 17 关 AI 基准与组合栈消融实测"
        if is_zh
        else "Tabbeam Browser v1.5.0 — 17-Level AI Benchmark & Combined-Stack Ablation"
    )
    main_sub = (
        "模型: DeepSeek-V4.1-Flash-1017 · 6 轮交错对照 A1→B1→B2→A2→A3→B3 · 9/9 晋级门槛全过 · 0 泄漏"
        if is_zh
        else "Model: DeepSeek-V4.1-Flash-1017 · 6-round interleaved A/B (A1→B1→B2→A2→A3→B3) · 9/9 gates passed · 0 leaks"
    )
    fig.text(0.04, 0.945, main_title, fontsize=17.5, fontweight="bold", color=TEXT)
    fig.text(0.04, 0.912, main_sub, fontsize=10.5, color=TEXT_MUTED)

    # ── Panel A: 17-Level AI Total Tokens Comparison (Lower is Better) ──
    ax = axes[0, 0]
    style_ax(
        ax,
        "A. 17 关 AI 总 Token 消耗（越低越好）" if is_zh else "A. 17-Level AI Total Tokens (Lower is Better)",
        "同等 17 关挑战，唯一连续 100% 全通且 Token 最低" if is_zh else "Same 17-level challenge; lowest tokens with 100% pass",
    )
    labels_a = [
        "Chrome DevTools MCP (16/17)",
        "Browser MCP (16/17)",
        "Playwright (16/17)",
        "ego-browser (16/17)",
        ("Tabbeam v1.5.0 3轮均值 (17/17)" if is_zh else "Tabbeam v1.5.0 3-run Avg (17/17)"),
        ("Tabbeam v1.5.0 最佳 B1 (17/17)" if is_zh else "Tabbeam v1.5.0 Best B1 (17/17)"),
    ]
    vals_a = [512.4, 424.3, 414.3, 312.7, 291.0, 266.2]
    colors_a = [GRAY_BAR, GRAY_BAR, GRAY_BAR, GRAY_BAR_ALT, BLUE, BLUE_SOFT]
    y_pos = np.arange(len(labels_a))
    bars = ax.barh(y_pos, vals_a, height=0.60, color=colors_a, zorder=3)
    ax.set_yticks(y_pos)
    ax.set_yticklabels(labels_a, fontsize=9.0, color=TEXT_SOFT)
    ax.invert_yaxis()
    ax.set_xlim(0, 625)
    ax.set_xlabel("Total Tokens (k)" if not is_zh else "总 Token 消耗 (k)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="y", visible=False)
    for bar, v, idx in zip(bars, vals_a, range(len(vals_a))):
        weight = "bold" if idx >= 4 else "normal"
        col = TEXT if idx >= 4 else TEXT_SOFT
        ax.text(v + 8, bar.get_y() + bar.get_height() / 2, f"{v:.1f}k", va="center", ha="left", fontsize=9.2, fontweight=weight, color=col)
    ax.text(
        0.98, 0.08,
        ("唯一连续 3 轮 17/17 全通 · 最低 Token" if is_zh else "Only 17/17 (3/3 runs) · Lowest Tokens"),
        transform=ax.transAxes,
        fontsize=8.6, fontweight="bold", color=BLUE_SOFT,
        ha="right", va="bottom",
        bbox=dict(boxstyle="round,pad=0.35,rounding_size=0.25", facecolor="#0F2547", edgecolor=BLUE, linewidth=0.9),
        zorder=10,
    )

    # ── Panel B: Combined-Stack 6-Round A/B Summary (Arm A vs Arm B) ──
    ax = axes[0, 1]
    style_ax(
        ax,
        "B. 6 轮交错组合栈 A/B 总览（B 相对 A 降幅）" if is_zh else "B. 6-Round Combined-Stack A/B (Arm B vs Arm A)",
        "Arm A 关闭优化 (50/51 关次) vs Arm B v1.5.0 默认栈 (17/17×3轮)" if is_zh else "Arm A opt-in off (50/51) vs Arm B v1.5.0 default (17/17 × 3 runs)",
    )
    metrics_b = [
        ("总 Tokens" if is_zh else "Total Tokens"),
        ("总轮数" if is_zh else "Total Turns"),
        ("p95 耗时" if is_zh else "p95 Latency"),
        ("首屏分离轮" if is_zh else "Separate Obs"),
    ]
    a_norm = [100.0, 100.0, 100.0, 100.0]
    b_norm = [65.68, 62.57, 75.49, 0.0]
    a_raw = ["1,329.2k", "334", "40.6s", "22"]
    b_raw = ["873.0k (-34.3%)", "209 (-37.4%)", "30.6s (-24.5%)", "0 (-100%)"]

    y_b = np.arange(len(metrics_b))
    h = 0.34
    ax.barh(y_b - h / 2, a_norm, height=h, color=GRAY_BAR, label=("Arm A (关闭)" if is_zh else "Arm A (Off)"), zorder=3)
    ax.barh(y_b + h / 2, [max(v, 2.5) if v == 0 else v for v in b_norm], height=h, color=[BLUE, BLUE, BLUE, EMERALD], label=("Arm B (v1.5.0 默认)" if is_zh else "Arm B (v1.5.0)"), zorder=3)
    ax.set_yticks(y_b)
    ax.set_yticklabels(metrics_b, fontsize=9.5, color=TEXT_SOFT)
    ax.invert_yaxis()
    ax.set_xlim(0, 168)
    ax.set_xlabel("Relative to Arm A (%)" if not is_zh else "相对 Arm A 比例 (%)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="y", visible=False)
    for i in range(len(metrics_b)):
        ax.text(a_norm[i] + 2.5, y_b[i] - h / 2, a_raw[i], va="center", ha="left", fontsize=8.8, color=TEXT_MUTED)
        x_b = (max(b_norm[i], 2.5) if b_norm[i] == 0 else b_norm[i]) + 2.5
        c_b = EMERALD if i == 3 else TEXT
        ax.text(x_b, y_b[i] + h / 2, b_raw[i], va="center", ha="left", fontsize=8.9, fontweight="bold", color=c_b)
    ax.legend(loc="lower right", frameon=True, facecolor=CARD, edgecolor=BORDER, fontsize=8.5, labelcolor=TEXT_SOFT)

    # ── Panel C: Per-Round Interleaved Stability ──
    ax = axes[1, 0]
    style_ax(
        ax,
        "C. 逐轮交错稳定性（每对 B 全面领先 A）" if is_zh else "C. Per-Round Interleaved Stability (B Beats A Every Pair)",
        "含默认无参烟雾验收 c54677e（67 轮历史新低，17/17）" if is_zh else "Includes zero-flag default smoke c54677e (67 turns record, 17/17)",
    )
    groups = ["Pair 1\n(A1 / B1)", "Pair 2\n(A2* / B2)", "Pair 3\n(A3 / B3)", ("默认烟雾\nSmoke" if is_zh else "Default\nSmoke")]
    a_runs = [499.7, 418.0, 411.6, 0]
    b_runs = [266.2, 309.3, 297.5, 302.0]
    a_turns = ["117t", "109t*", "108t", ""]
    b_turns = ["68t", "71t", "70t", "67t"]
    x_c = np.arange(len(groups))
    w = 0.34
    bars_a = ax.bar(x_c[:3] - w / 2, a_runs[:3], width=w, color=GRAY_BAR, label=("Arm A (关闭)" if is_zh else "Arm A"), zorder=3)
    bars_b = ax.bar(x_c[:3] + w / 2, b_runs[:3], width=w, color=BLUE, label=("Arm B (v1.5.0)" if is_zh else "Arm B (v1.5.0)"), zorder=3)
    bar_s = ax.bar([x_c[3]], [b_runs[3]], width=0.42, color=EMERALD, label=("默认零参烟雾" if is_zh else "Default Smoke"), zorder=3)

    ax.set_xticks(x_c)
    ax.set_xticklabels(groups, fontsize=9.2, color=TEXT_SOFT)
    ax.set_ylim(0, 680)
    ax.set_ylabel("Tokens (k)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="x", visible=False)
    for bar, v, t in zip(bars_a, a_runs[:3], a_turns[:3]):
        ax.text(bar.get_x() + bar.get_width() / 2, v + 12, f"{v:.1f}k\n{t}", ha="center", va="bottom", fontsize=8.3, color=TEXT_MUTED)
    for bar, v, t in zip(bars_b, b_runs[:3], b_turns[:3]):
        ax.text(bar.get_x() + bar.get_width() / 2, v + 12, f"{v:.1f}k\n{t}", ha="center", va="bottom", fontsize=8.5, fontweight="bold", color=TEXT)
    ax.text(bar_s[0].get_x() + bar_s[0].get_width() / 2, b_runs[3] + 12, f"{b_runs[3]:.1f}k\n{b_turns[3]}", ha="center", va="bottom", fontsize=8.5, fontweight="bold", color=EMERALD)
    ax.legend(loc="upper right", frameon=True, facecolor=CARD, edgecolor=BORDER, fontsize=8.2, labelcolor=TEXT_SOFT)
    ax.text(0.02, 0.96, "*A2: 16/17 (L2 max_turns)" if not is_zh else "*A2: 16/17（L2 轮次耗尽）", transform=ax.transAxes, fontsize=8.2, color=AMBER, va="top")

    # ── Panel D: First-Observation Pattern Shift (51 runs per arm) ──
    ax = axes[1, 1]
    style_ax(
        ax,
        "D. 首屏观测模式收敛（各 51 关次分布）" if is_zh else "D. First-Observation Pattern Shift (51 Runs / Arm)",
        "96.1% 首屏收敛为单轮 batch(snapshot+read_page)，分离往返归零" if is_zh else "96.1% fused into single-turn batch; 0 separate-turn round-trips",
    )
    arms_d = ["Arm A\n(Baseline)", "Arm B\n(v1.5.0)"]
    fused = np.array([0, 49])
    sep = np.array([22, 0])
    snap_only = np.array([23, 0])
    read_only = np.array([4, 0])
    other = np.array([2, 2])

    y_d = np.arange(len(arms_d))
    bh = 0.44
    ax.barh(y_d, fused, height=bh, color=BLUE, label="fused_batch (49)", zorder=3)
    ax.barh(y_d, sep, left=fused, height=bh, color=AMBER, label="separate_turns (22→0)", zorder=3)
    ax.barh(y_d, snap_only, left=fused + sep, height=bh, color=GRAY_BAR_ALT, label="snapshot_only (23→0)", zorder=3)
    ax.barh(y_d, read_only, left=fused + sep + snap_only, height=bh, color="#7C8599", label="read_page_only (4→0)", zorder=3)
    ax.barh(y_d, other, left=fused + sep + snap_only + read_only, height=bh, color="#373B47", label="other (2)", zorder=3)

    # Inline segment labels
    ax.text(11, 0, "22", ha="center", va="center", fontsize=9.5, fontweight="bold", color="#0B0C0F", zorder=5)
    ax.text(22 + 11.5, 0, "23", ha="center", va="center", fontsize=9.5, fontweight="bold", color=TEXT, zorder=5)
    ax.text(24.5, 1, "49 / 51 (96.1%)", ha="center", va="center", fontsize=10.0, fontweight="bold", color=TEXT, zorder=5)

    ax.set_yticks(y_d)
    ax.set_yticklabels(arms_d, fontsize=9.8, color=TEXT_SOFT)
    ax.invert_yaxis()
    ax.set_xlim(0, 56)
    ax.set_xlabel("Level Runs (out of 51)" if not is_zh else "关次计数（共 51 关次）", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="y", visible=False)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.22), ncol=3, frameon=False, fontsize=8.2, labelcolor=TEXT_SOFT)

    out = rel("docs", "assets", "tabbeam-v1.5.0-ablation.png" if is_zh else "tabbeam-v1.5.0-ablation.en.png")
    fig.savefig(out, dpi=220, facecolor=BG, bbox_inches="tight", pad_inches=0.28)
    plt.close(fig)
    print("Saved:", out)


def render_overview(lang="zh"):
    is_zh = lang == "zh"
    fig, axes = plt.subplots(2, 2, figsize=(16.5, 9.8), dpi=220)
    fig.patch.set_facecolor(BG)
    fig.subplots_adjust(left=0.175, right=0.96, top=0.84, bottom=0.09, wspace=0.30, hspace=0.42)

    main_title = (
        "Tabbeam Browser v1.5.0 — 架构轻量优势与真实外网深水区加固"
        if is_zh
        else "Tabbeam Browser v1.5.0 — Lightweight Footprint & Real-Web Hardening"
    )
    main_sub = (
        "直接复用日常 Chrome Profile · 0 额外浏览器实例 · 178/178 单测全绿 · 真锁屏黑屏态可用"
        if is_zh
        else "Reuses daily Chrome Profile · 0 extra browser instances · 178/178 tests passing · Works under macOS lock screen"
    )
    fig.text(0.04, 0.945, main_title, fontsize=17.5, fontweight="bold", color=TEXT)
    fig.text(0.04, 0.912, main_sub, fontsize=10.5, color=TEXT_MUTED)

    # ── Panel A: Resident Extra Memory RSS (MB) ──
    ax = axes[0, 0]
    style_ax(
        ax,
        "A. 常驻额外内存占用 RSS（越低越好）" if is_zh else "A. Resident Extra Memory RSS (Lower is Better)",
        "10-Agent 并发压测下仅 50.7 MB（1 进程），省 14×–26× 内存" if is_zh else "50.7 MB (1 proc) under 10-Agent concurrency; 14×–26× lighter",
    )
    labels_m = [
        "agent-browser CLI (13 procs)",
        "ego-browser (19 procs)",
        "Chrome DevTools MCP (8 procs)",
        ("Tabbeam v1.5.0 (1 proc, 10-Agent)" if is_zh else "Tabbeam v1.5.0 (1 proc, 10-Agent)"),
    ]
    vals_m = [1344.0, 1143.0, 701.0, 50.7]
    ratios_m = ["26.5×", "22.5×", "13.8×", "1.0×"]
    cols_m = [GRAY_BAR, GRAY_BAR, GRAY_BAR_ALT, BLUE]
    y_m = np.arange(len(labels_m))
    bars = ax.barh(y_m, vals_m, height=0.56, color=cols_m, zorder=3)
    ax.set_yticks(y_m)
    ax.set_yticklabels(labels_m, fontsize=9.2, color=TEXT_SOFT)
    ax.invert_yaxis()
    ax.set_xlim(0, 1720)
    ax.set_xlabel("Resident Memory (MB)" if not is_zh else "常驻内存 (MB)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="y", visible=False)
    for bar, v, r, idx in zip(bars, vals_m, ratios_m, range(len(vals_m))):
        lbl = f"{v:,.1f} MB ({r})" if v < 100 else f"{v:,.0f} MB ({r})"
        ax.text(v + 24, bar.get_y() + bar.get_height() / 2, lbl, va="center", ha="left",
                fontsize=9.2, fontweight=("bold" if idx == 3 else "normal"),
                color=(TEXT if idx == 3 else TEXT_SOFT))

    # ── Panel B: Real-Web Background & Shadow DOM Latency Fixes ──
    ax = axes[0, 1]
    style_ax(
        ax,
        "B. 真实外网深水区耗时优化（ms，越低越好）" if is_zh else "B. Real-Web Background & Shadow DOM Speedup (ms)",
        "MessageChannel 后台反限流 + 原生 C++ Shadow DOM 宿主快筛" if is_zh else "MessageChannel hidden-tab unthrottling + native Shadow DOM host filter",
    )
    cats = [
        ("bilibili.com\n后台 scroll" if is_zh else "bilibili.com\nhidden scroll"),
        ("github.com/trending\nShadow DOM snapshot" if is_zh else "github.com/trending\nShadow DOM snapshot"),
    ]
    before = [1673, 2749]
    after = [29, 455]
    speedup = ["57.7× faster" if not is_zh else "快 57.7×", "6.0× faster" if not is_zh else "快 6.0×"]
    x_b = np.arange(len(cats))
    w = 0.34
    b1 = ax.bar(x_b - w / 2, before, width=w, color=GRAY_BAR, label=("优化前 (Before)" if is_zh else "Before"), zorder=3)
    b2 = ax.bar(x_b + w / 2, after, width=w, color=BLUE, label=("v1.5.0 (After)" if is_zh else "v1.5.0 (After)"), zorder=3)
    ax.set_xticks(x_b)
    ax.set_xticklabels(cats, fontsize=9.5, color=TEXT_SOFT)
    ax.set_ylim(0, 3350)
    ax.set_ylabel("Latency (ms)" if not is_zh else "耗时 (ms)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="x", visible=False)
    for bar, v in zip(b1, before):
        ax.text(bar.get_x() + bar.get_width() / 2, v + 55, f"{v:,} ms", ha="center", va="bottom", fontsize=9.0, color=TEXT_MUTED)
    for bar, v, sp in zip(b2, after, speedup):
        ax.text(bar.get_x() + bar.get_width() / 2, v + 55, f"{v:,} ms\n({sp})", ha="center", va="bottom", fontsize=9.0, fontweight="bold", color=EMERALD)
    ax.legend(loc="upper left", frameon=True, facecolor=CARD, edgecolor=BORDER, fontsize=8.5, labelcolor=TEXT_SOFT)

    # ── Panel C: macOS Real Locked-Screen Validation ──
    ax = axes[1, 0]
    style_ax(
        ax,
        "C. macOS 真锁屏黑屏态外网实测（ms）" if is_zh else "C. macOS Locked-Screen Real-Site Test (ms)",
        "CGSSessionScreenIsLocked=true · 桌面 GUI 自动化完全阻断下 3/3 通过" if is_zh else "CGSSessionScreenIsLocked=true · 3/3 passed while GUI automation blocked",
    )
    sites = ["vercel.com", "github.com/trending", "bilibili.com"]
    snap_ms = [218, 872, 112]
    shot_ms = [199, 204, 849]
    y_c = np.arange(len(sites))
    h = 0.34
    ax.barh(y_c - h / 2, snap_ms, height=h, color=BLUE, label="snapshot (ms)", zorder=3)
    ax.barh(y_c + h / 2, shot_ms, height=h, color=EMERALD, label="screenshot (ms)", zorder=3)
    ax.set_yticks(y_c)
    ax.set_yticklabels(sites, fontsize=9.6, color=TEXT_SOFT)
    ax.invert_yaxis()
    ax.set_xlim(0, 1340)
    ax.set_xlabel("Latency (ms)" if not is_zh else "耗时 (ms)", fontsize=9.2, color=TEXT_MUTED)
    ax.grid(axis="y", visible=False)
    notes_snap = ["218 ms (await 12ms)", "872 ms (1,389 nodes)", "112 ms"]
    notes_shot = ["199 ms (278 KB)", "204 ms (405 KB)", "849 ms (4.2 MB)"]
    for i in range(len(sites)):
        ax.text(snap_ms[i] + 18, y_c[i] - h / 2, notes_snap[i], va="center", ha="left", fontsize=8.6, color=TEXT_SOFT)
        ax.text(shot_ms[i] + 18, y_c[i] + h / 2, notes_shot[i], va="center", ha="left", fontsize=8.6, fontweight="bold", color=EMERALD)
    ax.legend(loc="upper right", bbox_to_anchor=(0.98, 0.80), frameon=True, facecolor=CARD, edgecolor=BORDER, fontsize=8.4, labelcolor=TEXT_SOFT)
    pill(ax, "3/3 PASS · 0 LEAKS", 0.98, 0.96, bg="#0B2E22", fg=EMERALD, edge=EMERALD)

    # ── Panel D: v1.5.0 Production Architecture & Security Scorecard ──
    ax = axes[1, 1]
    ax.set_facecolor(PANEL)
    for sp in ("top", "right", "left", "bottom"):
        ax.spines[sp].set_visible(False)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.text(
        0.0, 1.11,
        "D. v1.5.0 并发隔离与零权限安全架构" if is_zh else "D. v1.5.0 Isolation & Security Architecture",
        transform=ax.transAxes, fontsize=12.5, fontweight="bold", color=TEXT, va="bottom", ha="left",
    )
    ax.text(
        0.0, 1.03,
        "渐进式工具暴露 + node:vm 模块沙箱 + 三档动作策略闸门" if is_zh else "Progressive MCP exposure + node:vm sandbox + 3-tier policy gate",
        transform=ax.transAxes, fontsize=9.2, color=TEXT_MUTED, va="bottom", ha="left",
    )

    cards = [
        (
            "10 / 10",
            "10-Agent 并发隔离" if is_zh else "10-Agent Isolation",
            "2.044s · 0 串台 · 0 泄漏" if is_zh else "2.044s · 0 cross-talk · 0 leaks",
            BLUE,
        ),
        (
            "26 Tools",
            "默认 slim 渐进暴露" if is_zh else "Default slim Toolset",
            "未激活模块 0 Schema 注入" if is_zh else "0 schema for inactive modules",
            BLUE_SOFT,
        ),
        (
            "node:vm",
            "零权限 Scenario Modules" if is_zh else "Zero-Privilege Modules",
            "5 内置模块 · 实时 Origin 核验" if is_zh else "5 built-in · live Origin verify",
            EMERALD,
        ),
        (
            "3-Tier",
            "统一动作安全闸门" if is_zh else "Unified Action Policy",
            "read-only / confirm / allow" if is_zh else "read-only / confirm / allow",
            AMBER,
        ),
    ]
    positions = [(0.02, 0.52), (0.52, 0.52), (0.02, 0.04), (0.52, 0.04)]
    cw, ch = 0.46, 0.42
    for (big, title_c, desc_c, accent), (x0, y0) in zip(cards, positions):
        rect = FancyBboxPatch(
            (x0, y0), cw, ch,
            boxstyle="round,pad=0.015,rounding_size=0.04",
            facecolor=CARD, edgecolor=BORDER, linewidth=1.1,
            transform=ax.transAxes, zorder=2,
        )
        ax.add_patch(rect)
        # Left accent bar
        bar_rect = FancyBboxPatch(
            (x0 + 0.012, y0 + 0.05), 0.012, ch - 0.10,
            boxstyle="round,pad=0.0,rounding_size=0.008",
            facecolor=accent, edgecolor="none",
            transform=ax.transAxes, zorder=3,
        )
        ax.add_patch(bar_rect)
        ax.text(x0 + 0.048, y0 + ch - 0.06, big, transform=ax.transAxes, fontsize=16.5, fontweight="bold", color=accent, va="top", ha="left", zorder=4)
        ax.text(x0 + 0.048, y0 + 0.165, title_c, transform=ax.transAxes, fontsize=9.8, fontweight="bold", color=TEXT, va="top", ha="left", zorder=4)
        ax.text(x0 + 0.048, y0 + 0.082, desc_c, transform=ax.transAxes, fontsize=8.4, color=TEXT_MUTED, va="top", ha="left", zorder=4)

    out = rel("docs", "assets", "tabbeam-v1.5.0-overview.png" if is_zh else "tabbeam-v1.5.0-overview.en.png")
    fig.savefig(out, dpi=220, facecolor=BG, bbox_inches="tight", pad_inches=0.28)
    plt.close(fig)
    print("Saved:", out)


def main():
    render_ablation("zh")
    render_ablation("en")
    render_overview("zh")
    render_overview("en")


if __name__ == "__main__":
    main()
