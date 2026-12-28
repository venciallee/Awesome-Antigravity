#!/usr/bin/env python3
"""figkit: 用一份 JSON 规格，按 Claude / OpenAI / Cursor / Devin 四种配图风格出 SVG。

只用标准库。六种图：
  limits  一到两项上限，按行对齐方案和读数
  sequence  消息时序，按参与者分列，返回用虚线
  flow    框图 / 流程图（节点 + 连线 + 分组容器）
  series  同一张底图的编号系列，每张只多点亮一步
  bars    横向条形图，直接标注数值，只强调一根
  stack   堆叠条，用来画「前后对比」「构成」

用法：
  python3 figkit.py spec.json -o out_dir            # 按 spec 里的 style 出图
  python3 figkit.py spec.json -o out_dir --style devin   # 换风格
  python3 figkit.py --tokens claude                 # 打印某风格色板（JSON）
  python3 figkit.py --help

规格格式见 references/figure-spec.md。
"""
import argparse
import json
import math
import os
import sys
from xml.sax.saxutils import escape, quoteattr

SANS = ("Inter, -apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', "
        "'Microsoft YaHei', 'WenQuanYi Zen Hei', sans-serif")
MONO = ("'JetBrains Mono', 'SF Mono', Menlo, Consolas, 'Noto Sans Mono CJK SC', "
        "'PingFang SC', monospace")

# ---------------------------------------------------------------------------
# 四家色板。source 说明色值从哪来：official = 官方品牌规范；measured = 博客配图截图取色；
# derived = 为补全色板按同色相推出来的，原站没有直接出现过。
# ---------------------------------------------------------------------------
TOKENS = {
    "claude": {
        "name": "Claude（claude.dev 博客）",
        "bg": "#faf9f5", "frame": "#e8e6dc",
        "node": "#f0eee6", "node_stroke": "#73726c", "node_stroke_w": 1,
        "container": "none", "container_stroke": "#d3d2ca",
        "line": "#b0aea5", "text": "#141413", "text2": "#73726c", "muted": "#b0aea5",
        "accent": "#d97757", "accent_bg": "#f7e9e2", "accent_text": "#ba5430",
        "dark": "#1a1915", "bar": "#d3d2ca", "grid": "#e8e6dc",
        "cat": ["#6a9bcc", "#74a49a", "#a68bc7", "#d98fa8"],
        "radius": 8, "label_font": "sans", "label_case": "upper-small",
        "title_in_image": False, "pill": False, "border": False,
        "source": {"accent": "official", "bg": "official", "frame": "official",
                   "line": "official(#b0aea5 Mid Gray)", "node": "measured",
                   "node_stroke": "measured", "accent_bg": "measured", "accent_text": "measured",
                   "cat": "official(#6a9bcc) + measured"},
    },
    "openai": {
        "name": "OpenAI（openai.com / developers.openai.com）",
        "bg": "#ffffff", "frame": "#ffffff",
        "node": "#ffffff", "node_stroke": "#0d0d0d", "node_stroke_w": 1,
        "container": "#e8f3fe", "container_stroke": "none", "container2": "#ede5fc",
        "line": "#8f8f8f", "text": "#0d0d0d", "text2": "#6e6e6e", "muted": "#c1c3b9",
        "accent": "#2a78d6", "accent_bg": "#b7d4fe", "accent_text": "#1f4e94",
        "accent_deep": "#2c67c5", "accent_light": "#94c0fb",
        "dark": "#0d0d0d", "bar": "#c1c3b9", "grid": "#ebebeb",
        "cat": ["#539af8", "#a67df2", "#f4ba96", "#53b559", "#f077af", "#8f8f8f"],
        "radius": 999, "label_font": "mono", "label_case": "upper",
        "title_in_image": True, "pill": False, "border": False,
        "source": {"*": "measured（上轮截图取色）", "text2": "derived"},
    },
    "cursor": {
        "name": "Cursor（cursor.com/blog）",
        "bg": "#ffffff", "frame": "#ffffff",
        "node": "#f4f4f2", "node_stroke": "#dcdcd8", "node_stroke_w": 1,
        "container": "none", "container_stroke": "#e2e2de",
        "line": "#bdbdb8", "text": "#141414", "text2": "#7a7a76", "muted": "#c9c9c4",
        "accent": "#f54e00", "accent_bg": "#fdeee6", "accent_text": "#c23e00",
        "dark": "#141414", "bar": "#d9d9d4", "grid": "#ededea",
        "cat": ["#141414", "#7a7a76", "#c9c9c4"],
        "radius": 6, "label_font": "mono", "label_case": "lower",
        "title_in_image": False, "pill": False, "border": False,
        "source": {"accent": "measured", "*": "derived（Cursor 图样本少，灰阶按其白底黑字推出）"},
    },
    "devin": {
        "name": "Devin（devin.ai/blog）",
        "bg": "#fcfcfc", "frame": "#e4e4e4",
        "node": "#f2f2f2", "node_stroke": "none", "node_stroke_w": 0,
        "container": "none", "container_stroke": "#e4e4e4",
        "line": "#cccccc", "text": "#19191a", "text2": "#595957", "muted": "#93949a",
        "accent": "#2600ff", "accent_bg": "#eae7fc", "accent_text": "#2600ff",
        "accent_light": "#c7d3ff",
        "dark": "#141414", "bar": "#cccccc", "grid": "#e4e4e4",
        "cat": ["#ff7151", "#33bf6b", "#d8b426", "#84e1fb"],
        "radius": 10, "label_font": "mono", "label_case": "upper",
        "title_in_image": True, "pill": True, "border": True,
        "source": {"*": "measured（上轮截图取色）", "cat": "measured（跨厂商对比图里的各家品牌色）"},
    },
}

for _k, _v in TOKENS.items():
    _v["key"] = _k

