#!/usr/bin/env python3
"""Generate dark review-slide 2x2 scaling-curve and capability-overview figures.

Run with uv (no global install needed):
    uv run --with matplotlib --with numpy python3 scripts/generate_challenge_charts.py
"""
import argparse
import json
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import FancyBboxPatch, Polygon, Rectangle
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
BLUE = "#3D7BFF"
BLUE_SOFT = "#5D94FF"
BLUE_LIGHT = "#8DB2FF"
GRAY_BAR = "#4A505E"
GRAY_BAR_ALT = "#636A7A"
GRAY_LINE = "#9AA1AE"
GRAY_MID = "#7A8294"
GRAY_DIM = "#626978"
AMBER = "#D97706"
RED = "#F0384B"
TEXT = "#F4F4F5"
TEXT_SOFT = "#D4D4D8"
TEXT_MUTED = "#8E929C"
GRID = "#262830"
AXIS = "#6B6F7A"

plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["figure.facecolor"] = BG
plt.rcParams["axes.facecolor"] = PANEL
plt.rcParams["text.color"] = TEXT


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def badge(ax, text, up=False, x0=0.025, ytop=0.965):
    ax.text(
        x0, ytop, text, transform=ax.transAxes, ha="left", va="top",
        fontsize=10.6, fontweight="bold", color="#C9CCD3", zorder=8,
    )
    tx0, tx1 = x0 + 0.004, x0 + 0.088
    ty_hi, ty_lo = ytop - 0.082, ytop - 0.130
    if up:
        pts = [(tx0, ty_lo), (tx1, ty_lo), ((tx0 + tx1) / 2, ty_hi)]
    else:
        pts = [(tx0, ty_hi), (tx1, ty_hi), ((tx0 + tx1) / 2, ty_lo)]
    ax.add_patch(
        Polygon(pts, closed=True, transform=ax.transAxes, facecolor="#9EA3AD",
                edgecolor="none", alpha=0.9, zorder=8)
    )


def style_ax(ax, title, yunit, hint=None, up=False, xlabel=None, grid_axis="both"):
    ax.set_facecolor(PANEL)
    ax.set_title(title, fontsize=12.6, fontweight="bold", color=TEXT, loc="left", pad=22)
    if yunit:
        ax.text(0.0, 1.022, yunit, transform=ax.transAxes, ha="left", va="bottom",
                fontsize=9.1, color=TEXT_MUTED, fontweight="bold")
    if xlabel:
        ax.set_xlabel(xlabel, loc="right", fontsize=9.1, color=TEXT_MUTED,
                      fontweight="bold", labelpad=6)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color(AXIS)
        ax.spines[s].set_linewidth(1.2)
    ax.grid(True, axis=grid_axis, which="major", color=GRID, linewidth=0.7)
    ax.set_axisbelow(True)
    ax.tick_params(axis="both", colors=TEXT_SOFT, labelsize=8.9, length=0, pad=6)
    if hint:
        badge(ax, hint, up=up)


def value_label(ax, x, y, num, unit, color, dy, size=9.8, usize=7.3):
    a = ax.annotate(num, (x, y), textcoords="offset points", xytext=(0, dy),
                    ha="left", va="baseline", fontsize=size, fontweight="bold",
                    color=color, zorder=7)
    if not unit:
        a.set_ha("center")
        return
    wn = len(num) * size * 0.56
    wu = len(unit) * usize * 0.60
    gap = 1.5
    split = (wn - wu - gap) / 2
    a.set_ha("right")
    a.xyann = (split, dy)
    ax.annotate(unit, (x, y), textcoords="offset points", xytext=(split + gap, dy),
                ha="left", va="baseline", fontsize=usize, fontweight="bold",
                color=color, zorder=7)


