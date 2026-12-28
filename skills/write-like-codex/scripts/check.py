#!/usr/bin/env python3
"""check: 把配图渲染成 PNG 给你（和模型）看，并按四家共同规则自查；也能粗查文章。

  python3 check.py fig  图.svg [图2.svg ...] --style claude [--png-dir out] [--allow-categories]
  python3 check.py article 文章.md [--kind design]
  python3 check.py facts 文章.md --figs figures/*.svg [--video video.json] [--table 自检表.md] [--renamed 旧名=新名]
  python3 check.py video video/video.mp4 --spec video.json

fig 做三件事：
  1. 渲染成 PNG（依次尝试：本机 Chrome/Edge 无头模式 → playwright → cairosvg → rsvg-convert），
     渲染出来的 PNG 一定要打开看一眼，数字检查替代不了眼睛。
  2. 量面积：底色占比、强调色占比、深色占比、有没有第二种彩色（需要 Pillow）。
  3. 查结构：节点里超过两行字、有图例、字号超过四档、标题是否给出具体结论。

渲染器都没有时只做第 3 步，并提示你手动截图检查。

article 粗查小标题、开头、段落长度、套话，以及中文里的 AI 味：「不是…而是」、排比、填充语、
每段粗体起头、中英文和数字之间没空格。--kind design 用于方案、设计、规范、手册：不要求结论式
小标题和开头的数字，另外查正文里的「你」。

facts 列出正文、图、视频字幕里的数字和说法，找出图或视频里有、正文里没有的数字和英文名称，
列出疑似黑话、没解释的缩写、否定判断和没有数字的快慢比较，查改名后旧名是否还在，打印「主线视图」（目录 + 每段第一句）和「突出视图」（标题、加粗、
提示框、图），统计每屏突出了几处，并生成自检表草稿。
规则见 references/facts-and-flow.md。

video 读视频的时长和尺寸，在每个场景中间抽一帧量颜色，查字幕长度和阅读速度，拼一张联系表。
规则见 references/video.md。
"""
import argparse
import colorsys
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
try:
    from figkit import TOKENS, text_w
except Exception:  # pragma: no cover
    TOKENS = {}

NS = "{http://www.w3.org/2000/svg}"
CJK = re.compile(r"[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]")

CHROME_CANDIDATES = [
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
]


def find_chrome():
    for c in CHROME_CANDIDATES:
        p = shutil.which(c) or (c if os.path.exists(c) else None)
        if p:
            return p
    for p in glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium*/chrome-*/chrome")):
        return p
    return None


def svg_size(path):
    root = ET.parse(path).getroot()
    vb = root.get("viewBox")
    if vb:
        _, _, w, h = [float(v) for v in vb.replace(",", " ").split()]
        return int(w), int(h)
    return int(float(root.get("width", 800))), int(float(root.get("height", 600)))


def cjk_font():
    if not shutil.which("fc-list"):
        return None
    try:
        out = subprocess.run(["fc-list", ":lang=zh", "family"], capture_output=True, text=True).stdout
    except Exception:
        return None
    fams = [l.split(",")[0].strip() for l in out.splitlines() if l.strip()]
    for pref in ("PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC",
                 "Microsoft YaHei", "WenQuanYi Zen Hei"):
        if pref in fams:
            return pref
    return fams[0] if fams else None