FONT_SIZES = {"title": 20, "name": 15, "note": 12}
F_T, F_N, F_S = 20, 15, 12   # 只用三档字号：标题、名字/正文、注释


# ---------------------------------------------------------------------------
# 文字宽度估计（没有字体度量，只做够用的近似）
# ---------------------------------------------------------------------------
def is_wide(ch):
    o = ord(ch)
    return (0x2E80 <= o <= 0x9FFF or 0xF900 <= o <= 0xFAFF or 0xFF00 <= o <= 0xFFEF
            or 0x3000 <= o <= 0x303F or 0xAC00 <= o <= 0xD7AF)


def text_w(s, size, mono=False):
    w = 0.0
    for ch in str(s):
        if is_wide(ch):
            w += 1.0
        elif mono:
            w += 0.6
        elif ch == " ":
            w += 0.28
        elif ch.isupper():
            w += 0.64
        elif ch.isdigit():
            w += 0.57
        elif ch in "il.,:;'|!":
            w += 0.28
        else:
            w += 0.53
    return w * size


def case(s, mode):
    if mode in ("upper", "upper-small"):
        return s.upper()
    if mode == "lower":
        return s.lower()
    return s


class Svg:
    def __init__(self, w, h, t):
        self.w, self.h, self.t = w, h, t
        self.defs, self.body = [], []

    def add(self, s):
        self.body.append(s)

    def text(self, x, y, s, size, fill, weight=400, anchor="start", mono=False, role=None,
             spacing=None):
        fam = MONO if mono else SANS
        r = f' data-role="{role}"' if role else ""
        sp = f' letter-spacing="{spacing}"' if spacing else ""
        self.add(f'<text x="{x:.1f}" y="{y:.1f}" font-family="{escape(fam, {chr(34): "&quot;"})}" '
                 f'font-size="{size}" font-weight="{weight}" fill="{fill}" '
                 f'text-anchor="{anchor}"{sp}{r}>{escape(str(s))}</text>')

    def render(self, alt=""):
        t = self.t
        out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w:.0f}" height="{self.h:.0f}" '
               f'viewBox="0 0 {self.w:.0f} {self.h:.0f}" data-style="{t.get("key", "")}" role="img" aria-label="{escape(alt, {chr(34): "&quot;"})}">']
        if alt:
            out.append(f"<title>{escape(alt)}</title>")
        out.append("<defs>" + "".join(self.defs) + "</defs>")
        stroke = f' stroke="{t["frame"]}" stroke-width="1"' if t.get("border") else ""
        out.append(f'<rect x="0.5" y="0.5" width="{self.w - 1:.0f}" height="{self.h - 1:.0f}" '
                   f'rx="{12 if t.get("border") else 0}" fill="{t["bg"]}"{stroke} data-role="canvas"/>')
        out += self.body
        out.append("</svg>")
        return "\n".join(out)


# ---------------------------------------------------------------------------
# 标题区和脚注区：四家的差别主要在这里
# ---------------------------------------------------------------------------
def caption_width(spec, t):
    width = text_w(spec.get("note", ""), F_S) * 1.1
    if spec.get("title_in_image", t["title_in_image"]):
        metric = text_w(spec["metric"], F_S, True) + 44 if spec.get("metric") and t["pill"] else 0
        width = max(width, text_w(spec.get("title") or "", F_T) * 1.1 + metric,
                    text_w(spec.get("subtitle") or "", F_N) * 1.1)
    return width


def header(svg, spec, t, x, y):
    """在 (x, y) 处画标题区，返回标题区下沿的 y。"""
    title = spec.get("title")
    show = spec.get("title_in_image", t["title_in_image"])
    if not title or not show:
        return y
    svg.text(x, y + 22, title, FONT_SIZES["title"], t["text"], 700, role="title")
    yy = y + 22
    if t.get("pill") and spec.get("metric"):
        tw = text_w(title, F_T) * 1.05 + 14
        m = spec["metric"]
        pw = text_w(m, F_S, mono=True) + 18
        svg.add(f'<rect x="{x + tw:.1f}" y="{y + 6:.1f}" width="{pw:.1f}" height="22" rx="11" '
                f'fill="{t["node"]}" data-role="pill"/>')
        svg.text(x + tw + pw / 2, y + 21, m.upper(), F_S, t["text2"], 500, "middle", mono=True)
    if spec.get("subtitle"):
        yy += 24
        svg.text(x, yy, spec["subtitle"], F_N, t["text2"], 400, role="subtitle")
    return yy + 22


def footer(svg, spec, t, x, y):
    note = spec.get("note")
    if not note:
        return y
    svg.add(f'<path d="M{x} {y-8} H{svg.w-x:.1f}" stroke="{t["grid"]}"/>')
    svg.text(x, y + 13, note, F_S, t["text2"], role="note")
    return y + 26


# ---------------------------------------------------------------------------
# 节点
# ---------------------------------------------------------------------------
def node_size(n, t):
    mono = t["label_font"] == "mono" and t is TOKENS["openai"]
    lw = text_w(n["label"], FONT_SIZES["name"], mono=mono)
    sw = text_w(n.get("sub", ""), FONT_SIZES["note"]) if n.get("sub") else 0
    pad = 22 if t is not TOKENS["openai"] else 28
    w = max(n.get("w", 0), lw + pad * 2, sw + pad * 2, 120)
    h = 66 if n.get("sub") else 46
    if t is TOKENS["devin"] and n.get("sub"):
        h = 78
    if n.get("sketch"):
        return max(150, w), h + 72
    return w, h