def render_curves(lang, out_path):
    is_zh = lang == "zh"
    sc = load(rel("docs", "assets", "scaling-v1.4.7-compare.json"))
    s7 = load(rel("docs", "assets", "challenge-scripted-tabbeam-v1.4.7.json"))
    ids = [r["id"] for r in s7["levels"]]

    fig, axes = plt.subplots(2, 2, figsize=(14.6, 9.8), dpi=220)
    (ax_size, ax_lat), (ax_ai, ax_batch) = axes

    if is_zh:
        fig.suptitle("Tabbeam Browser 1.4.7：核心性能与规模缩放连续曲线",
                     fontsize=18.2, fontweight="bold", color=TEXT, y=0.982)
        fig.text(
            0.5, 0.938,
            "macOS arm64 · 同一 Chrome Profile 与本地挑战/基准页面 · 亮蓝 = Tabbeam 1.4.7 · 灰 = 对比工具",
            ha="center", fontsize=9.3, color=TEXT_MUTED,
        )
    else:
        fig.suptitle("Tabbeam Browser 1.4.7: Scaling & Multi-Step Performance Curves",
                     fontsize=18.0, fontweight="bold", color=TEXT, y=0.982)
        fig.text(
            0.5, 0.938,
            "macOS arm64 · Shared Chrome profile & local benchmark fixtures · Blue = Tabbeam 1.4.7 · Gray = Others",
            ha="center", fontsize=9.3, color=TEXT_MUTED,
        )

    # ① Snapshot payload scaling across 10..3000 cards (log-log, 4 tools) ----
    snap_data = sc["snapshot_scaling"]
    cards = [r["cards"] for r in snap_data["tabbeam"]]
    series_cfg = [
        ("ego", "ego-browser", GRAY_LINE, "s--", 1.7, (8, 8)),
        ("cdp_mcp", "Chrome DevTools", GRAY_MID, "^:", 1.8, (8, 5)),
        ("playwright", "Playwright", GRAY_DIM, "d-.", 1.7, (8, -10)),
        ("tabbeam", "Tabbeam 1.4.7", BLUE, "o-", 2.8, (8, 0)),
    ]

    ax_size.axvspan(300, 32000, color=BLUE, alpha=0.09, linewidth=0, zorder=1)
    ax_size.axvline(300, color=BLUE_LIGHT, linestyle=(0, (4, 3)), linewidth=1.3, zorder=2)
    ax_size.text(
        335, 1.45,
        "300 卡片起\n11.5 KB 封顶" if is_zh else "300+ cards\ncapped at 11.5 KB",
        ha="left", va="bottom", fontsize=8.8, fontweight="bold",
        color=BLUE_LIGHT, linespacing=1.45, zorder=7,
    )

    tb_last_kb = snap_data["tabbeam"][-1]["bytes"] / 1024.0
    for key, label, col, fmt, lw, (ox, oy) in series_cfg:
        if key not in snap_data:
            continue
        ys = [r["bytes"] / 1024.0 for r in snap_data[key]]
        is_tb = key == "tabbeam"
        ax_size.plot(cards, ys, fmt, color=col, lw=lw, ms=6.2 if is_tb else 4.6,
                     zorder=5 if is_tb else 3)
        end_kb = ys[-1]
        ratio = end_kb / tb_last_kb
        txt = f"{label} · {end_kb:.1f} KB (1.0×)" if is_tb else f"{label} · {end_kb:.0f} KB ({ratio:.0f}×)"
        ax_size.annotate(
            txt, (cards[-1], end_kb), textcoords="offset points", xytext=(ox, oy),
            ha="left", va="center", fontsize=8.7,
            fontweight="bold" if is_tb else "normal",
            color=BLUE_LIGHT if is_tb else TEXT_SOFT, zorder=7,
        )

    for c, r in zip(cards, snap_data["tabbeam"]):
        if c == 3000:
            continue
        kb = r["bytes"] / 1024.0
        dy = -16 if c >= 300 else -14
        ox = 14 if c == 300 else 0
        a = ax_size.annotate(f"{kb:.1f}", (c, kb), textcoords="offset points", xytext=(ox, dy),
                             ha="center", va="baseline", fontsize=8.4, fontweight="bold",
                             color=BLUE_LIGHT, zorder=7)
        ax_size.annotate("KB", (c, kb), textcoords="offset points", xytext=(ox + 15, dy),
                         ha="left", va="baseline", fontsize=6.6, fontweight="bold",
                         color=BLUE_LIGHT, zorder=7)

    ax_size.set_xscale("log")
    ax_size.set_yscale("log")
    ax_size.set_xticks(cards)
    ax_size.set_xticklabels([f"{c:,}" for c in cards])
    ax_size.minorticks_off()
    ax_size.set_xlim(7, 32000)
    ax_size.set_ylim(0.35, 1600)
    style_ax(
        ax_size,
        "① 页面规模暴涨时，Snapshot 返回体 11.5 KB 封顶" if is_zh else "① Snapshot Payload Capped at 11.5 KB as Page Grows",
        "单次返回体积（KB，对数）" if is_zh else "Response size (KB, log)",
        "越低越省 Token" if is_zh else "Lower saves tokens",
        up=False,
        xlabel="页面卡片数（对数）" if is_zh else "Page cards (log)",
    )

    # ② Snapshot latency scaling across 10..3000 cards (log-log, 4 tools) ----
    lat_cfg = [
        ("cdp_mcp", "Chrome DevTools", GRAY_MID, "^:", 1.8, (8, 5)),
        ("ego", "ego-browser", GRAY_LINE, "s--", 1.7, (8, -6)),
        ("playwright", "Playwright", GRAY_DIM, "d-.", 1.7, (8, 0)),
        ("tabbeam", "Tabbeam 1.4.7", BLUE, "o-", 2.8, (8, 0)),
    ]
    tb_last_ms = snap_data["tabbeam"][-1]["ms"]
    for key, label, col, fmt, lw, (ox, oy) in lat_cfg:
        if key not in snap_data:
            continue
        ys = [r["ms"] for r in snap_data[key]]
        is_tb = key == "tabbeam"
        ax_lat.plot(cards, ys, fmt, color=col, lw=lw, ms=6.2 if is_tb else 4.6,
                    zorder=5 if is_tb else 3)
        end_ms = ys[-1]
        ratio = end_ms / tb_last_ms
        txt = f"{label} · {end_ms:.1f} ms (1.0×)" if is_tb else f"{label} · {end_ms:.0f} ms ({ratio:.1f}×)"
        ax_lat.annotate(
            txt, (cards[-1], end_ms), textcoords="offset points", xytext=(ox, oy),
            ha="left", va="center", fontsize=8.7,
            fontweight="bold" if is_tb else "normal",
            color=BLUE_LIGHT if is_tb else TEXT_SOFT, zorder=7,
        )

    for c, r in zip(cards, snap_data["tabbeam"]):
        if c == 3000:
            continue
        if c == 30:
            a = ax_lat.annotate(f"{r['ms']:.1f}", (c, r["ms"]), textcoords="offset points", xytext=(10, -21),
                                ha="center", va="baseline", fontsize=8.3, fontweight="bold",
                                color=BLUE_LIGHT, zorder=7)
            ax_lat.annotate("ms", (c, r["ms"]), textcoords="offset points", xytext=(22, -21),
                            ha="left", va="baseline", fontsize=6.5, fontweight="bold",
                            color=BLUE_LIGHT, zorder=7)
            continue
        dy = 9 if c == 10 else -15
        value_label(ax_lat, c, r["ms"], f"{r['ms']:.1f}", "ms", BLUE_LIGHT, dy=dy, size=8.3, usize=6.5)

    ax_lat.set_xscale("log")
    ax_lat.set_yscale("log")
    ax_lat.set_xticks(cards)
    ax_lat.set_xticklabels([f"{c:,}" for c in cards])
    ax_lat.minorticks_off()
    ax_lat.set_xlim(7, 30000)
    ax_lat.set_ylim(1.8, 950)
    style_ax(
        ax_lat,
        "② Snapshot 延迟随页面规模变化（10 → 3,000 卡片）" if is_zh else "② Snapshot Latency Scaling (10 → 3,000 Cards)",
        "单次耗时（ms，对数）" if is_zh else "Latency (ms, log)",
        "越低越快" if is_zh else "Lower is faster",
        up=False,
        xlabel="页面卡片数（对数）" if is_zh else "Page cards (log)",
    )

    # ③ DeepSeek AI 17-level cumulative wall-time curve (L1 -> L13) ----------
    def load_ai_cum(base, l13=None):
        rows = load(rel("docs", "assets", base))["levels"]
        if l13:
            rows = rows + load(rel("docs", "assets", l13))["levels"]
        by_id = {r["id"]: r for r in rows}
        cum = []
        s = 0.0
        for k in ids:
            s += by_id[k]["median_wall_ms"] / 1000.0
            cum.append(s)
        return cum, sum(1 for k in ids if by_id[k]["pass_count"] == by_id[k]["rounds"])

    ai_series = [
        ("Playwright", "challenge-ai-playwright-deepseek-v1.4.4.json", "challenge-ai-playwright-deepseek-L13-v1.4.5.json", GRAY_DIM, "d-.", 1.7, 0),
        ("Browser MCP", "challenge-ai-browsermcp-deepseek-v1.4.4.json", "challenge-ai-browsermcp-deepseek-L13-v1.4.5.json", GRAY_LINE, "s--", 1.7, 0),
        ("Chrome DevTools", "challenge-ai-cdp-mcp-deepseek-v1.4.4.json", "challenge-ai-cdp-mcp-deepseek-L13-v1.4.5.json", GRAY_MID, "^:", 1.8, 0),
        ("Tabbeam 1.4.7", "challenge-ai-tabbeam-deepseek-v1.4.7.json", None, BLUE, "o-", 2.8, 0),
    ]
    xs_lv = np.arange(1, len(ids) + 1)
    for label, base, l13, col, fmt, lw, dy in ai_series:
        ys, passed = load_ai_cum(base, l13)
        is_tb = label.startswith("Tabbeam")
        ax_ai.plot(xs_lv, ys, fmt, color=col, lw=lw, ms=4.5 if is_tb else 3.5,
                   zorder=5 if is_tb else 3)
        ax_ai.annotate(
            f"{label} · {ys[-1]:.1f}s ({passed}/17)",
            (17, ys[-1]), textcoords="offset points", xytext=(8, dy),
            ha="left", va="center", fontsize=8.6,
            fontweight="bold" if is_tb else "normal",
            color=BLUE_LIGHT if is_tb else TEXT_SOFT, zorder=7,
        )

    ax_ai.axhspan(0, 165, color=BLUE, alpha=0.06, linewidth=0, zorder=1)
    ax_ai.set_xlim(1, 24.5)
    ax_ai.set_ylim(0, 325)
    ax_ai.set_xticks([1, 4, 8, 12, 17])
    ax_ai.set_xticklabels(["L1", "L3b", "L6", "L8c", "L13"])
    style_ax(
        ax_ai,
        "③ DeepSeek AI 17 关累计耗时曲线（L1 → L13）" if is_zh else "③ DeepSeek AI Cumulative Time Across 17 Levels",
        "累计耗时（s）" if is_zh else "Cumulative time (s)",
        "越低越快" if is_zh else "Lower is faster",
        up=False,
        xlabel="挑战进度（L1 → L13）" if is_zh else "Challenge level (L1 → L13)",
    )

    # ④ Multi-step batch vs sequential payload curve (1..12 steps) ----------
    b_rows = sc["batch_scaling"]
    steps = [r["steps"] for r in b_rows]
    seq_b = [r["seq_bytes"] for r in b_rows]
    bat_b = [r["batch_bytes"] for r in b_rows]

    ax_batch.axhspan(0, 175, color=BLUE, alpha=0.09, linewidth=0, zorder=1)
    ax_batch.plot(steps, seq_b, "s--", color=GRAY_LINE, lw=1.9, ms=5.2, zorder=3)
    ax_batch.plot(steps, bat_b, "o-", color=BLUE, lw=2.8, ms=6.2, zorder=5)

    for s, sb, bb in zip(steps, seq_b, bat_b):
        if s in (4, 8):
            value_label(ax_batch, s, sb, f"{sb}", "B", TEXT_SOFT, dy=8, size=8.6, usize=6.7)
        if s == 1:
            value_label(ax_batch, s, bb, f"{bb}", "B", BLUE_LIGHT, dy=9, size=8.6, usize=6.7)
        elif s in (4, 8):
            value_label(ax_batch, s, bb, f"{bb}", "B", BLUE_LIGHT, dy=-16, size=8.6, usize=6.7)

    ax_batch.annotate(
        f"{'逐条调用' if is_zh else 'Sequential'} · {seq_b[-1]} B ({seq_b[-1]/bat_b[-1]:.1f}×)",
        (steps[-1], seq_b[-1]), textcoords="offset points", xytext=(8, 0),
        ha="left", va="center", fontsize=8.7, color=TEXT_SOFT, zorder=7,
    )
    ax_batch.annotate(
        f"batch · {bat_b[-1]} B (1.0×)",
        (steps[-1], bat_b[-1]), textcoords="offset points", xytext=(8, 0),
        ha="left", va="center", fontsize=8.8, fontweight="bold", color=BLUE_LIGHT, zorder=7,
    )
    ax_batch.text(
        0.97, 0.42,
        (f"12 步操作仅 1 次往返\n耗时 40.4 ms vs 逐条 221.3 ms（快 5.5×）" if is_zh
         else f"12 actions in 1 round-trip\n40.4 ms vs 221.3 ms sequential (5.5× faster)"),
        transform=ax_batch.transAxes, ha="right", va="center", fontsize=8.5,
        color=TEXT_SOFT, linespacing=1.45, zorder=9,
        bbox=dict(boxstyle="round,pad=0.45", facecolor="#1C1D23", edgecolor="#3F3F46", linewidth=0.9),
    )

    ax_batch.set_xticks(steps)
    ax_batch.set_xlim(0.3, 17.8)
    ax_batch.set_ylim(0, 940)
    style_ax(
        ax_batch,
        "④ 连续多步操作：batch 单轮 vs 逐条调用（1 → 12 步）" if is_zh else "④ Multi-Step Scaling: batch vs Sequential (1 → 12 Steps)",
        "累计返回载荷（Bytes）" if is_zh else "Total response bytes",
        "越低越省" if is_zh else "Lower saves more",
        up=False,
        xlabel="连续操作步数" if is_zh else "Action steps",
    )

    footer = (
        "实测环境：macOS arm64 · 同一 Chrome 158 · Node 22 · 本地 127.0.0.1 页面 · 5 轮中位数（AI 为 DeepSeek 1 轮）· 2026-12-12"
        if is_zh else
        "Test environment: macOS arm64 · Chrome 158 · Node 22 · local 127.0.0.1 fixtures · 5-run medians (AI: 1 round DeepSeek) · 2026-12-12"
    )
    fig.text(0.5, 0.012, footer, ha="center", fontsize=8.5, color=TEXT_MUTED)

    plt.tight_layout(rect=[0.01, 0.032, 0.99, 0.928], h_pad=3.0, w_pad=2.4)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    fig.savefig(out_path, dpi=220, facecolor=fig.get_facecolor())
    plt.close(fig)
    print(f"Saved {out_path} ({os.path.getsize(out_path)} bytes)")


