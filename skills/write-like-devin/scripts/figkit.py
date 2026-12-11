#!/usr/bin/env python3
"""figkit: 用一份 JSON 规格，按 Claude / OpenAI / Cursor / Devin 四种配图风格出 SVG。

只用标准库。四种图：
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
import os
import sys
from xml.sax.saxutils import escape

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
def header(svg, spec, t, x, y, width):
    """在 (x, y) 处画标题区，返回标题区下沿的 y。"""
    title = spec.get("title")
    show = spec.get("title_in_image", t["title_in_image"])
    if not title or not show:
        return y
    svg.text(x, y + 22, title, FONT_SIZES["title"], t["text"], 700, role="title")
    yy = y + 22
    if t.get("pill") and spec.get("metric"):
        tw = text_w(title, FONT_SIZES["title"]) + 12
        m = spec["metric"]
        pw = text_w(m, F_S, mono=True) + 18
        svg.add(f'<rect x="{x + tw:.1f}" y="{y + 6:.1f}" width="{pw:.1f}" height="22" rx="11" '
                f'fill="{t["node"]}" data-role="pill"/>')
        svg.text(x + tw + pw / 2, y + 21, m.upper(), F_S, t["muted"], 500, "middle", mono=True)
    if spec.get("subtitle"):
        yy += 24
        svg.text(x, yy, spec["subtitle"], F_N, t["text2"], 400, role="subtitle")
    return yy + 22


def footer(svg, spec, t, x, y):
    note = spec.get("note")
    if not note:
        return y
    svg.text(x, y + 16, note, F_S, t["muted"] if t is TOKENS["devin"] else t["text2"], role="note")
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
    return w, h


def draw_node(svg, n, x, y, w, h, t):
    tone = n.get("tone", "accent" if n.get("highlight") else "normal")
    r = min(t["radius"], h / 2)
    fill, stroke, sw = t["node"], t["node_stroke"], t["node_stroke_w"]
    name_c, sub_c, dash = t["text"], t["text2"], ""
    if tone == "accent":
        fill, stroke, sw = t["accent_bg"], t["accent"], 1.5
        sub_c = t["accent_text"]
    elif tone == "dark":
        fill, stroke, sw = t["dark"], "none", 0
        name_c, sub_c = t["bg"], t["muted"]
    elif tone == "ghost":
        fill, stroke, sw = "none", t["muted"], 1
        name_c, sub_c, dash = t["muted"], t["muted"], ' stroke-dasharray="4 4"'
    elif tone == "done":   # 系列图里已经讲过的步骤：退成灰
        fill, stroke, sw = t["node"], t["node_stroke"], t["node_stroke_w"]
        name_c, sub_c = t["text2"], t["muted"]
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke != "none" and sw else ""
    svg.add(f'<g data-role="node" data-id="{escape(n["id"])}">')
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


def arrow_defs(svg, t, colors):
    for name, c in colors.items():
        svg.defs.append(f'<marker id="arr-{name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" '
                        f'markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" '
                        f'fill="{c}"/></marker>')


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
    pad_top = 30 if groups else 0
    col_x, acc = [], 0.0
    for c in range(ncol):
        col_x.append(acc)
        acc += col_w[c] + gx
    row_y, acc2 = [], 0.0
    for r in range(nrow):
        row_y.append(acc2)
        acc2 += row_h[r] + gy + (pad_top if r > 0 else 0)
    for n in nodes:
        n["_x"] = col_x[n["col"]] + (col_w[n["col"]] - n["_w"]) / 2
        n["_y"] = row_y[n["row"]] + (row_h[n["row"]] - n["_h"]) / 2
    return acc - gx, acc2 - gy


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
    head_h = 0
    probe = Svg(10, 10, t)
    yy = header(probe, spec, t, M, M, gw)
    head_h = yy - M
    off_x = M + (gpad if groups else 0)
    off_y = M + head_h + (gpad + 30 if groups else 0) + (8 if head_h else 0)
    W = gw + 2 * M + (2 * gpad if groups else 0)
    title_w = text_w(spec.get("title", ""), FONT_SIZES["title"]) + 2 * M + 120 \
        if spec.get("title_in_image", t["title_in_image"]) else 0
    sub_w = text_w(spec.get("subtitle", ""), F_N) + 2 * M \
        if spec.get("title_in_image", t["title_in_image"]) else 0
    note_w = text_w(spec.get("note", ""), F_S) + 2 * M
    W = max(W, title_w, sub_w, note_w, spec.get("min_width", 0))
    extra_x = (W - (gw + 2 * M + (2 * gpad if groups else 0))) / 2 if spec.get("center", True) else 0
    off_x += extra_x
    H = off_y + gh + (gpad if groups else 0) + M + (26 if spec.get("note") else 0)
    svg = Svg(W, H, t)
    header(svg, spec, t, M, M, gw)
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
        fill = t["container"] if t["container"] != "none" else "none"
        if t is TOKENS["openai"] and gi % 2 == 1:
            fill = t.get("container2", fill)
        cs = t["container_stroke"]
        st = f' stroke="{cs}" stroke-width="1"' if cs != "none" else ""
        if all(n.get("tone") == "ghost" for n in mem):
            # 系列图里还没讲到的那一层：只留虚线轮廓，不铺底色
            fill, st = "none", f' stroke="{t["muted"]}" stroke-width="1" stroke-dasharray="4 4"'
        if t is TOKENS["claude"] or t is TOKENS["cursor"]:
            st += ' stroke-dasharray="0"'
        svg.add(f'<rect x="{x0:.1f}" y="{y0:.1f}" width="{x1 - x0:.1f}" height="{y1 - y0:.1f}" '
                f'rx="{min(t["radius"], 14) + 4}" fill="{fill}"{st} data-role="container"/>')
        mono = t["label_font"] == "mono"
        lab = case(g["label"], "upper") if mono or t["label_case"] == "upper-small" else g["label"]
        svg.text(x0 + 14, y0 + 19, lab, F_S, t["text2"], 600, mono=mono,
                 spacing="0.06em" if (mono or t["label_case"] == "upper-small") else None)
    colors = {"n": t["line"], "a": t["accent"], "g": t["muted"]}
    arrow_defs(svg, t, colors)
    for e in spec.get("edges", []):
        a, b = byid[e["from"]], byid[e["to"]]
        key = "a" if e.get("highlight") else ("g" if e.get("ghost") else "n")
        col = colors[key]
        dash = ' stroke-dasharray="5 5"' if e.get("dashed") or e.get("ghost") else ""
        ax, ay = a["_x"] + a["_w"] / 2, a["_y"] + a["_h"] / 2
        bx, by = b["_x"] + b["_w"] / 2, b["_y"] + b["_h"] / 2
        if a["row"] == b["row"]:
            sx = a["_x"] + a["_w"] if bx > ax else a["_x"]
            ex = b["_x"] if bx > ax else b["_x"] + b["_w"]
            y = ay + e.get("offset", 0)
            d = f"M{sx:.1f},{y:.1f} L{ex - (2 if bx > ax else -2):.1f},{y:.1f}"
            lx, ly = (sx + ex) / 2, y - 14
        elif a["col"] == b["col"]:
            sy = a["_y"] + a["_h"] if by > ay else a["_y"]
            ey = b["_y"] if by > ay else b["_y"] + b["_h"]
            x = ax + e.get("offset", 0)
            d = f"M{x:.1f},{sy:.1f} L{x:.1f},{ey - (2 if by > ay else -2):.1f}"
            lx, ly = x, (sy + ey) / 2
        else:
            # 直角折线：先竖后横（从上往下的流程更常见）
            sy = a["_y"] + a["_h"] if by > ay else a["_y"]
            ex = b["_x"] if bx > ax else b["_x"] + b["_w"]
            d = f"M{ax:.1f},{sy:.1f} L{ax:.1f},{by:.1f} L{ex - (2 if bx > ax else -2):.1f},{by:.1f}"
            lx, ly = (ax + ex) / 2, by - 14
        if e.get("back"):
            # 回路：从 a 下方绕回 b 下方，虚线
            yb = max(a["_y"] + a["_h"], b["_y"] + b["_h"]) + 30
            d = (f"M{ax:.1f},{a['_y'] + a['_h']:.1f} L{ax:.1f},{yb:.1f} L{bx:.1f},{yb:.1f} "
                 f"L{bx:.1f},{b['_y'] + b['_h'] + 2:.1f}")
            dash = ' stroke-dasharray="5 5"'
            lx, ly = (ax + bx) / 2, yb
        sw = 1.6 if key == "a" else 1.2
        svg.add(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{sw}"{dash} '
                f'marker-end="url(#arr-{key})" data-role="edge"/>')
        edge_label(svg, lx, ly, e.get("label", ""), t)
    for n in nodes:
        draw_node(svg, n, n["_x"], n["_y"], n["_w"], n["_h"], t)
    footer(svg, spec, t, M, H - M - 4)
    return svg.render(spec.get("alt", spec.get("title", "")))


# ---------------------------------------------------------------------------
# bars：横向条形图，只强调一根，数值直接标在柱子末端
# ---------------------------------------------------------------------------
def draw_bars(spec, t):
    items = spec["items"]
    M = 36
    unit = spec.get("unit", "")
    lab_w = max(text_w(i["label"], F_N) for i in items) + 16
    bar_area = spec.get("bar_width", 420)
    vmax = spec.get("max", max(i["value"] for i in items))
    bh, gap = 26, 14
    probe = Svg(10, 10, t)
    head = header(probe, spec, t, M, M, 0) - M
    W = M * 2 + lab_w + bar_area + 90
    show_t = spec.get("title_in_image", t["title_in_image"])
    if show_t:
        W = max(W, text_w(spec.get("title", ""), FONT_SIZES["title"]) + 2 * M + 140,
                text_w(spec.get("subtitle", ""), F_N) + 2 * M)
    W = max(W, text_w(spec.get("note", ""), F_S) + 2 * M)
    top = M + head + (12 if head else 0)
    H = top + len(items) * (bh + gap) - gap + M + (26 if spec.get("note") else 0)
    svg = Svg(W, H, t)
    header(svg, spec, t, M, M, 0)
    x0 = M + lab_w
    if t is TOKENS["openai"]:
        svg.add(f'<line x1="{x0}" y1="{top - 6}" x2="{x0}" y2="{top + len(items) * (bh + gap) - gap + 6}" '
                f'stroke="{t["grid"]}" stroke-width="1"/>')
    for k, it in enumerate(items):
        y = top + k * (bh + gap)
        hi = it.get("highlight")
        fill = t["accent"] if hi else t["bar"]
        if t is TOKENS["openai"] and not hi and it.get("baseline"):
            fill = t["accent_light"]
        bw = max(2, bar_area * it["value"] / vmax)
        svg.text(x0 - 12, y + bh / 2 + 5, it["label"], F_N, t["text"] if hi else t["text2"],
                 700 if hi else 400, "end")
        r = 3 if t is not TOKENS["openai"] else 2
        svg.add(f'<rect x="{x0}" y="{y}" width="{bw:.1f}" height="{bh}" rx="{r}" fill="{fill}" '
                f'data-role="{"accent-bar" if hi else "bar"}"/>')
        val = it.get("display", f'{it["value"]:g}')
        is_max = it["value"] == max(i["value"] for i in items)
        if unit and (is_max or t is not TOKENS["cursor"]):
            val = f"{val}{unit}"
        mono = t["label_font"] == "mono"
        svg.text(x0 + bw + 8, y + bh / 2 + 5, val, F_N, t["accent_text"] if hi else t["text2"],
                 700 if hi else 500, mono=mono)
    footer(svg, spec, t, M, H - M - 4)
    return svg.render(spec.get("alt", spec.get("title", "")))


# ---------------------------------------------------------------------------
# stack：堆叠条，适合「压缩前 / 压缩后」「一个请求由哪几块组成」
# ---------------------------------------------------------------------------
def draw_stack(spec, t):
    rows = spec["rows"]
    M = 36
    lab_w = max(text_w(r["label"], F_N) for r in rows) + 18
    area = spec.get("bar_width", 560)
    vmax = spec.get("max", max(sum(s["value"] for s in r["segments"]) for r in rows))
    bh, gap = 40, 58
    probe = Svg(10, 10, t)
    head = header(probe, spec, t, M, M, 0) - M
    unit = spec.get("unit", "")
    W = M * 2 + lab_w + area + 110
    if spec.get("title_in_image", t["title_in_image"]):
        W = max(W, text_w(spec.get("title", ""), FONT_SIZES["title"]) + 2 * M + 140,
                text_w(spec.get("subtitle", ""), F_N) + 2 * M)
    W = max(W, text_w(spec.get("note", ""), F_S) + 2 * M)
    top = M + head + (16 if head else 0) + 18
    H = top + len(rows) * (bh + gap) - gap + 22 + M + (26 if spec.get("note") else 0)
    svg = Svg(W, H, t)
    header(svg, spec, t, M, M, 0)
    x0 = M + lab_w
    for k, r in enumerate(rows):
        y = top + k * (bh + gap)
        svg.text(x0 - 12, y + bh / 2 + 5, r["label"], F_N, t["text"], 700, "end")
        x = x0
        last_below = -1e9
        for s in r["segments"]:
            w = area * s["value"] / vmax
            tone = s.get("tone", "neutral")
            if tone == "accent":
                fill, tc, st = t["accent"], "#ffffff", ""
            elif tone == "accent-soft":
                fill, tc, st = t["accent_bg"], t["accent_text"], f' stroke="{t["accent"]}" stroke-width="1"'
            elif tone == "ghost":
                fill, tc, st = "none", t["muted"], f' stroke="{t["muted"]}" stroke-dasharray="4 4"'
            elif tone == "light":
                fill, tc, st = t["grid"], t["text2"], ""
            else:
                fill, tc, st = t["bar"], t["text"], ""
            svg.add(f'<rect x="{x + 1:.1f}" y="{y}" width="{max(w - 2, 1):.1f}" height="{bh}" rx="3" '
                    f'fill="{fill}"{st} data-role="segment"/>')
            lab = s.get("label", "")
            if lab:
                if text_w(lab, F_S) + 14 < w:
                    svg.text(x + w / 2, y + bh / 2 + 4.5, lab, F_S, tc, 600, "middle")
                else:
                    # 窄段：标在条外，上下交替，避免两个小标签撞在一起
                    lw = text_w(lab, F_S)
                    cx = x + w / 2
                    side = "below" if cx - lw / 2 > last_below + 6 else "above"
                    if side == "below":
                        svg.text(cx, y + bh + 17, lab, F_S, t["text2"], 500, "middle")
                        last_below = cx + lw / 2
                    else:
                        col = t["accent_text"] if tone in ("accent", "accent-soft") else t["text2"]
                        svg.add(f'<line x1="{cx:.1f}" y1="{y - 3}" x2="{cx:.1f}" y2="{y - 9}" stroke="{col}" stroke-width="1"/>')
                        svg.text(cx, y - 13, lab, F_S, col, 600, "middle")
            x += w
        tot = r.get("display", f'{sum(s["value"] for s in r["segments"]):g}{unit}')
        svg.text(x + 10, y + bh / 2 + 5, tot, F_N, t["accent_text"] if r.get("highlight") else t["text2"],
                 700, mono=t["label_font"] == "mono")
    footer(svg, spec, t, M, H - M - 4)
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
    fn = {"flow": draw_flow, "bars": draw_bars, "stack": draw_stack}[kind]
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