def draw_sketch(svg, kind, cx, y, ink, paper, shade):
    """A 104 × 60 schematic of the data at this stage, independent of the label."""
    svg.add(f'<g data-role="sketch" transform="translate({cx - 52:.1f} {y:.1f})" '
            f'fill="none" stroke="{ink}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">')

    def path(d, fill="none"):
        svg.add(f'<path d="{d}" fill="{fill}"/>')

    def sheet(x, top, width, height, fill):
        svg.add(f'<rect x="{x}" y="{top}" width="{width}" height="{height}" rx="4" fill="{fill}"/>')

    def dot(x, top, r=2):
        svg.add(f'<circle cx="{x}" cy="{top}" r="{r}" fill="{ink}" stroke="none"/>')

    if kind == "history":
        for i in (2, 1, 0):
            sheet(17 + i * 8, 17 - i * 7, 54, 38, paper if not i else shade)
        path("M26 27h24 M26 35h35 M26 43h16")
        for x in (52, 58, 64):
            dot(x, 43, 1.4)
    elif kind == "threshold":
        sheet(9, 17, 86, 28, paper)
        for i in range(7):
            path(f"M{15 + i * 9} 23v16h5V23Z", ink if i == 6 else shade)
        path("M76 10v42 M72 6l4 4 4-4")
    elif kind == "compress":
        for i, width in enumerate((26, 34, 22, 30, 34, 24)):
            path(f"M5 {10 + i * 8}h{width}")
        path("M44 6Q54 18 66 20V40Q54 42 44 54Z", shade)
        sheet(73, 15, 26, 30, paper)
        path("M79 23h14 M79 30h14 M79 37h8")
    elif kind == "resume":
        sheet(10, 7, 50, 46, paper)
        path("M19 18h22 M19 29l3 3 6-7 M33 29h14 M19 41h6 M33 41h9")
        path("M55 30h37 M81 19l11 11-11 11")
    elif kind == "search":
        for top in (6, 24, 42):
            sheet(12, top, 58, 12, paper)
            dot(20, top + 6)
            path(f"M28 {top + 6}h22")
        svg.add(f'<circle cx="66" cy="26" r="17" fill="{shade}"/>')
        path("M78 38l16 16 M56 26h20 M56 32h10")
    elif kind == "split":
        sheet(6, 17, 30, 26, paper)
        path("M13 26h16 M13 34h9 M36 30h16 M66 10h-9q-5 0-5 5v30q0 5 5 5h9 M52 30h14")
        for top in (4, 24, 44):
            sheet(66, top, 31, 12, shade)
    elif kind == "merge":
        for top in (4, 24, 44):
            sheet(6, top, 24, 12, shade)
        path("M30 10h8q5 0 5 5v30q0 5-5 5h-8 M30 30h27")
        sheet(57, 7, 39, 46, paper)
        path("M65 18h18 M65 26h23 M65 34h23 M65 42h13")
    else:
        raise ValueError(f"Unknown sketch: {kind}")
    svg.add("</g>")


def draw_node(svg, n, x, y, w, h, t):
    tone = n.get("tone", "accent" if n.get("highlight") else "normal")
    r = min(t["radius"], h / 2)
    fill, stroke, sw = t["node"], t["node_stroke"], t["node_stroke_w"]
    name_c, sub_c, dash = t["text"], t["text2"], ""
    if tone == "accent":
        fill, stroke, sw = t["accent_bg"], t["accent"], 1.5
        # Leave room in the 10% accent budget for strokes and the illustration.
        if w * h > svg.w * svg.h * .08:
            fill = t["bg"]
        sub_c = t["accent_text"]
    elif tone == "dark":
        fill, stroke, sw = t["dark"], "none", 0
        name_c, sub_c = t["bg"], t["muted"]
    elif tone == "ghost":
        fill, stroke, sw = "none", t["muted"], 1
        name_c, sub_c, dash = t["muted"], t["muted"], ' stroke-dasharray="4 4"'
    elif tone == "done":   # 系列图里已经讲过的步骤：退成灰
        fill, stroke, sw = t["node"], t["node_stroke"], t["node_stroke_w"]
        name_c, sub_c = t["text2"], t["text2"]
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke != "none" and sw else ""
    svg.add(f'<g data-role="node" data-id={quoteattr(n["id"])}>')
    if n.get("sketch"):
        # A bare illustration for each stage. Only the focal stage gets a frame.
        if tone in ("accent", "dark", "ghost"):
            svg.add(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="16" '
                    f'fill="{fill}"{st}{dash}/>')
        ink = t["accent_text"] if tone == "accent" else name_c
        paper = t["dark"] if tone == "dark" else t["bg"]
        shade = t["accent_bg"] if tone == "accent" else t["grid"]
        draw_sketch(svg, n["sketch"], x + w / 2, y + 13, ink, paper, shade)
        y, h = y + 72, h - 72
    else:
        svg.add(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{r:.1f}" '
                f'fill="{fill}"{st}{dash}/>')
    mono = t is TOKENS["openai"]
    label = case(n["label"], "upper") if mono else n["label"]
    cx = x + w / 2
    if t is TOKENS["devin"] and n.get("sub"):
        svg.text(cx, y + 26, label, FONT_SIZES["name"], name_c, 700, "middle")
        cw = min(w - 24, text_w(n["sub"], F_S) + 20)
        svg.add(f'<rect x="{cx - cw / 2:.1f}" y="{y + 38:.1f}" width="{cw:.1f}" height="26" rx="6" '
                f'fill="#ffffff" stroke="{t["grid"]}" stroke-width="1"/>')
        sc = t["accent"] if tone == "accent" else t["text2"]
        svg.text(cx, y + 55, n["sub"], F_S, sc, 400, "middle")
    elif n.get("sub"):
        svg.text(cx, y + 28, label, FONT_SIZES["name"], name_c, 600 if mono else 700, "middle", mono=mono)
        svg.text(cx, y + 48, n["sub"], FONT_SIZES["note"], sub_c, 400, "middle")
    else:
        svg.text(cx, y + h / 2 + 5, label, FONT_SIZES["name"], name_c, 600 if mono else 700, "middle", mono=mono)
    svg.add("</g>")