def render(path, png, scale=2):
    """返回所用的渲染器名字，失败返回 None。"""
    w, h = svg_size(path)
    chrome = find_chrome()
    if chrome:
        html = tempfile.NamedTemporaryFile("w", suffix=".html", delete=False, encoding="utf-8")
        svg = open(path, encoding="utf-8").read()
        html.write(f"<!doctype html><meta charset=utf-8><style>html,body{{margin:0;background:#fff}}"
                   f"</style>{svg}")
        html.close()
        try:
            subprocess.run([chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars",
                            f"--force-device-scale-factor={scale}", f"--window-size={w},{h}",
                            f"--screenshot={os.path.abspath(png)}", "file://" + html.name],
                           capture_output=True, timeout=60)
            if os.path.exists(png) and os.path.getsize(png) > 0:
                return "chrome"
        except Exception:
            pass
    try:
        from playwright.sync_api import sync_playwright  # noqa
        with sync_playwright() as p:
            b = p.chromium.launch()
            pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=scale)
            pg.goto("file://" + os.path.abspath(path))
            pg.screenshot(path=png)
            b.close()
        return "playwright"
    except Exception:
        pass
    try:
        import cairosvg
        svg = open(path, encoding="utf-8").read()
        font = cjk_font()
        if font and CJK.search(svg):
            # cairosvg 不做字体回退：含中文时统一换成一款中文字体，只影响预览
            svg = re.sub(r'font-family="[^"]*"', f'font-family="{font}"', svg)
        cairosvg.svg2png(bytestring=svg.encode("utf-8"), write_to=png, scale=scale)
        return "cairosvg"
    except Exception:
        pass
    if shutil.which("rsvg-convert"):
        r = subprocess.run(["rsvg-convert", "-z", str(scale), "-o", png, path], capture_output=True)
        if r.returncode == 0:
            return "rsvg-convert"
    return None


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def area_stats(png, tok):
    try:
        from PIL import Image
    except ImportError:
        return None
    im = Image.open(png).convert("RGB")
    im.thumbnail((480, 480))
    px = list(im.get_flattened_data() if hasattr(im, "get_flattened_data") else im.getdata())
    n = len(px)
    bg = hexrgb(tok["bg"])
    acc = hexrgb(tok["accent"])
    acc_bg = hexrgb(tok["accent_bg"])
    ah = colorsys.rgb_to_hsv(*[c / 255 for c in acc])[0]
    near = lambda a, b, d: sum((x - y) ** 2 for x, y in zip(a, b)) <= d * d
    acc_l = hexrgb(tok["accent_light"]) if tok.get("accent_light") else None
    c = {"bg": 0, "white": 0, "accent": 0, "accent_tint": 0, "accent_light": 0, "dark": 0, "other_color": 0}
    cats = [hexrgb(x) for x in tok.get("cat", [])]
    for p in px:
        h, s, v = colorsys.rgb_to_hsv(*[x / 255 for x in p])
        lum = 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
        if near(p, bg, 10):
            c["bg"] += 1
        elif min(p) >= 228 and s < 0.12:
            c["white"] += 1          # 白和很浅的浅底（容器淡彩）都算「不说话」的面积
        elif near(p, acc_bg, 6):
            c["accent_tint"] += 1
        elif acc_l and near(p, acc_l, 14):
            c["accent_light"] += 1   # 同色相浅色：OpenAI 的基线、Devin 的高亮路径，不算强调
        elif s > 0.28 and v > 0.25 and min(abs(h - ah), 1 - abs(h - ah)) < 0.05:
            c["accent"] += 1
        elif lum < 60:
            c["dark"] += 1
        elif s > 0.35 and v > 0.3:
            c["other_color"] += 1
    return {k: round(v * 100 / n, 2) for k, v in c.items()}


def line_over_labels(root):
    """Flag straight reference lines drawn over plain, untransformed SVG text."""
    if not TOKENS:
        return []
    labels, issues = [], []

    def visit(element, size, anchor):
        if (element.tag in (NS + "defs", NS + "symbol") or "transform" in element.attrib
                or element.get("display") == "none" or element.get("visibility") == "hidden"):
            return
        size = element.get("font-size", size)
        anchor = element.get("text-anchor", anchor)
        if element.tag == NS + "text" and not len(element) and element.text:
            try:
                x, y = float(element.get("x", 0)), float(element.get("y", 0))
                px = float(size.removesuffix("px"))
            except (ValueError, AttributeError):
                return
            width = text_w(element.text, px)
            left = x - width * {"middle": .5, "end": 1}.get(anchor, 0)
            labels.append((left + 2, left + width - 2, y - .75 * px, y - .1 * px, element.text))
        if element.tag == NS + "line" and element.get("stroke") != "none":
            try:
                a, b, c, d = (float(element.get(k, 0)) for k in ("x1", "y1", "x2", "y2"))
            except ValueError:
                return
            for left, right, top, bottom, label in labels:
                vertical = a == c and left < a < right and min(b, d) < top and max(b, d) > bottom
                horizontal = b == d and top < b < bottom and min(a, c) < left and max(a, c) > right
                if vertical or horizontal:
                    issues.append(f"直线可能压住「{label}」：请核对渲染图，把数字移到线外")
        for child in element:
            visit(child, size, anchor)

    visit(root, "16", "start")
    return issues


def lint_svg(path, allow_legend=False):
    issues, info = [], {}
    root = ET.parse(path).getroot()
    issues.extend(line_over_labels(root))
    sizes = set()
    for el in root.iter(NS + "text"):
        if el.get("font-size"):
            sizes.add(el.get("font-size"))
    info["font_sizes"] = sorted(sizes, key=float)
    if len(sizes) > 4:
        issues.append(f"字号有 {len(sizes)} 档（{', '.join(info['font_sizes'])}），规则是标题、名字、注释三档，最多再加一档标签")
    for g in root.iter(NS + "g"):
        if g.get("data-role") == "node":
            texts = [t for t in g.iter(NS + "text")]
            if len(texts) > 2:
                issues.append(f"节点 {g.get('data-id')} 里有 {len(texts)} 行字，最多两行（粗体名字 + 一行灰字）")
    blob = ET.tostring(root, encoding="unicode")
    if not allow_legend and re.search(r'data-role="legend"|>图例<|>Legend<', blob):
        issues.append("有图例：能直接标在图形旁边的，就别用图例（编码超过三种才用；变更图加 --allow-categories）")
    unspaced = sorted({u for el in root.iter(NS + "text") for u in _unspaced("".join(el.itertext()))})
    if unspaced:
        issues.append("图里中英文、数字之间没空格：" + "、".join(f"「{u}」" for u in unspaced[:6]))
    title = subtitle = None
    for el in root.iter(NS + "text"):
        if el.get("data-role") == "title":
            title = "".join(el.itertext())
        if el.get("data-role") == "subtitle":
            subtitle = "".join(el.itertext())
    info["title"], info["subtitle"] = title, subtitle
    info["style"] = root.get("data-style")
    if title is not None:
        concl = (title or "") + " " + (subtitle or "")   # OpenAI 标题写结论；Devin 副标题写结论
        if not re.search(r"\d|[一二两三四五六七八九十百千万半倍]", concl):
            issues.append("图内结论句（标题或副标题）没有数字：数据图核对数值，机制图可用具体条件和结果")
        if not subtitle and len(title) <= 8:
            issues.append("图内标题太短，像主题词，不像结论句")
    alt = root.find(NS + "title")
    info["alt"] = alt.text if alt is not None else None
    if not info["alt"]:
        issues.append("没有 <title>/aria-label：给图写一句有证据的 alt（Cursor、Devin 都靠 alt 说结论）")
    return issues, info


