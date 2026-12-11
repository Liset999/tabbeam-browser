#!/usr/bin/env python3
"""Generate clean, high-DPI benchmark comparison charts for Tabbeam Browser README."""
import os
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "docs", "assets")
os.makedirs(OUT_DIR, exist_ok=True)

FONT_BOLD = "/System/Library/Fonts/Hiragino Sans GB.ttc"
FONT_REG = "/System/Library/Fonts/Hiragino Sans GB.ttc"

# 2x supersampling for crisp typography and rounded bars
S = 2

BG = "#FFFFFF"
CARD_BG = "#F8FAFC"
CARD_BORDER = "#E2E8F0"
TEXT_PRIMARY = "#0F172A"
TEXT_SECONDARY = "#475569"
TEXT_MUTED = "#64748B"
ACCENT = "#2563EB"       # Tabbeam primary blue
ACCENT_SOFT = "#3B82F6"
BAR_MUTED = "#CBD5E1"    # Competitor neutral slate
BAR_MUTED_DARK = "#94A3B8"
GRID = "#E2E8F0"


def font(size, bold=False):
    # Hiragino Sans GB.ttc index 0 = W3 (regular), index 1 = W6 (semibold/bold)
    idx = 1 if bold else 0
    try:
        return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size * S, index=idx)
    except Exception:
        return ImageFont.truetype(FONT_REG, size * S)