def arrow_defs(svg, colors):
    for name, c in colors.items():
        svg.defs.append(f'<marker id="arr-{name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" '
                        f'markerHeight="7" orient="auto"><path d="M2 1L8 5L2 9" '
                        f'fill="none" stroke="{c}" stroke-width="1.8" stroke-linecap="round"/></marker>')


def edge_label(svg, x, y, s, t):
    if not s:
        return
    mono = t["label_font"] == "mono"
    s2 = case(s, "upper") if t["label_case"] in ("upper", "upper-small") and mono else s
    size = F_S
    w = text_w(s2, size, mono=mono) + 12
    svg.add(f'<rect x="{x - w / 2:.1f}" y="{y - 10:.1f}" width="{w:.1f}" height="18" rx="9" '
            f'fill="{t["bg"]}" data-role="edge-label"/>')
    svg.text(x, y + 3.5, s2, size, t["text2"], 500, "middle", mono=mono,
             spacing="0.04em" if mono else None)


# ---------------------------------------------------------------------------
# flow / series
# ---------------------------------------------------------------------------
def layout_flow(spec, t):
    nodes = spec["nodes"]
    direction = spec.get("dir", "LR")
    for i, n in enumerate(nodes):
        if "col" not in n or "row" not in n:
            n.setdefault("col", i if direction == "LR" else 0)
            n.setdefault("row", 0 if direction == "LR" else i)
        n["_w"], n["_h"] = node_size(n, t)
    ncol = max(n["col"] for n in nodes) + 1
    nrow = max(n["row"] for n in nodes) + 1
    col_w = [max([n["_w"] for n in nodes if n["col"] == c] or [120]) for c in range(ncol)]
    row_h = [max([n["_h"] for n in nodes if n["row"] == r] or [46]) for r in range(nrow)]
    gx = spec.get("gap_x", 64)
    mono = t["label_font"] == "mono"
    for e in spec.get("edges", []):
        a = next(n for n in nodes if n["id"] == e["from"])
        b = next(n for n in nodes if n["id"] == e["to"])
        if e.get("label") and a["row"] == b["row"] and not e.get("back"):
            gx = max(gx, text_w(case(e["label"], "upper") if mono else e["label"], F_S, mono=mono) + 40)
    gy = spec.get("gap_y", 56)
    groups = spec.get("groups", [])
    if groups:
        gy = max(gy, 94)
    col_x, acc = [], 0.0
    for c in range(ncol):
        col_x.append(acc)
        acc += col_w[c] + gx
    row_y, acc2 = [], 0.0
    for r in range(nrow):
        row_y.append(acc2)
        acc2 += row_h[r] + gy
    for n in nodes:
        n["_x"] = col_x[n["col"]] + (col_w[n["col"]] - n["_w"]) / 2
        n["_y"] = row_y[n["row"]] + (row_h[n["row"]] - n["_h"]) / 2
    return acc - gx, acc2 - gy


def stage_strip(svg, nodes, x, y, width, t):
    """Show each consecutive stage's share of one total on a common scale."""
    values = [n["value"] for n in nodes]
    total = sum(values)
    if total <= 0 or min(values) < 0 or len({n["row"] for n in nodes}) != 1:
        raise ValueError("stage_strip needs one row of non-negative values with a positive total")
    for n in sorted(nodes, key=lambda node: node["col"]):
        w = width * n["value"] / total
        focal = n.get("tone", "accent" if n.get("highlight") else "normal") == "accent"
        color = t["accent"] if focal else t["bar"]
        svg.add(f'<rect x="{x:.2f}" y="{y}" width="{w:.2f}" height="10" rx="2" '
                f'fill="{color}" stroke="{t["bg"]}" data-role="stage-share"/>')
        if focal:
            label = f'{n["label"]}  {n["value"] / total:.0%}'
            half = text_w(label, F_S) * .55
            cx = min(svg.w - half - 16, max(half + 16, x + w / 2))
            svg.text(cx, y + 30, label, F_S, t["accent_text"], 600, "middle")
        x += w