def check_fig(paths, style, png_dir, allow_cat):
    report = []
    for p in paths:
        r = {"file": p, "issues": []}
        iss, info = lint_svg(p, allow_cat)
        tok = TOKENS.get(info.get("style") or style or "claude")
        r["issues"] += iss
        r.update(info)
        png = os.path.join(png_dir or os.path.dirname(p) or ".", os.path.splitext(os.path.basename(p))[0] + ".png")
        eng = render(p, png)
        r["renderer"] = eng
        if eng:
            r["png"] = png
            st = area_stats(png, tok) if tok else None
            r["area_pct"] = st
            if st:
                bgish = st["bg"] + st["white"]
                if bgish < 60:
                    r["issues"].append(f"底色只占 {bgish:.0f}%：底色应占 60% 以上，留白不够或容器太重")
                accent = st["accent"] + st["accent_tint"]
                if accent > 10:
                    r["issues"].append(f"强调色（含浅底）占 {accent:.1f}%：应在 10% 以内，只给一个东西")
                if accent < 0.05:
                    r["issues"].append("没有用到强调色：确认这张图要读者看的那一个东西是否已经标出（全灰架构图可忽略）")
                if st["dark"] > 6:
                    r["issues"].append(f"深色占 {st['dark']:.1f}%：深色只给小的端点，不做底板（Devin 的根节点例外）")
                if st["other_color"] > 1 and not allow_cat:
                    r["issues"].append(f"出现第二种彩色（{st['other_color']:.1f}%）：没有类别差异时只用一种强调色")
        else:
            r["issues"].append("找不到渲染器：请在浏览器里打开 SVG 截图自查，或装 cairosvg / Chrome")
        report.append(r)
    return report


BANNED = ["赋能", "抓手", "打通", "闭环", "进行了", "实现了", "如图所示", "众所周知", "随着.*的发展", "不言而喻"]

# 中文里的 AI 味：单看不算错，堆在一起就是模板腔（规则见 common-writing.md 第 4 节）
AI_PATTERNS = [
    (r"不是[^。！？\n]{1,40}?而是", "「不是…而是」立论：直接说是什么"),
    (r"不仅[^。！？\n]{1,40}?(?:更|还|也)", "「不仅…更」：只留有证据的那一半"),
    (r"不止[^。！？\n]{1,40}?更", "「不止…更」：只留有证据的那一半"),
]
FILLERS = ["值得注意的是", "需要注意的是", "值得一提的是", "简单来说", "总的来说", "总而言之", "换句话说",
           "说白了", "其实呢", "不难发现", "毋庸置疑", "让我们"]
SPACING_RE = re.compile(r"(?<=[\u4e00-\u9fff])(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])(?=[\u4e00-\u9fff])")
CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def _unspaced(text):
    """中文和英文、数字直接挨着的地方，带一点上下文。"""
    return [text[max(0, m.start() - 3):m.start() + 3].replace("*", "").strip() for m in SPACING_RE.finditer(text)]


def _prose(body):
    """去掉行内代码、链接地址、图片和 HTML 标签，只留读者读到的字。"""
    t = re.sub(r"`[^`]*`", " ", body)
    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", t)
    t = re.sub(r"\]\([^)]*\)", "]", t)
    t = re.sub(r"https?://\S+", " ", t)
    return re.sub(r"<[^>]+>", " ", t)


def _parallel(text):
    """同一个字打头的三个短分句连着出现（「更快、更稳、更省」），多半是排比。"""
    hits = []
    for sent in re.split(r"[。！？!?\n]", text):
        parts = [x.strip(" *") for x in re.split(r"[，、；,;]", sent)]
        for i in range(len(parts) - 2):
            a, b, c = parts[i:i + 3]
            if not (b and c and 0 < len(b) <= 8 and 0 < len(c) <= 8 and b[0] == c[0]):
                continue
            k = a.rfind(b[0])   # 第一项可能带着主语：「新方案更快、更稳、更省」
            if (k >= 0 and 0 < len(a) - k <= 8 and CJK_RE.match(b[0])
                    and b[0] not in "第一二三四五六七八九十每和或与及的在"):
                hits.append("、".join((a[k:], b, c)))
                break
    return hits


