#!/usr/bin/env python3
"""Render the v1.5.3 cross-tool real-web receipt summary."""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "docs/assets/tabbeam-v1.5.3-cross-tool.json"


def render(language: str, output: Path) -> None:
    data = json.loads(DATA.read_text())
    tools = data["tools"]
    labels = [item["tool"] for item in tools]
    passed = [sum(1 for task in item["tasks"] if task["passed"]) for item in tools]
    total = [len(item["tasks"]) for item in tools]
    colors = [(31, 122, 90), (88, 101, 242), (160, 165, 173), (160, 165, 173)]
    image = Image.new("RGB", (1320, 760), "white")
    draw = ImageDraw.Draw(image)
    title = "v1.5.3 Real External-Web Cross-Tool Benchmark" if language == "en" else "v1.5.3 真实外网跨工具横测"
    draw.text((70, 48), title, fill="#17202a")
    left, top, width, height = 120, 150, 1080, 470
    for tick in range(max(total) + 2):
        y = top + height - int(tick * height / (max(total) + 1))
        draw.line((left, y, left + width, y), fill="#dfe3e8", width=1)
        draw.text((82, y - 8), str(tick), fill="#5b6470")
    bar_width = 170
    gap = 85
    for index, (label, ok, count, color) in enumerate(zip(labels, passed, total, colors)):
        x = left + 55 + index * (bar_width + gap)
        bar_height = int(ok * height / (max(total) + 1))
        y = top + height - bar_height
        draw.rectangle((x, y, x + bar_width, top + height), fill=color)
        draw.text((x + bar_width // 2 - 20, y - 34), f"{ok}/{count}", fill="#17202a")
        draw.text((x + bar_width // 2 - 65, top + height + 20), label, fill="#17202a")
    footer = "DeepSeek-Flash-1214 · qy-ai/qy-deepseek-flash · 6 real external sites" if language == "en" else "DeepSeek-Flash-1214 · qy-ai/qy-deepseek-flash · 6 个真实外网站点"
    draw.text((left, 700), footer, fill="#5b6470")
    image.save(output)


def main() -> None:
    render("zh", ROOT / "docs/assets/tabbeam-v1.5.3-cross-tool.png")
    render("en", ROOT / "docs/assets/tabbeam-v1.5.3-cross-tool.en.png")


if __name__ == "__main__":
    main()