def draw_flow(spec, t, step=None):
    spec = json.loads(json.dumps(spec))  # 深拷贝
    nodes = spec["nodes"]
    byid = {n["id"]: n for n in nodes}
    if step is not None:
        show = set(step.get("show", [n["id"] for n in nodes]))
        hi = set(step.get("highlight", []))
        done = set(step.get("done", []))
        for n in nodes:
            n.pop("highlight", None)
            if n["id"] in hi:
                n["tone"] = "accent"
            elif n["id"] not in show:
                n["tone"] = "ghost"
            elif n["id"] in done:
                n["tone"] = "done"
            else:
                n.setdefault("tone", "normal")
        for e in spec.get("edges", []):
            e["highlight"] = (e["from"] in hi and e["to"] in hi) or \
                (e.get("highlight_in_step") == step.get("index"))
            e["ghost"] = e["from"] not in show or e["to"] not in show
        spec["title"] = step.get("title", spec.get("title"))
        spec["subtitle"] = step.get("subtitle", spec.get("subtitle"))
    gw, gh = layout_flow(spec, t)
    M = 36
    groups = spec.get("groups", [])
    gpad = 18
    # A return path owns a lane beyond the last row (or right of a vertical chain).
    backs = [e for e in spec.get("edges", []) if e.get("back")]
    vertical = [e for e in backs if byid[e["from"]]["col"] == byid[e["to"]]["col"]]
    horizontal = [e for e in backs if e not in vertical]
    right = max((text_w(e.get("label", ""), F_S, True) + 64 for e in vertical), default=0)
    bottom = 58 if horizontal else 0
    gw += right
    gh += bottom
    svg = Svg(0, 0, t)
    head_h = header(svg, spec, t, M, M) - M
    off_x = M + (gpad if groups else 0)
    off_y = M + head_h + (gpad + 30 if groups else 0) + (8 if head_h else 0)
    W = gw + 2 * M + (2 * gpad if groups else 0)
    W = max(W, caption_width(spec, t) + 2 * M, spec.get("min_width", 0))
    extra_x = (W - (gw + 2 * M + (2 * gpad if groups else 0))) / 2 if spec.get("center", True) else 0
    off_x += extra_x
    H = off_y + gh + (gpad if groups else 0) + M + (40 if spec.get("note") else 0)
    svg.w, svg.h = W, H + (56 if spec.get("stage_strip") else 0)
    for n in nodes:
        n["_x"] += off_x
        n["_y"] += off_y
    # 分组容器：浅底或描边，名字写在左上角
    for gi, g in enumerate(groups):
        mem = [byid[i] for i in g["nodes"]]
        x0 = min(n["_x"] for n in mem) - gpad
        y0 = min(n["_y"] for n in mem) - gpad - 26
        x1 = max(n["_x"] + n["_w"] for n in mem) + gpad
        y1 = max(n["_y"] + n["_h"] for n in mem) + gpad

        def internal(edges):
            return any(e["from"] in g["nodes"] and e["to"] in g["nodes"] for e in edges)

        if internal(horizontal):
            y1 = off_y + gh + gpad
        if internal(vertical):
            x1 = off_x + gw + gpad
        fill = t["container"]
        if t is TOKENS["openai"] and gi % 2 == 1:
            fill = t.get("container2", fill)
        cs = t["container_stroke"]
        st = f' stroke="{cs}" stroke-width="1"' if cs != "none" else ""
        if all(n.get("tone") == "ghost" for n in mem):
            # 系列图里还没讲到的那一层：只留虚线轮廓，不铺底色
            fill, st = "none", f' stroke="{t["muted"]}" stroke-width="1" stroke-dasharray="4 4"'
        svg.add(f'<rect x="{x0:.1f}" y="{y0:.1f}" width="{x1 - x0:.1f}" height="{y1 - y0:.1f}" '
                f'rx="{min(t["radius"], 14) + 4}" fill="{fill}"{st} data-role="container"/>')
        mono = t["label_font"] == "mono"
        lab = case(g["label"], "upper") if mono or t["label_case"] == "upper-small" else g["label"]
        svg.text(x0 + 14, y0 + 19, lab, F_S, t["text2"], 600, mono=mono,
                 spacing="0.06em" if (mono or t["label_case"] == "upper-small") else None)
    colors = {"n": t["text2"], "a": t["accent"], "g": t["muted"]}
    arrow_defs(svg, colors)
    for e in spec.get("edges", []):
        a, b = byid[e["from"]], byid[e["to"]]
        key = "g" if e.get("ghost") else ("a" if e.get("highlight") else "n")
        col = colors[key]
        dash = ' stroke-dasharray="5 5"' if e.get("dashed") or e.get("ghost") else ""
        ax, ay = a["_x"] + a["_w"] / 2, a["_y"] + a["_h"] / 2
        bx, by = b["_x"] + b["_w"] / 2, b["_y"] + b["_h"] / 2
        if a["row"] == b["row"]:
            sx = a["_x"] + a["_w"] if bx > ax else a["_x"]
            ex = b["_x"] if bx > ax else b["_x"] + b["_w"]
            y = (a["_y"] + 43 if a.get("sketch") and b.get("sketch") else ay) + e.get("offset", 0)
            d = f"M{sx:.1f},{y:.1f} L{ex - (2 if bx > ax else -2):.1f},{y:.1f}"
            lx, ly = (sx + ex) / 2, y - 14
        elif a["col"] == b["col"]:
            sy = a["_y"] + a["_h"] if by > ay else a["_y"]
            ey = b["_y"] if by > ay else b["_y"] + b["_h"]
            x = ax + e.get("offset", 0)
            d = f"M{x:.1f},{sy:.1f} L{x:.1f},{ey - (2 if by > ay else -2):.1f}"
            lx, ly = x, (sy + ey) / 2
        else:
            # Turn between rows, clear of the boxes directly above and below.
            sign = 1 if by > ay else -1
            sy = ay + sign * a["_h"] / 2
            ey = by - sign * b["_h"] / 2
            mid = (sy + ey) / 2
            d = f"M{ax:.1f},{sy:.1f} V{mid:.1f} H{bx:.1f} V{ey - sign * 3:.1f}"
            lx, ly = (ax + bx) / 2, mid
        if e.get("back"):
            dash = ' stroke-dasharray="5 5"'
            if a["col"] == b["col"]:
                x = off_x + gw - right / 2
                d = f"M{ax + a['_w']/2:.1f},{ay:.1f} H{x:.1f} V{by:.1f} H{bx + b['_w']/2 + 3:.1f}"
                lx, ly = x, (ay + by) / 2
            else:
                yb = off_y + gh - 18
                sign = 1 if bx > ax else -1
                d = (f"M{ax:.1f},{ay + a['_h']/2:.1f} V{yb - 12:.1f} "
                     f"q0 12 {12 * sign} 12 H{bx - 12 * sign:.1f} q{12 * sign} 0 {12 * sign} -12 "
                     f"V{by + b['_h']/2 + 3:.1f}")
                lx, ly = (ax + bx) / 2, yb
        sw = 1.6 if key == "a" else 1.2
        svg.add(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{sw}"{dash} '
                f'marker-end="url(#arr-{key})" data-role="edge"/>')
        edge_label(svg, lx, ly, e.get("label", ""), t)
    for n in nodes:
        draw_node(svg, n, n["_x"], n["_y"], n["_w"], n["_h"], t)
    if spec.get("stage_strip"):
        stage_strip(svg, nodes, off_x, off_y + gh + (gpad if groups else 0) + 20, gw - right, t)
    footer(svg, spec, t, M, svg.h - M - 4)
    return svg.render(spec.get("alt", spec.get("title", "")))