def _ai_flavor(prose, paras, kind):
    issues = []
    for pat, msg in AI_PATTERNS:
        for m in re.finditer(pat, prose):
            issues.append(f"{msg}：「{m.group(0)[:30]}」")
    for w in FILLERS:
        n = prose.count(w)
        if n:
            issues.append(f"填充语「{w}」{n} 处：删掉，直接说")
    for hit in _parallel(prose):
        issues.append(f"疑似排比「{hit}」：只留有数字支撑的那一项")
    leads = [p for p in paras if re.match(r"\*\*[^*]{13,}\*\*", p)]   # 「第一步：触发。」这类短标签不算
    if len(leads) >= 3:
        issues.append(f"{len(leads)} 段用粗体句起头：中文正文每段都这样写像模板，只在并列条目里用")
    un = _unspaced(prose)
    if un:
        issues.append(f"中英文、数字之间没空格 {len(un)} 处，例如：" + "、".join(f"「{u}」" for u in un[:5]))
    if kind == "design":
        n = prose.count("你")
        if n:
            issues.append(f"正文出现 {n} 次「你」：方案、设计、规范类文档用陈述句")
    return issues


def check_article(path, kind="blog"):
    text = open(path, encoding="utf-8").read()
    body = re.sub(r"```.*?```", "", text, flags=re.S)
    issues = []
    heads = re.findall(r"^(#{2,3})\s+(.+)$", body, flags=re.M)
    for lvl, h in heads if kind == "blog" else []:
        hs = re.sub(r"[`*_]", "", h).strip()
        # 短且没有数字、没有判断词的，多半是主题词（「背景」「方案」「护栏」）
        if len(hs) <= 6 and not re.search(r"\d|[是不会要能该把让靠比在有仍]", hs):
            issues.append(f"小标题「{hs}」像主题词：改成一句结论（OpenAI 研究文、Devin 功能发布可以用主题词，但该节第一句必须是结论；方案、设计类文档加 --kind design）")
    paras = [p.strip() for p in re.split(r"\n\s*\n", body)
             if p.strip() and not p.strip().startswith(("#", "|", "-", "!", ">", "*图", "<", "`"))
             and not re.match(r"\d+\.\s", p.strip())]   # 编号列表按步骤算，不按段落算
    if paras and kind == "blog":
        first = " ".join(paras[:2])
        if not re.search(r"\d", first):
            issues.append("前两段没有数字：开头应给结果和对照（发生了什么、多少、和什么比）")
    for i, p in enumerate(paras, 1):
        n = len(re.findall(r"[。！？!?]|\. ", p))
        if n > 6 or len(p) > 320:
            issues.append(f"第 {i} 段有 {n} 句、{len(p)} 字：一段只讲一件事，三到五句")
    for w in BANNED:
        for m in re.finditer(w, body):
            issues.append(f"空词或套话「{m.group(0)}」：换成具体的动作和数字")
    issues += _ai_flavor(_prose(body), paras, kind)
    if not re.search(r"局限|不适用|不成立|还没|推测|推断|边界|代价|有损|丢掉|做不到|风险", body):
        issues.append("没看到局限：单独写一段哪里不成立、哪些还没验证")
    figs = list(re.finditer(r"!\[([^\]]*)\]\(([^)]+)\)", body))
    for match in figs:
        alt, src = match.groups()
        if not alt.strip():
            issues.append(f"图 {src} 缺少 alt，请说明读者需要看出的关系")
        elif re.search(r"条形图|柱状图|折线图|散点图", alt) and not re.search(r"\d", alt):
            issues.append(f"图 {src} 的 alt 应写明对照数值和单位")
        following = body[match.end():].lstrip()
        if not following or following.startswith(("#", "![", "---")):
            issues.append(f"图 {src} 后缺少关键洞察，补一句证据对判断或行动的影响")
    return {"file": path, "headings": [h for _, h in heads], "paragraphs": len(paras), "figures": len(figs),
            "issues": issues}


# ---------------------------------------------------------------- facts：事实与自洽、连贯

JARGON = ["抓手", "颗粒度", "拉通", "沉淀", "心智", "底层逻辑", "赋能", "闭环", "打通",
          "组合拳", "落地", "赛道", "痛点", "触达", "倒逼", "反哺", "复盘一下", "方法论", "顶层设计",
          "体感", "对标"]
# 工程里有确切含义的词：可以用，但第一次出现要说清指什么
JARGON_TECH = ["链路", "对齐", "兜底", "水位", "感知"]
NEG_RE = re.compile(r"没有|不支持|做不到|无法|不能|只能|不存在|拿不到|读不了|用不了|不可能")
CMP_RE = re.compile(r"(?:更|会|变得?)(?:慢|快|贵|便宜|省|费|重|轻)|比[^，。；]{1,15}(?:慢|快|贵|便宜|省|费|重|轻)")
FIG_WORDS_OK = {"ms", "token", "tokens", "fps", "px", "p50", "p90", "p95", "p99"}
ACRO_OK = {"AI", "API", "URL", "HTTP", "HTTPS", "JSON", "SVG", "PNG", "PDF", "CPU", "GPU", "UI", "OK", "CLI",
           "SDK", "ID", "MB", "GB", "KB", "MP4", "CSV", "HTML", "CSS", "README", "PR", "SQL", "IDE", "iOS", "MAC"}