def render_overview(lang, out_path):
    is_zh = lang == "zh"
    m7 = load(rel("docs", "assets", "challenge-v1.4.7-matrix.json"))
    s7 = load(rel("docs", "assets", "challenge-scripted-tabbeam-v1.4.7.json"))
    d7 = load(rel("docs", "assets", "challenge-ai-tabbeam-deepseek-v1.4.7.json"))
    a7 = load(rel("docs", "assets", "challenge-ai-tabbeam-63astra-v1.4.7.json"))

    ids = [r["id"] for r in s7["levels"]]
    short_lv = [k.split("_")[0] for k in ids]

    fig, axes = plt.subplots(2, 2, figsize=(14.6, 9.8), dpi=220)
    (ax_mat, ax_kb), (ax_rss, ax_hard) = axes

    if is_zh:
        fig.suptitle("Tabbeam Browser 1.4.7：L1–L13 能力通关矩阵与轻量优势",
                     fontsize=18.2, fontweight="bold", color=TEXT, y=0.982)
        fig.text(
            0.5, 0.938,
            "macOS arm64 · 同一 Chrome Profile 与本地挑战服务 · 脚本 3 轮 + DeepSeek AI / GPT-6.3 Astra 实测",
            ha="center", fontsize=9.3, color=TEXT_MUTED,
        )
    else:
        fig.suptitle("Tabbeam Browser 1.4.7: 17-Level Pass Matrix & Resource Efficiency",
                     fontsize=18.0, fontweight="bold", color=TEXT, y=0.982)
        fig.text(
            0.5, 0.938,
            "macOS arm64 · Shared Chrome profile & local challenge server · 3x scripted + DeepSeek AI / GPT-6.3 Astra",
            ha="center", fontsize=9.3, color=TEXT_MUTED,
        )

    # ① 5-tool x 17-level Capability Pass Matrix -------------------------------
    def level_flags(s_base, s_l13, a_base, a_l13):
        s_rows = load(rel("docs", "assets", s_base))["levels"]
        if s_l13:
            s_rows += load(rel("docs", "assets", s_l13))["levels"]
        a_rows = load(rel("docs", "assets", a_base))["levels"]
        if a_l13:
            a_rows += load(rel("docs", "assets", a_l13))["levels"]
        sm = {r["id"]: (r["pass_count"] == r["rounds"]) for r in s_rows}
        am = {r["id"]: (r["pass_count"] == r["rounds"]) for r in a_rows}
        return [(sm.get(k, False), am.get(k, False)) for k in ids]

    matrix_tools = [
        ("Tabbeam 1.4.7", level_flags("challenge-scripted-tabbeam-v1.4.7.json", None, "challenge-ai-tabbeam-deepseek-v1.4.7.json", None)),
        ("ego-browser", level_flags("challenge-scripted-ego-v1.4.4.json", "challenge-scripted-ego-L13-v1.4.5.json", "challenge-ai-ego-deepseek-v1.4.4.json", "challenge-ai-ego-deepseek-L13-v1.4.5.json")),
        ("Playwright", level_flags("challenge-scripted-playwright-v1.4.4.json", "challenge-scripted-playwright-L13-v1.4.5.json", "challenge-ai-playwright-deepseek-v1.4.4.json", "challenge-ai-playwright-deepseek-L13-v1.4.5.json")),
        ("Chrome DevTools", level_flags("challenge-scripted-cdp-mcp-v1.4.4.json", "challenge-scripted-cdp-mcp-L13-v1.4.5.json", "challenge-ai-cdp-mcp-deepseek-v1.4.4.json", "challenge-ai-cdp-mcp-deepseek-L13-v1.4.5.json")),
        ("Browser MCP", level_flags("challenge-scripted-browsermcp-v1.4.4.json", "challenge-scripted-browsermcp-L13-v1.4.5.json", "challenge-ai-browsermcp-deepseek-v1.4.4.json", "challenge-ai-browsermcp-deepseek-L13-v1.4.5.json")),
    ]

    ax_mat.set_facecolor(PANEL)
    ax_mat.set_title(
        "① L1–L13 逐关通关热力图（脚本 + AI 双模式）" if is_zh else "① L1–L13 Per-Level Pass Matrix (Scripted + AI)",
        fontsize=12.6, fontweight="bold", color=TEXT, loc="left", pad=22,
    )
    ax_mat.text(
        0.0, 1.022,
        "蓝/灰 = 双全通 · 橙 = 仅单模式通过 · 红 = 双模式均未过（另 Kimi/OpenCLI 均 0/17）" if is_zh
        else "Blue/Slate = Both pass · Amber = 1 mode · Red = Both fail (Kimi & OpenCLI: 0/17)",
        transform=ax_mat.transAxes, ha="left", va="bottom",
        fontsize=8.3, color=TEXT_MUTED, fontweight="bold",
    )

    n_rows = len(matrix_tools)
    n_cols = len(ids)
    for r_idx, (tname, flags) in enumerate(matrix_tools):
        y_pos = n_rows - 1 - r_idx
        is_tb = r_idx == 0
        sc_cnt = sum(1 for s, _ in flags if s)
        ai_cnt = sum(1 for _, a in flags if a)
        for c_idx, (s_ok, a_ok) in enumerate(flags):
            if s_ok and a_ok:
                face = BLUE if is_tb else "#37445B"
                tc = "#FFFFFF" if is_tb else "#CBD5E1"
                mode_lbl = "both"
            elif s_ok or a_ok:
                face = AMBER
                tc = "#FFFFFF"
                mode_lbl = "SC" if s_ok else "AI"
            else:
                face = RED
                tc = "#FFFFFF"
                mode_lbl = "fail"
            rect = FancyBboxPatch(
                (c_idx - 0.42, y_pos - 0.34), 0.84, 0.68,
                boxstyle="round,pad=0.02,rounding_size=0.12",
                facecolor=face, edgecolor=PANEL, linewidth=0.6, zorder=3,
            )
            ax_mat.add_patch(rect)
            if mode_lbl == "both":
                ax_mat.plot(
                    [c_idx - 0.16, c_idx - 0.04, c_idx + 0.18],
                    [y_pos - 0.01, y_pos - 0.14, y_pos + 0.14],
                    color=tc, lw=1.6, solid_capstyle="round", solid_joinstyle="round", zorder=4,
                )
            elif mode_lbl == "fail":
                ax_mat.plot([c_idx - 0.14, c_idx + 0.14], [y_pos - 0.13, y_pos + 0.13], color=tc, lw=1.6, solid_capstyle="round", zorder=4)
                ax_mat.plot([c_idx - 0.14, c_idx + 0.14], [y_pos + 0.13, y_pos - 0.13], color=tc, lw=1.6, solid_capstyle="round", zorder=4)
            else:
                ax_mat.text(c_idx, y_pos, mode_lbl, ha="center", va="center",
                            fontsize=6.9, fontweight="bold", color=tc, zorder=4)
        ax_mat.text(
            n_cols - 0.25, y_pos,
            f"{sc_cnt}/17 · {ai_cnt}/17",
            ha="left", va="center", fontsize=8.6,
            fontweight="bold" if is_tb else "normal",
            color=BLUE_LIGHT if is_tb else TEXT_SOFT, zorder=5,
        )

    ax_mat.set_xlim(-0.6, n_cols + 2.8)
    ax_mat.set_ylim(-0.65, n_rows - 0.35)
    ax_mat.set_xticks(np.arange(n_cols))
    ax_mat.set_xticklabels(short_lv, fontsize=7.4, color=TEXT_SOFT, rotation=32, ha="right")
    ax_mat.set_yticks(np.arange(n_rows))
    ax_mat.set_yticklabels([t[0] for t in reversed(matrix_tools)], fontsize=8.8, color=TEXT_SOFT)
    ax_mat.get_yticklabels()[-1].set_color(BLUE_LIGHT)
    ax_mat.get_yticklabels()[-1].set_fontweight("bold")
    for s in ("top", "right", "left", "bottom"):
        ax_mat.spines[s].set_visible(False)
    ax_mat.tick_params(length=0, pad=5)

    # ② 17-level scripted total payload (4 tools >=14/17) --------------------
    sb = m7["scoreboard_17"]
    tb_sc_kb = sum(r["median_bytes"] for r in s7["levels"]) / 1024.0
    kb_items = [
        ("Tabbeam 1.4.7\n(17/17)", tb_sc_kb, True),
        ("Playwright\n(16/17)", next(r for r in sb if r["key"] == "playwright")["scripted_17"]["sum_bytes"] / 1024.0, False),
        ("ego-browser\n(17/17)", next(r for r in sb if r["key"] == "ego")["scripted_17"]["sum_bytes"] / 1024.0, False),
        ("Chrome DevTools\n(14/17)", next(r for r in sb if r["key"] == "cdp_mcp")["scripted_17"]["sum_bytes"] / 1024.0, False),
    ]
    px = np.arange(len(kb_items))
    kb_vals = [it[1] for it in kb_items]
    ax_kb.axhspan(0, 62, color=BLUE, alpha=0.09, linewidth=0, zorder=1)
    ax_kb.axhline(tb_sc_kb, color=BLUE_LIGHT, linestyle=(0, (4, 3)), linewidth=1.2, zorder=2)

    for i, (lbl, kb, is_tb) in enumerate(kb_items):
        ax_kb.bar(px[i], kb, width=0.50, color=BLUE if is_tb else GRAY_BAR, zorder=3)
        ratio = kb / tb_sc_kb
        value_label(ax_kb, px[i], kb, f"{kb:.1f}", "KB", BLUE_LIGHT if is_tb else TEXT_SOFT, dy=6, size=10.2, usize=7.6)
        ax_kb.annotate("(1.0×)" if is_tb else f"({ratio:.1f}×)", (px[i], kb),
                       textcoords="offset points", xytext=(0, 21), ha="center",
                       fontsize=8.3, fontweight="bold" if is_tb else "normal",
                       color=BLUE_LIGHT if is_tb else TEXT_MUTED, zorder=7)

    style_ax(
        ax_kb,
        "② 17 关脚本全流程累计返回载荷（≥14 关工具）" if is_zh else "② Scripted 17-Level Total Response Payload",
        "返回总载荷（KB）" if is_zh else "Total payload (KB)",
        "越低越省 Token" if is_zh else "Lower saves tokens",
        up=False, grid_axis="y",
    )
    ax_kb.set_xticks(px)
    ax_kb.set_xticklabels([it[0] for it in kb_items], fontsize=8.6, color=TEXT_SOFT)
    ax_kb.set_ylim(0, max(kb_vals) * 1.25)

    # ③ Extra resident memory (RSS) ------------------------------------------
    rss_items = [
        ("Tabbeam\n(1 进程)" if is_zh else "Tabbeam\n(1 proc)", 49.0, True),
        ("Chrome DevTools\n(8 进程)" if is_zh else "Chrome DevTools\n(8 procs)", 701.3, False),
        ("ego lite\n(19 进程)" if is_zh else "ego lite\n(19 procs)", 1142.8, False),
        ("agent-browser\n(13 进程)" if is_zh else "agent-browser\n(13 procs)", 1344.1, False),
    ]
    rx = np.arange(len(rss_items))
    r_vals = [it[1] for it in rss_items]
    ax_rss.axhspan(0, 120, color=BLUE, alpha=0.09, linewidth=0, zorder=1)
    for i, (lbl, mb, is_tb) in enumerate(rss_items):
        ax_rss.bar(rx[i], mb, width=0.50, color=BLUE if is_tb else GRAY_BAR, zorder=3)
        ratio = mb / r_vals[0]
        value_label(ax_rss, rx[i], mb, f"{mb:,.0f}", "MB", BLUE_LIGHT if is_tb else TEXT_SOFT, dy=6, size=10.0, usize=7.5)
        ax_rss.annotate("(1.0×)" if is_tb else f"({ratio:.1f}×)", (rx[i], mb),
                        textcoords="offset points", xytext=(0, 21), ha="center",
                        fontsize=8.3, fontweight="bold" if is_tb else "normal",
                        color=BLUE_LIGHT if is_tb else TEXT_MUTED, zorder=7)

    style_ax(
        ax_rss,
        "③ 常驻额外内存占用（复用现役 Chrome vs 独立内核）" if is_zh else "③ Extra Resident Memory (RSS, Shared Chrome vs Isolated)",
        "额外内存（MB）" if is_zh else "Extra RSS (MB)",
        "越低越轻" if is_zh else "Lower is lighter",
        up=False, grid_axis="y",
    )
    ax_rss.set_xticks(rx)
    ax_rss.set_xticklabels([it[0] for it in rss_items], fontsize=8.5, color=TEXT_SOFT)
    ax_rss.set_ylim(0, max(r_vals) * 1.24)

    # ④ Hard-level AI efficiency on Tabbeam 1.4.7 (DeepSeek vs GPT-6.3 Astra)
    d_map = {r["id"]: r for r in d7["levels"]}
    a_map = {r["id"]: r for r in a7["levels"]}
    hard_ids = ["L2_controlled_input", "L4_async_lazy", "L10_combobox_drag", "L13_frontend_replicate"]
    hard_names = (
        ["L2\n受控选框", "L4\n后台懒加载", "L10\n组合框拖拽", "L13\n动效复刻"] if is_zh
        else ["L2\nSelect", "L4\nBg Lazy", "L10\nCombo+Drag", "L13\nMotion"]
    )
    hx = np.arange(len(hard_ids))
    w = 0.36
    ds_k = [d_map[k]["median_total_tokens"] / 1000.0 for k in hard_ids]
    as_k = [a_map[k]["median_total_tokens"] / 1000.0 for k in hard_ids]
    as_t = [int(a_map[k]["median_llm_turns"]) for k in hard_ids]

    for i in range(len(hard_ids)):
        ax_hard.bar(hx[i] - w / 2, ds_k[i], width=w * 0.92, color=GRAY_BAR, zorder=3)
        ax_hard.bar(hx[i] + w / 2, as_k[i], width=w * 0.92, color=BLUE, zorder=3)
        value_label(ax_hard, hx[i] - w / 2, ds_k[i], f"{ds_k[i]:.1f}", "k", TEXT_SOFT, dy=5, size=9.2, usize=7.1)
        value_label(ax_hard, hx[i] + w / 2, as_k[i], f"{as_k[i]:.1f}", "k", BLUE_LIGHT, dy=5, size=9.4, usize=7.1)
        ax_hard.annotate(f"{as_t[i]}t", (hx[i] + w / 2, as_k[i]), textcoords="offset points",
                         xytext=(0, 18), ha="center", fontsize=7.9, color=TEXT_MUTED, zorder=7)

    tot_ds = sum(ds_k)
    tot_as = sum(as_k)
    ax_hard.text(
        0.98, 0.955,
        (f"4 关合计：{tot_as:.1f}k ({(tot_as-tot_ds)/tot_ds*100:.0f}%)\nL2 仅 3 轮 3.9k · 0 泄漏"
         if is_zh else
         f"4-level total: {tot_as:.1f}k ({(tot_as-tot_ds)/tot_ds*100:.0f}%)\nL2 in 3 turns (3.9k) · 0 leaks"),
        transform=ax_hard.transAxes, ha="right", va="top", fontsize=8.4,
        color=TEXT_SOFT, linespacing=1.45, zorder=9,
        bbox=dict(boxstyle="round,pad=0.42", facecolor="#1C1D23", edgecolor="#3F3F46", linewidth=0.9),
    )
    style_ax(
        ax_hard,
        "④ Tabbeam 1.4.7 高难关实测（DeepSeek vs GPT-6.3 Astra）" if is_zh else "④ Tabbeam 1.4.7 on Hard Levels (DeepSeek vs GPT-6.3 Astra)",
        "单关总 Token（k） · 灰 = DeepSeek AI · 蓝 = GPT-6.3 Astra" if is_zh else "Tokens per level (k) · Gray = DeepSeek AI · Blue = GPT-6.3 Astra",
        "越低越好" if is_zh else "Lower is better",
        up=False, grid_axis="y",
    )
    ax_hard.set_xticks(hx)
    ax_hard.set_xticklabels(hard_names, fontsize=8.8, color=TEXT_SOFT)
    ax_hard.set_ylim(0, max(ds_k + as_k) * 1.62)

    footer = (
        "实测环境：macOS arm64 · Chrome 158 · Node 22 · 本地挑战服务与基准页面 · Tabbeam 1.4.7 全 17 关通过且泄漏标签页 0/0 · 2026-12-12"
        if is_zh else
        "Test environment: macOS arm64 · Chrome 158 · Node 22 · local challenge & fixture servers · Tabbeam 1.4.7 passes 17/17 with 0/0 leaked tabs · 2026-12-12"
    )
    fig.text(0.5, 0.012, footer, ha="center", fontsize=8.5, color=TEXT_MUTED)

    plt.tight_layout(rect=[0.01, 0.032, 0.99, 0.928], h_pad=3.2, w_pad=2.4)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    fig.savefig(out_path, dpi=220, facecolor=fig.get_facecolor())
    plt.close(fig)
    print(f"Saved {out_path} ({os.path.getsize(out_path)} bytes)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lang", choices=["zh", "en", "both"], default="both")
    args = ap.parse_args()
    if args.lang in ("zh", "both"):
        render_curves("zh", rel("docs", "assets", "tabbeam-v1.4.7-curves.png"))
        render_overview("zh", rel("docs", "assets", "challenge-v1.4.7-overview.png"))
    if args.lang in ("en", "both"):
        render_curves("en", rel("docs", "assets", "tabbeam-v1.4.7-curves.en.png"))
        render_overview("en", rel("docs", "assets", "challenge-v1.4.7-overview.en.png"))


if __name__ == "__main__":
    main()