# ---------------------------------------------------------------------------
def chart_frame(spec, t, labels, values, area, height):
    """Reserve space for the actual strings, including custom displays and units."""
    margin = 36
    left = margin + max(text_w(s, F_N) for s in labels) * 1.1 + 22
    right = max(text_w(s, F_N, mono=True) for s in values) * 1.12 + 24
    width = max(left + area + right - margin, caption_width(spec, t),
                text_w(spec.get("comparison", ""), F_S) * 1.1,
                spec.get("min_width", 0) - 2 * margin)
    svg = Svg(0, 0, t)
    svg.w = width + 2 * margin
    y = header(svg, spec, t, margin, margin)
    end = y + height
    svg.h = end + margin
    if spec.get("note"):
        svg.h = footer(svg, spec, t, margin, end + 26) + margin - 12
    return svg, left, y


def scale_limit(spec, values):
    largest = max(values)
    limit = spec.get("max", largest)
    if min(values) < 0 or limit < largest or ("max" in spec and limit <= 0):
        raise ValueError("Expected 0 <= value <= max and a positive max")
    return limit or 1


def draw_limits(spec, t):
    """Aligned comparison: reserve a separate value column outside each plot."""
    metrics, items = spec["metrics"], spec["items"]
    if len(metrics) not in (1, 2) or not items:
        raise ValueError("limits needs one or two metrics and at least one item")
    if any(len(item["values"]) != len(metrics) for item in items):
        raise ValueError("Each item needs one value per metric")
    if sum(bool(item.get("highlight")) for item in items) > 1:
        raise ValueError("Only one row can be highlighted")

    margin, gutter, pitch = 32, 34, 54
    label_width = max(90, max(text_w(it["label"], F_N) for it in items) * 1.15 + 24)
    # Each metric has its own scale. Keep the columns on a shared row grid.
    plot_min = 230 if len(metrics) == 2 else 380
    columns = []
    for i, metric in enumerate(metrics):
        numbers = [it["values"][i] for it in items]
        limit = metric["limit"]
        if not all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for v in [*numbers, limit]):
            raise ValueError("Expected finite non-negative values and limits")
        maximum = scale_limit(metric, numbers + [limit])
        if not math.isfinite(maximum):
            raise ValueError("Scale maximum must be finite")
        unit = metric.get("unit", "")
        heading = metric["label"] + (f" ({unit})" if unit else "")
        cap = f"上限 {limit}"
        labels = [str(v) for v in numbers]
        reserved = max(text_w(v, F_N, mono=True) for v in labels) * 1.1 + 24
        width = max(plot_min + reserved, text_w(heading, F_N) * 1.15 + text_w(cap, F_N) * 1.1 + 32)
        columns.append((heading, cap, labels, width, reserved, maximum))

    required = label_width + sum(c[3] for c in columns) + gutter * (len(metrics) - 1)
    inner = max(required, caption_width(spec, t))
    svg = Svg(inner + 2 * margin, 0, t)
    top = header(svg, spec, t, margin, margin)
    y0 = top + 42
    bottom = y0 + len(items) * pitch
    svg.add(f'<path d="M{margin} {y0-4}h{inner:.1f}" stroke="{t["grid"]}"/>')
    for j, item in enumerate(items):
        y = y0 + j * pitch
        hi = item.get("highlight")
        if hi:
            svg.add(f'<rect x="{margin-12}" y="{y+3}" width="{inner+24:.1f}" height="{pitch-6}" '
                    f'rx="8" fill="{t["accent_bg"]}" fill-opacity="0.32"/>')
        svg.text(margin, y + pitch/2 + 5, item["label"], F_N, t["accent_text"] if hi else t["text"],
                 700 if hi else 500)

    x = margin + label_width
    for i, (heading, cap, labels, width, reserved, maximum) in enumerate(columns):
        width += (inner - required) / len(columns)
        plot = width - reserved
        svg.text(x, top + 20, heading, F_N, t["text"], 600)
        svg.text(x + width, top + 20, cap, F_N, t["text2"], 500, "end")
        for j, item in enumerate(items):
            y = y0 + j * pitch + pitch/2
            hi = item.get("highlight")
            fill = t["accent"] if hi else t["bar"]
            length = plot * item["values"][i] / maximum
            svg.add(f'<rect x="{x:.1f}" y="{y-9:.1f}" width="{length:.2f}" height="18" '
                    f'rx="2" fill="{fill}" data-role="measure"/>')
            svg.text(x + width, y + 5, labels[j], F_N, t["accent_text"] if hi else t["text"],
                     700 if hi else 500, "end", mono=True, role="value")
        marker = x + plot * metrics[i]["limit"] / maximum
        svg.add(f'<line x1="{marker:.1f}" x2="{marker:.1f}" y1="{y0+4}" y2="{bottom-4}" '
                f'stroke="{t["text"]}" stroke-dasharray="3 4" data-role="limit"/>')
        x += width + gutter
    svg.h = footer(svg, spec, t, margin, bottom + 24) + margin if spec.get("note") else bottom + margin
    return svg.render(spec.get("alt", spec.get("title", "")))