NUM_RE = re.compile(r"(?<![\w.#])(\d[\d,]*(?:\.\d+)?)\s*(%|ms|秒|分钟|小时|天|倍|万|亿|k|K|M|x|×|fps|px)?")
SENT_RE = re.compile(r"[^。！？!?\n]+[。！？!?]?")


def _nums(text):
    """把数字统一成数值再比：1,000、1k、1000 是同一个数；10 万和 100k 也是。"""
    text = re.sub(r"[(（]\d[)）]", "", text)           # (1)(2)(3) 是编号，不是数据
    mult = {"k": 1e3, "K": 1e3, "万": 1e4, "M": 1e6, "亿": 1e8}
    out = set()
    for m in NUM_RE.finditer(text):
        v = m.group(1).replace(",", "").rstrip(".")
        if not v:
            continue
        u = m.group(2) or ""
        x = float(v) * mult.get(u, 1)
        out.add(f"{x:g}" + ("%" if u == "%" else ""))
    return out


def _body(path):
    text = open(path, encoding="utf-8").read()
    text = re.sub(r"^---\n.*?\n---\n", "", text, flags=re.S)
    return re.sub(r"```.*?```", "", text, flags=re.S)


def _paragraphs(body):
    out = []
    for blk in re.split(r"\n\s*\n", body):
        b = blk.strip()
        if not b or b.startswith(("#", "|", "!", "<")):
            continue
        out.append(re.sub(r"\s*\n\s*", " ", b))
    return out


def _svg_texts(path):
    root = ET.parse(path).getroot()
    texts = ["".join(el.itertext()).strip() for el in root.iter() if el.tag in (NS + "text", NS + "title", NS + "desc")]
    return [t for t in texts if t]