def draw_panel(draw, x, y, w, h, title, subtitle, items, unit_fmt, note=""):
    # Card background
    draw.rounded_rectangle(
        [x * S, y * S, (x + w) * S, (y + h) * S],
        radius=14 * S,
        fill=CARD_BG,
        outline=CARD_BORDER,
        width=1 * S,
    )
    # Header
    draw.text(( (x + 26) * S, (y + 22) * S ), title, fill=TEXT_PRIMARY, font=font(19, bold=True))
    draw.text(( (x + 26) * S, (y + 50) * S ), subtitle, fill=TEXT_MUTED, font=font(12, bold=False))

    max_val = max(it["val"] for it in items)
    bar_left = x + 26
    bar_max_w = w - 52 - 144  # leave room on right for value + ratio
    row_top = y + 88
    bh = 18 if len(items) >= 5 else 22
    usable_h = h - 132
    row_gap = min(78, usable_h // max(len(items), 1))

    for idx, it in enumerate(items):
        ry = row_top + idx * row_gap
        is_hl = it.get("highlight", False)
        label_color = TEXT_PRIMARY if is_hl else TEXT_SECONDARY
        draw.text((bar_left * S, ry * S), it["label"], fill=label_color, font=font(13, bold=is_hl))

        by = ry + 22
        # Track background
        draw.rounded_rectangle(
            [bar_left * S, by * S, (bar_left + bar_max_w) * S, (by + bh) * S],
            radius=6 * S,
            fill="#EEF2F6",
        )
        # Filled bar
        fill_w = max(12, int(bar_max_w * (it["val"] / max_val)))
        bar_color = ACCENT if is_hl else (BAR_MUTED_DARK if it.get("secondary") else BAR_MUTED)
        draw.rounded_rectangle(
            [bar_left * S, by * S, (bar_left + fill_w) * S, (by + bh) * S],
            radius=6 * S,
            fill=bar_color,
        )
        # Value label on right
        val_text = unit_fmt(it["val"])
        vx = bar_left + bar_max_w + 14
        draw.text((vx * S, (by + 1) * S), val_text, fill=ACCENT if is_hl else TEXT_PRIMARY, font=font(14, bold=is_hl))
        if it.get("badge"):
            draw.text((vx * S, (by - 15) * S), it["badge"], fill=ACCENT if is_hl else TEXT_MUTED, font=font(11, bold=is_hl))

    if it_summary := items and len(items) == 2:
        # Render subtle summary pills in lower half to balance 2-item panel
        sy = row_top + len(items) * row_gap + 14
        pills = [
            ("额外进程数", "1 vs 19"),
            ("内存倍数", "节省 95.7%"),
            ("Chrome 登录态", "原生直接复用"),
        ]
        pw = (w - 52 - 24) // 3
        for pidx, (pk, pv) in enumerate(pills):
            px = bar_left + pidx * (pw + 12)
            draw.rounded_rectangle(
                [px * S, sy * S, (px + pw) * S, (sy + 76) * S],
                radius=10 * S,
                fill="#FFFFFF",
                outline=CARD_BORDER,
                width=1 * S,
            )
            draw.text(((px + 14) * S, (sy + 14) * S), pk, fill=TEXT_MUTED, font=font(11))
            draw.text(((px + 14) * S, (sy + 38) * S), pv, fill=ACCENT if pidx == 1 else TEXT_PRIMARY, font=font(15, bold=True))

    if note:
        draw.text(((x + 26) * S, (y + h - 26) * S), note, fill=TEXT_MUTED, font=font(11))


def make_chart(filename, header_title, header_sub, left_cfg, right_cfg):
    W, H = 1200, 520
    img = Image.new("RGB", (W * S, H * S), BG)
    draw = ImageDraw.Draw(img)

    # Top title bar
    draw.text((32 * S, 22 * S), header_title, fill=TEXT_PRIMARY, font=font(22, bold=True))
    draw.text((32 * S, 54 * S), header_sub, fill=TEXT_MUTED, font=font(12))

    # Two side-by-side panels
    draw_panel(draw, 32, 86, 554, 408, **left_cfg)
    draw_panel(draw, 614, 86, 554, 408, **right_cfg)

    out_img = img.resize((W, H), Image.Resampling.LANCZOS)
    out_path = os.path.join(OUT_DIR, filename)
    out_img.save(out_path, "PNG", optimize=True)
    print(f"Saved {out_path} ({os.path.getsize(out_path)} bytes)")


if __name__ == "__main__":
    make_chart(
        "benchmark-snapshot.png",
        "网页快照：速度与体积对比（256 KB 静态 GitHub 页面）",
        "macOS arm64 · 本地 127.0.0.1 托管同一份 HTML · 3 轮中位数 · 越短越快 / 越省 Token",
        left_cfg={
            "title": "单次 snapshot 耗时 (ms)",
            "subtitle": "256 KB 真实仓库页镜像 · 越短越快",
            "items": [
                {"label": "Tabbeam 1.4.0", "val": 18.1, "highlight": True, "badge": "最快 (1.0x)"},
                {"label": "ego lite 2.3.1", "val": 44.2, "badge": "慢 2.4x"},
                {"label": "Kimi WebBridge 2.0.41", "val": 87.3, "badge": "慢 4.8x"},
            ],
            "unit_fmt": lambda v: f"{v:.1f} ms",
            "note": "轻页 (30 卡片) snapshot：Tabbeam 7.8 ms vs Kimi 46.7 ms vs ego lite 61.4 ms",
        },
        right_cfg={
            "title": "单次 snapshot 返回体积 (KB)",
            "subtitle": "直接决定塞进大模型上下文的 Token 成本 · 越小越省钱",
            "items": [
                {"label": "Tabbeam 1.4.0", "val": 7.80, "highlight": True, "badge": "~1,951 tok (1.0x)"},
                {"label": "ego lite 2.3.1", "val": 11.51, "badge": "~2,878 tok (1.48x)"},
                {"label": "Chrome DevTools MCP", "val": 16.78, "badge": "~4,194 tok (2.15x)"},
                {"label": "Kimi WebBridge 2.0.41", "val": 32.92, "badge": "~8,230 tok (4.22x)"},
            ],
            "unit_fmt": lambda v: f"{v:.1f} KB",
            "note": "Token 按 UTF-8 bytes / 4 估算；Chrome DevTools MCP 另在开关页回显全部标签 URL",
        },
    )

    make_chart(
        "benchmark-flow-memory.png",
        "完整交互耗时与常驻内存占用对比",
        "同一份 30 卡片交互页（3 轮中位数）· 常驻内存按系统实时 RSS 统计",
        left_cfg={
            "title": "交互全流程耗时 (ms)",
            "subtitle": "开页 → 快照 → 填表 → 点击 → 读结果 → 清场 · 越短越快",
            "items": [
                {"label": "Tabbeam 1.4.0 (batch 5步复放)", "val": 509.1, "highlight": True, "badge": "1 次调用 · 602 B"},
                {"label": "Tabbeam 1.4.0 (batch 6步含快照)", "val": 512.3, "highlight": True, "badge": "1 次调用 · 4.6 KB"},
                {"label": "Kimi WebBridge 2.0.41 (6步)", "val": 586.7, "badge": "6 次调用 · 12.9 KB"},
                {"label": "Tabbeam 1.4.0 (逐条 6步)", "val": 607.7, "secondary": True, "badge": "6 次调用 · 4.4 KB"},
                {"label": "ego lite 2.3.1 (6步 JS)", "val": 1934.0, "badge": "1 次脚本 · 慢 3.8x"},
            ],
            "unit_fmt": lambda v: f"{v:.0f} ms",
            "note": "注：fill + click 单步延迟 Tabbeam 14.8 ms vs Kimi 16.6 ms vs ego lite 727.7 ms",
        },
        right_cfg={
            "title": "额外常驻内存占用 (MB RSS)",
            "subtitle": "Tabbeam 直接复用现有 Chrome，无需另起独立 Chromium 浏览器",
            "items": [
                {"label": "Tabbeam 1.4.0 (仅本地 Node 守护进程)", "val": 49.0, "highlight": True, "badge": "1 个进程 (1.0x)"},
                {"label": "ego lite 2.3.1 (独立 Chromium App)", "val": 1142.8, "badge": "19 个进程 (23.3x)"},
            ],
            "unit_fmt": lambda v: f"{v:,.0f} MB",
            "note": "ego lite 运行在自带独立 Chromium App 中，其余工具直接连接现有 Chrome Profile",
        },
    )