def draw_bars(spec, t):
    items = spec["items"]
    values = [it["value"] for it in items]
    vmax = scale_limit(spec, values)
    area = spec.get("bar_width", 440)
    unit = spec.get("unit", "")
    mono = t["label_font"] == "mono"
    labels = []
    largest = max(values)
    for it in items:
        suffix = unit if it["value"] == largest or t is not TOKENS["cursor"] else ""
        label = str(it.get("display", f'{it["value"]:g}'))
        labels.append(label if label.rstrip().endswith(suffix.strip()) else label + suffix)
    comparison = spec.get("comparison")
    bh, pitch = 22, 52
    last = pitch * (len(items) - 1) + bh
    svg, x0, y = chart_frame(spec, t, [it["label"] for it in items], labels, area,
                             42 + last + (50 if comparison else 10))
    top = y + 42
    # The origin and the end of the scale always coincide with the plotted lengths.
    divisions = 5 if area >= 320 and vmax % 5 == 0 else (4 if area >= 320 else 2)
    for i in range(divisions + 1):
        x = x0 + area * i / divisions
        svg.text(x, y + 12, f"{vmax * i / divisions:g}", F_S, t["text2"], 500, "middle", mono=True)
        svg.add(f'<path d="M{x:.1f} {y+23} V{top+last+9}" stroke="{t["grid"]}" '
                f'stroke-dasharray="{"3 4" if i else "none"}" data-role="grid"/>')
    for k, (it, label) in enumerate(zip(items, labels)):
        y = top + k * pitch
        hi = it.get("highlight")
        fill = t["accent"] if hi else t["bar"]
        if t is TOKENS["openai"] and not hi and it.get("baseline"):
            fill = t["accent_light"]
        bw = area * it["value"] / vmax
        svg.text(x0 - 18, y + bh / 2 + 5, it["label"], F_N, t["text"] if hi else t["text2"],
                 700 if hi else 500, "end")
        svg.add(f'<rect x="{x0:.1f}" y="{y}" width="{bw:.2f}" height="{bh}" rx="3" fill="{fill}" '
                f'data-role="{"accent-bar" if hi else "bar"}"/>')
        svg.text(x0 + bw + 12, y + bh / 2 + 5, label, F_N, t["accent_text"] if hi else t["text"],
                 700 if hi else 500, mono=mono)
    if comparison:
        highlights = [it for it in items if it.get("highlight")]
        if len(highlights) != 1 or len(items) < 2:
            raise ValueError("comparison needs one highlighted item and a baseline")
        focus = highlights[0]
        others = [it for it in items if it is not focus]
        base = next((it for it in others if it.get("baseline")), others[0])
        x1, x2 = sorted(x0 + area * it["value"] / vmax for it in (base, focus))
        cy = top + last + 28
        color = t["accent_text"]
        svg.add(f'<path d="M{x1:.1f} {cy-6}v6 H{x2:.1f}v-6" fill="none" stroke="{color}" '
                f'stroke-width="1.4" data-role="difference"/>')
        half = text_w(comparison, F_S) * .55 + 10
        cx = max(half + 16, min((x1 + x2) / 2, svg.w - half - 16))
        svg.text(cx, cy + 20, comparison, F_S, color, 600, "middle")
    return svg.render(spec.get("alt", spec.get("title", "")))