def check_facts(path, figs, video, table, renamed=()):
    body = _body(path)
    prose = re.sub(r"`[^`]*`", "", body)
    issues, rows = [], []
    paras = _paragraphs(body)
    heads = re.findall(r"^(#{1,3})\s+(.+)$", body, flags=re.M)
    alts = re.findall(r"!\[([^\]]*)\]\(([^)]+)\)", body)
    text_nums = _nums(prose) | set().union(*[_nums(a) for a, _ in alts]) if alts else _nums(prose)

    # 1. 事实清单：正文里带数字的句子
    for i, p in enumerate(paras, 1):
        for s in SENT_RE.findall(re.sub(r"`[^`]*`", "", p)):
            if re.search(r"\d", s) and _nums(s):
                rows.append((s.strip()[:60], f"正文第 {i} 段", "", "待查"))
    for lvl, h in heads:
        if _nums(h):
            rows.append((h.strip()[:60], "标题", "", "待查：正文要有证据"))

    # 2. 图和视频里有、正文里没有的数字和英文名称
    fig_texts = {}
    for f in figs:
        try:
            texts = _svg_texts(f)
        except Exception as e:  # pragma: no cover
            issues.append(f"读不了 {f}：{e}")
            continue
        fn = set().union(*[_nums(t) for t in texts]) if texts else set()
        extra = sorted(fn - text_nums)
        if extra:
            issues.append(f"{os.path.basename(f)} 里有、正文没有的数字：{', '.join(extra)}（写回正文，或从图里删掉，或在图注标示意）")
            rows.append((f"图里的 {', '.join(extra)}", os.path.basename(f), "", "不通过：正文没有"))
        for t in texts:
            if _nums(t):
                rows.append((t[:60], os.path.basename(f), "", "待查"))
        # 只比像标识符的名称（驼峰、带下划线或数字），普通英文词和全大写标签不比
        names = sorted({w for w in re.findall(r"[A-Za-z][A-Za-z0-9_.+-]{2,}", " ".join(texts))
                        if re.search(r"[a-z][A-Z]|_|[A-Za-z]\d", w) and w.lower() not in body.lower()
                        and w.lower() not in FIG_WORDS_OK})
        if names:
            issues.append(f"{os.path.basename(f)} 里有、正文没有的英文名称：{', '.join(names[:10])}（名称要和正文一致）")
        fig_texts[f] = texts
    if video:
        spec = json.load(open(video, encoding="utf-8"))
        for k, sc in enumerate(spec.get("scenes", []), 1):
            cap = sc.get("caption", "")
            extra = sorted(_nums(cap) - text_nums)
            if extra:
                issues.append(f"视频场景 {k} 字幕里有、正文没有的数字：{', '.join(extra)}")
            if cap:
                rows.append((cap[:60], f"视频场景 {k}", "", "不通过：正文没有" if extra else "待查"))

    # 改名：旧名在正文和图里应该一处不剩
    for pair in renamed or ():
        old, _, new = pair.partition("=")
        if not old:
            continue
        where = [f"正文 {body.count(old)} 处"] if body.count(old) else []
        for f, texts in fig_texts.items():
            k = sum(t.count(old) for t in texts)
            if k:
                where.append(f"{os.path.basename(f)} {k} 处")
        if where:
            issues.append(f"旧名「{old}」还在：{'，'.join(where)}（改成「{new}」，图要重新生成）")

    # 否定判断和快慢、轻重比较：最容易没查、没量就写
    claims = []
    for i, p in enumerate(paras, 1):
        for sent in SENT_RE.findall(re.sub(r"`[^`]*`|\*\*", "", p)):
            sent = sent.strip()
            if NEG_RE.search(sent):
                claims.append(f"否定  第 {i} 段：{sent[:60]}")
                rows.append((sent[:60], f"正文第 {i} 段", "", "待查：否定判断，写明搜过哪里，或标推断"))
            if CMP_RE.search(sent) and not re.search(r"\d|推断|示意|估计|预计", sent):
                claims.append(f"比较  第 {i} 段：{sent[:60]}")
                issues.append(f"第 {i} 段「{sent[:30]}」是没有数字的比较：给出两边的测量，或标「推断」并写明要量什么")

    # 3. 黑话、缩写、同一个词的不同写法
    for w in JARGON:
        n = len(re.findall(w, prose))
        if n:
            issues.append(f"疑似黑话「{w}」出现 {n} 次：确认读者懂，否则换成具体说的是什么")
    for w in JARGON_TECH:
        n = len(re.findall(w, prose))
        if n:
            issues.append(f"「{w}」出现 {n} 次：工程里有确切含义时可以用，第一次出现说清指什么；当套话用就换掉")
    seen = set()
    for m in re.finditer(r"(?<![A-Za-z])([A-Z][A-Z0-9]{1,5})(?![A-Za-z])", prose):
        a = m.group(1)
        if a in seen or a in ACRO_OK or a.isdigit():
            continue
        seen.add(a)
        around = prose[max(0, m.start() - 20):m.end() + 40]
        if not re.search(r"[(（][^)）]{2,}[)）]|是|指|即|也就是", around):
            issues.append(f"缩写「{a}」第一次出现没看到解释：写全称，或用一句话说它是什么")
    forms = {}
    for w in re.findall(r"(?<![A-Za-z/._-])([A-Za-z][A-Za-z]{2,})(?![A-Za-z/._-])", prose):
        forms.setdefault(w.lower(), set()).add(w)
    for k, v in sorted(forms.items()):
        if len(v) > 1 and not all(x[0].isupper() and x[1:] == k[1:] for x in v if x != k):
            issues.append(f"同一个词有 {len(v)} 种写法：{' / '.join(sorted(v))}（统一成一种）")

    terms = []
    plain = re.sub(r"https?://\S+|《[^》]*》|\[[^\]]*\]\([^)]*\)", "", prose)
    for m in re.finditer(r"(?<![A-Za-z/._-])([a-z][a-z]{3,}(?:[ -][a-z]{3,})?)(?![A-Za-z/._-])", plain):
        w = m.group(1)
        if w not in terms:
            terms.append(w)
    if terms:
        issues.append("正文里的英文术语（逐个确认第一次出现有解释，能换成中文的就换）：" + "、".join(terms[:30]))

    # 4. 主线视图：目录 + 每段第一句。只读它应该能读懂全文
    outline = []
    cur = 0
    for blk in re.split(r"\n\s*\n", body):
        b = blk.strip()
        hm = re.match(r"^(#{1,3})\s+(.+)$", b)
        if hm:
            outline.append(("  " * (len(hm.group(1)) - 1)) + hm.group(2).strip())
            continue
        if b and not b.startswith(("|", "!", "<", "---")):
            cur += 1
            first = SENT_RE.findall(re.sub(r"\*\*|`", "", re.sub(r"\s*\n\s*", " ", b)))
            if first:
                outline.append(f"      {cur}. {first[0].strip()[:70]}")

    # 5. 突出：只看被突出的部分能不能读出要点；一屏（约 4 段）最多突出两处
    highlight = []
    blocks = [b.strip() for b in re.split(r"\n\s*\n", body) if b.strip()]
    prose_blocks = [b for b in blocks if not b.startswith(("#", "|", "!", "<", "---"))]
    for b in blocks:
        hm = re.match(r"^(#{1,3})\s+(.+)$", b)
        if hm:
            highlight.append("标题  " + hm.group(2).strip())
        elif b.startswith(">"):
            highlight.append("提示  " + re.sub(r"^>\s?", "", b, flags=re.M).replace("\n", " ")[:70])
        else:
            for m in re.finditer(r"\*\*([^*]+)\*\*", b):
                highlight.append("加粗  " + m.group(1)[:70])
    for a, src in alts:
        highlight.append(f"图    {a[:70]}")
    def inline_bold(b):   # 列表项或段首的短粗体（「第一步：触发。」）是结构标签，不算额外的突出
        b = re.sub(r"^\s*(?:[-*]|\d+\.)\s+\*\*[^*]+\*\*", "", b, flags=re.M)
        b = re.sub(r"^\*\*[^*]{1,12}\*\*", "", b)
        return len(re.findall(r"\*\*[^*]+\*\*", b))
    for i in range(0, len(prose_blocks), 4):
        n = sum(inline_bold(b) for b in prose_blocks[i:i + 4]) + sum(1 for b in prose_blocks[i:i + 4] if b.startswith(">"))
        if n > 2:
            issues.append(f"第 {i + 1}–{min(i + 4, len(prose_blocks))} 段突出了 {n} 处：一屏只突出一两处，其余降回正文")
    if len(prose_blocks) >= 6 and not any(x.startswith(("加粗", "提示")) for x in highlight):
        issues.append("全文没有加粗句或提示框：重点、亮点、注意事项至少突出一处（Cursor 风格可以用单独成段的短句代替）")

    if table:
        with open(table, "w", encoding="utf-8") as f:
            f.write("| 项目 | 位置 | 来源 | 是否通过 |\n|---|---|---|---|\n")
            for r in rows:
                f.write("| " + " | ".join(x.replace("|", "\\|") for x in r) + " |\n")
    return {"file": path, "issues": issues, "facts": len(rows), "outline": outline, "highlight": highlight,
            "claims": claims, "table": table}


# ---------------------------------------------------------------- video：抽帧检查

def check_video(path, spec_path, out_dir):
    try:
        from vidkit import STYLE_VIDEO, SUB_LINE_CHARS, SUB_LINES, SUB_CPS, SUB_MIN_S, SUB_MAX_S, caption_width, wrap
    except Exception as e:
        return {"file": path, "issues": [f"找不到 vidkit.py：{e}"]}
    issues = []
    if not shutil.which("ffprobe") or not shutil.which("ffmpeg"):
        return {"file": path, "issues": ["没有 ffmpeg / ffprobe：只能人工看视频，按 video.md 的指标逐条核对"]}
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                         "stream=width,height,r_frame_rate:format=duration", "-of", "json", path],
                        capture_output=True, text=True)
    meta = json.loads(pr.stdout or "{}")
    st = (meta.get("streams") or [{}])[0]
    dur = float(meta.get("format", {}).get("duration", 0))
    num, den = (st.get("r_frame_rate", "0/1").split("/") + ["1"])[:2]
    fps = float(num) / float(den or 1)
    info = {"duration": round(dur, 2), "size": f"{st.get('width')}x{st.get('height')}", "fps": round(fps, 2)}
    spec = json.load(open(spec_path, encoding="utf-8")) if spec_path else {"scenes": []}
    style = spec.get("style", "claude")
    rng = STYLE_VIDEO.get(style, STYLE_VIDEO["claude"])
    scenes = spec.get("scenes", [])
    planned = sum(float(s["seconds"]) for s in scenes)
    if scenes and abs(planned - dur) > 0.5:
        issues.append(f"实际时长 {dur:.1f} 秒，video.json 写的是 {planned:.1f} 秒：重新合成")
    if not rng["total"][0] <= dur <= rng["total"][1]:
        issues.append(f"总时长 {dur:.1f} 秒，{style} 风格建议 {rng['total'][0]}–{rng['total'][1]} 秒")
    if fps and not 23.5 <= fps <= 60.5:
        issues.append(f"帧率 {fps:.1f}：示意动画用 30 fps")
    t = 0.0
    frames = []
    os.makedirs(out_dir, exist_ok=True)
    tok = TOKENS.get(style)
    for k, sc in enumerate(scenes, 1):
        sec = float(sc["seconds"])
        if not rng["scene"][0] <= sec <= rng["scene"][1]:
            issues.append(f"场景 {k} 时长 {sec} 秒，{style} 风格建议每个场景 {rng['scene'][0]}–{rng['scene'][1]} 秒")
        cap = sc.get("caption", "")
        if cap:
            lines = wrap(cap, SUB_LINE_CHARS)
            if len(lines) > SUB_LINES:
                issues.append(f"场景 {k} 字幕折成 {len(lines)} 行（上限 {SUB_LINES} 行、每行 {SUB_LINE_CHARS} 字）：删字")
            cps = caption_width(cap) / sec
            if cps > SUB_CPS:
                issues.append(f"场景 {k} 字幕每秒 {cps:.1f} 字（上限 {SUB_CPS}）：删字或延长场景")
            if not SUB_MIN_S <= sec <= SUB_MAX_S:
                issues.append(f"场景 {k} 字幕停留 {sec} 秒，单条字幕应在 {SUB_MIN_S:.2f}–{SUB_MAX_S} 秒之间：拆成两条")
        else:
            issues.append(f"场景 {k} 没有字幕：没有声音时读者看不懂这一步")
        mid = t + sec / 2
        t += sec
        png = os.path.join(out_dir, f"frame-{k}.png")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{mid:.2f}", "-i", path,
                        "-frames:v", "1", png], capture_output=True)
        if os.path.exists(png):
            frames.append(png)
            s = area_stats(png, tok) if tok else None
            if s:
                acc = s["accent"] + s["accent_tint"]
                if acc > 10:
                    issues.append(f"场景 {k} 抽帧强调色 {acc:.1f}%（上限约 10%）")
                if s["other_color"] > 3:
                    issues.append(f"场景 {k} 抽帧出现第二种彩色 {s['other_color']:.1f}%")
    sheet = None
    if frames:
        try:
            from PIL import Image
            ims = [Image.open(p).convert("RGB") for p in frames]
            w = 480
            h = int(w * ims[0].height / ims[0].width)
            cols = min(3, len(ims))
            rows = (len(ims) + cols - 1) // cols
            sh = Image.new("RGB", (cols * (w + 12) + 12, rows * (h + 12) + 12), "#ffffff")
            for i, im in enumerate(ims):
                sh.paste(im.resize((w, h)), (12 + (i % cols) * (w + 12), 12 + (i // cols) * (h + 12)))
            sheet = os.path.join(out_dir, "contact-sheet.png")
            sh.save(sheet)
        except Exception:
            pass
    return {"file": path, "info": info, "issues": issues, "frames": frames, "sheet": sheet}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fig")
    f.add_argument("paths", nargs="+")
    f.add_argument("--style", choices=sorted(TOKENS) or None, help="不填时读 SVG 根节点的 data-style")
    f.add_argument("--png-dir")
    f.add_argument("--allow-categories", action="store_true", help="颜色本身表示类别时打开，不再报第二种彩色")
    f.add_argument("--json", action="store_true")
    a2 = sub.add_parser("article")
    a2.add_argument("path")
    a2.add_argument("--kind", choices=["blog", "design"], default="blog",
                    help="design：方案、设计、规范、手册类文档")
    a2.add_argument("--json", action="store_true")
    f3 = sub.add_parser("facts")
    f3.add_argument("path")
    f3.add_argument("--figs", nargs="*", default=[])
    f3.add_argument("--video", help="video.json，检查字幕和正文是否一致")
    f3.add_argument("--table", help="把自检表草稿写到这个 Markdown 文件")
    f3.add_argument("--renamed", action="append", default=[], metavar="旧名=新名",
                    help="改名后检查旧名是否还留在正文和图里，可以给多次")
    f3.add_argument("--json", action="store_true")
    v = sub.add_parser("video")
    v.add_argument("path")
    v.add_argument("--spec", help="生成视频用的 video.json")
    v.add_argument("--frames-dir", default=None, help="抽帧和联系表放这里，默认和视频同目录的 frames/")
    v.add_argument("--json", action="store_true")
    a = ap.parse_args()
    if a.cmd == "facts":
        r = check_facts(a.path, a.figs, a.video, a.table, a.renamed)
        if a.json:
            print(json.dumps(r, ensure_ascii=False, indent=2))
            return
        print(f"== {r['file']}  事实条目 {r['facts']} 条" + (f"，自检表草稿：{r['table']}" if r["table"] else ""))
        for i in r["issues"] or ["通过"]:
            print("   - " + i)
        print("-- 主线视图（只读这些，应该能读懂全文；每段第一句要接得上上一段）")
        for ln in r["outline"]:
            print("   " + ln)
        print("-- 突出视图（只读这些，应该能说出全文要点；有不重要的就降回正文）")
        for ln in r["highlight"]:
            print("   " + ln)
        if r["claims"]:
            print("-- 否定和比较（逐条写明依据：搜过哪里、量过什么；没有就标「推断」）")
            for ln in r["claims"][:20]:
                print("   " + ln)
        return
    if a.cmd == "video":
        out = a.frames_dir or os.path.join(os.path.dirname(os.path.abspath(a.path)), "frames")
        r = check_video(a.path, a.spec, out)
        if a.json:
            print(json.dumps(r, ensure_ascii=False, indent=2))
            return
        inf = r.get("info", {})
        print(f"== {r['file']}  {inf.get('duration', '?')} 秒  {inf.get('size', '?')}  {inf.get('fps', '?')} fps"
              + (f"  联系表：{r['sheet']}" if r.get("sheet") else ""))
        for i in r["issues"] or ["通过"]:
            print("   - " + i)
        print("   打开联系表看一眼：每一帧第一眼是不是落在当前这一步，字幕有没有压住图。")
        return
    if a.cmd == "fig":
        if a.png_dir:
            os.makedirs(a.png_dir, exist_ok=True)
        rep = check_fig(a.paths, a.style, a.png_dir, a.allow_categories)
        if a.json:
            print(json.dumps(rep, ensure_ascii=False, indent=2))
            return
        for r in rep:
            print(f"== {r['file']}  渲染器: {r.get('renderer') or '无'}  PNG: {r.get('png', '-')}")
            if r.get("area_pct"):
                s = r["area_pct"]
                print(f"   面积%: 底色 {s['bg'] + s['white']:.1f} | 强调 {s['accent'] + s['accent_tint']:.1f} | 同色浅色 {s.get('accent_light', 0):.1f} "
                      f"| 深色 {s['dark']:.1f} | 其他彩色 {s['other_color']:.1f}")
            for i in r["issues"] or ["通过"]:
                print("   - " + i)
    else:
        r = check_article(a.path, a.kind)
        if a.json:
            print(json.dumps(r, ensure_ascii=False, indent=2))
            return
        print(f"== {r['file']}  小标题 {len(r['headings'])} 个，正文段落 {r['paragraphs']} 段，图 {r['figures']} 张")
        for i in r["issues"] or ["通过"]:
            print("   - " + i)


if __name__ == "__main__":
    main()