def draw_stack(spec, t):
    rows = spec["rows"]
    area = spec.get("bar_width", 520)
    totals = [sum(s["value"] for s in r["segments"]) for r in rows]
    vmax = scale_limit(spec, totals)
    unit = spec.get("unit", "")
    labels = [str(r.get("display", f"{v:g}{unit}")) for r, v in zip(rows, totals)]
    # Pack external labels into lanes before setting the height of each row.
    plans = []
    height = 0
    bh = 38
    for row in rows:
        x, lanes, parts = 0, [], []
        for seg in row["segments"]:
            w = area * seg["value"] / vmax
            if w < 0:
                raise ValueError("Stack segments must be non-negative")
            label = seg.get("label", "")
            lw = text_w(label, F_S) * 1.1 + 16
            center, lane = x + w / 2, None
            if label and lw > w:
                center = max(lw / 2, min(area - lw / 2, center))
                # Prefer the opposite side. If both are busy, fan the labels out.
                for i, end in enumerate(lanes):
                    if end <= center - lw / 2:
                        lane = i
                        break
                if lane is None and len(lanes) >= 2:
                    i = min(range(len(lanes)), key=lanes.__getitem__)
                    if lanes[i] + lw <= area:
                        lane, center = i, lanes[i] + lw / 2
                if lane is None:
                    lane = len(lanes)
                    lanes.append(0)
                lanes[lane] = center + lw / 2
            parts.append((seg, x, w, center, lane))
            x += w
        height += 24 * ((len(lanes) + 1) // 2)
        plans.append((height, parts))
        height += bh + 24 * (len(lanes) // 2) + 32

    svg, x0, top = chart_frame(spec, t, [r["label"] for r in rows], labels, area, height - 32)
    palette = {
        "neutral": (t["bar"], t["text"], ""),
        "light": (t["grid"], t["text2"], ""),
        "accent": (t["accent"], "#ffffff", ""),
        "accent-soft": (t["accent_bg"], t["accent_text"], f' stroke="{t["accent"]}"'),
        "ghost": ("none", t["text2"], f' stroke="{t["muted"]}" stroke-dasharray="4 4"'),
    }
    for r, total, label, (dy, parts) in zip(rows, totals, labels, plans):
        y = top + dy
        svg.text(x0 - 18, y + bh / 2 + 5, r["label"], F_N, t["text"], 700, "end")
        if total < vmax:
            svg.add(f'<path d="M{x0:.1f} {y+bh-1}h{area}v-{bh-2}" stroke="{t["grid"]}" '
                    f'stroke-dasharray="3 4" fill="none" data-role="extent"/>')
        for seg, dx, w, center, lane in parts:
            x = x0 + dx
            tone = seg.get("tone", "neutral")
            fill, tc, st = palette[tone]
            gap = min(2, w * .08) if len(parts) > 1 else 0
            svg.add(f'<rect x="{x + gap/2:.2f}" y="{y}" width="{w - gap:.2f}" height="{bh}" rx="3" '
                    f'fill="{fill}"{st} data-role="segment"/>')
            if not seg.get("label"):
                continue
            ty = y + bh / 2 + 4
            if lane is not None:
                sign = 1 if lane % 2 else -1
                edge = y + (bh if sign == 1 else 0)
                end = edge + sign * (10 + 24 * (lane // 2))
                ty = end + (14 if sign == 1 else -5)
                tc = t["accent_text"] if tone.startswith("accent") else t["text2"]
                svg.add(f'<path d="M{x+w/2:.1f} {edge} L{x0+center:.1f} {end}" stroke="{tc}" '
                        f'fill="none" data-role="leader"/>')
            svg.text(x0 + center, ty, seg["label"], F_S, tc, 600, "middle")
        svg.text(x0 + area * total / vmax + 12, y + bh / 2 + 5, label, F_N,
                 t["accent_text"] if r.get("highlight") else t["text"], 700, mono=t["label_font"] == "mono")
    return svg.render(spec.get("alt", spec.get("title", "")))


def draw_sequence(spec, t):
    """Each arrow represents one message. Spacing shows order, not elapsed time."""
    actors, messages = spec["actors"], spec["messages"]
    if len(set(actors)) != len(actors) or len(actors) < 2 or not messages:
        raise ValueError("sequence needs distinct actors and at least one message")
    index = {actor: i for i, actor in enumerate(actors)}
    lane = max(174, max(text_w(a, F_N) for a in actors) * 1.1 + 56)
    for message in messages:
        source, target = message["from"], message["to"]
        if source not in index or target not in index or source == target:
            raise ValueError("Each message needs two distinct, known actors")
        span = abs(index[source] - index[target])
        lane = max(lane, (text_w(message["label"], F_N) * 1.1 + 44) / span)
    margin = 32
    width = max(lane * len(actors), caption_width(spec, t)) + 2 * margin
    svg = Svg(width, 0, t)
    top = header(svg, spec, t, margin, margin)
    end = top + 58 + len(messages) * 58
    centers = {}
    for name, i in index.items():
        cx = width / 2 + (i - (len(actors) - 1) / 2) * lane
        centers[name] = cx
        svg.add(f'<path d="M{cx:.1f} {top+40} V{end}" stroke="{t["muted"]}" '
                'stroke-dasharray="4 5" data-role="lifeline"/>')
        svg.add(f'<rect x="{cx-lane/2+12:.1f}" y="{top}" width="{lane-24:.1f}" height="40" '
                f'rx="{min(t["radius"], 20)}" fill="{t["node"]}" stroke="{t["container_stroke"]}"/>')
        svg.text(cx, top + 26, name, F_N, t["text"], 600, "middle")
    colors = {"n": t["text2"], "a": t["accent"]}
    arrow_defs(svg, colors)
    for i, message in enumerate(messages):
        x1, x2 = centers[message["from"]], centers[message["to"]]
        y = top + 96 + i * 58
        key = "a" if message.get("highlight") else "n"
        dash = ' stroke-dasharray="5 4"' if message.get("return") else ""
        svg.add(f'<path d="M{x1:.1f} {y} H{x2:.1f}" stroke="{colors[key]}" stroke-width="1.6"'
                f'{dash} marker-end="url(#arr-{key})" data-role="message"/>')
        label = message["label"]
        lw = text_w(label, F_N) * 1.1 + 16
        cx = (x1 + x2) / 2
        svg.add(f'<rect x="{cx-lw/2:.1f}" y="{y-27}" width="{lw:.1f}" height="24" fill="{t["bg"]}"/>')
        svg.text(cx, y - 10, label, F_N, t["accent_text"] if key == "a" else t["text"],
                 600 if key == "a" else 400, "middle")
    svg.h = footer(svg, spec, t, margin, end + 24) + margin if spec.get("note") else end + margin
    return svg.render(spec.get("alt", spec.get("title", "")))


def build(spec, style, out_dir, stem):
    t = TOKENS[style]
    os.makedirs(out_dir, exist_ok=True)
    kind = spec.get("kind", "flow")
    written = []
    if kind == "series":
        for i, step in enumerate(spec["steps"], 1):
            step["index"] = i
            svg = draw_flow(spec, t, step)
            p = os.path.join(out_dir, f"{stem}-{i}.svg")
            open(p, "w", encoding="utf-8").write(svg)
            written.append(p)
        return written
    fn = {"flow": draw_flow, "sequence": draw_sequence, "bars": draw_bars,
          "limits": draw_limits, "stack": draw_stack}[kind]
    p = os.path.join(out_dir, f"{stem}.svg")
    open(p, "w", encoding="utf-8").write(fn(spec, t))
    return [p]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec", nargs="?", help="JSON 规格文件；可以是单个对象，也可以是对象数组")
    ap.add_argument("-o", "--out", default="figures", help="输出目录")
    ap.add_argument("--style", choices=sorted(TOKENS), help="覆盖 spec 里的 style")
    ap.add_argument("--tokens", choices=sorted(TOKENS), help="打印某风格的色板后退出")
    a = ap.parse_args()
    if a.tokens:
        print(json.dumps(TOKENS[a.tokens], ensure_ascii=False, indent=2))
        return
    if not a.spec:
        ap.print_help()
        sys.exit(1)
    data = json.load(open(a.spec, encoding="utf-8"))
    specs = data if isinstance(data, list) else [data]
    base = os.path.splitext(os.path.basename(a.spec))[0]
    for k, s in enumerate(specs, 1):
        style = a.style or s.get("style", "claude")
        stem = s.get("name") or (base if len(specs) == 1 else f"{base}-{k}")
        for p in build(s, style, a.out, stem):
            print(p)


if __name__ == "__main__":
    main()
