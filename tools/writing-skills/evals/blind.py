"""Prepare controlled writing prompts and anonymous paired reviews. No model or network access."""
import argparse
import json
import random
import re
import subprocess
import xml.etree.ElementTree as ET
from html import escape
from pathlib import Path

HERE = Path(__file__).resolve().parent
CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
DIMENSIONS = ("证据与准确性", "分析与反例", "图形可读性", "图文配合", "对行动的帮助")
FORMAT = """只依据给出的虚构材料写一篇可直接阅读的中文短文，约 250 到 450 字，含一张插图。
本次只测写作与构图。输入中已附写作规范。不要调用任何工具，不联网，不说明过程，不输出风格、作者、版本来源或评测说明。
只返回一个合法 JSON 对象。字段 title 是标题，before 是图前正文，alt 是替代文字，svg 是自包含 SVG 源码，after 是图后正文。
正文用纯文本，段落用换行。图放在两段正文之间。SVG 请用 820 × 360 画布和 viewBox，中文字号至少 16px，保留安全边距。
仅用 svg、title、g、rect、path、line、polyline、polygon、circle、ellipse、text、tspan 元素和内联属性。禁止样式表、脚本、引用和外部资源。"""


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def prompt(case, skills):
    root = skills / case["skill"]
    refs = root / "references"
    names = ["article-types", "common-writing", "common-figures", "facts-and-flow", "figure-spec"]
    if (refs / "analysis.md").exists():
        names.append("analysis")
    files = [root / "SKILL.md", *(refs / (name + ".md") for name in names),
             *sorted(refs.glob("style-*.md"))]
    rules = "\n".join(f"## {f.name}\n{f.read_text(encoding='utf-8')}" for f in files)
    return f"{rules}\n\n## 交付要求\n{FORMAT}\n{case['task']}\n{case['material']}\n"


def prepare(skills, dest):
    dest.mkdir(parents=True)
    for case in CASES:
        (dest / (case["id"] + ".txt")).write_text(prompt(case, skills), encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def render(svg, path, *, canvas=(820, 360), scale=1):
    # Never embed model-generated SVG as active HTML or let it fetch resources.
    allowed = {"svg", "title", "g", "rect", "path", "line", "polyline", "polygon",
               "circle", "ellipse", "text", "tspan"}
    if len(svg) > 100_000 or "<!" in svg or "<?" in svg:
        raise ValueError("Expected a plain inline SVG")
    root = ET.fromstring(svg)
    ns = "{http://www.w3.org/2000/svg}"
    width, height = canvas
    if root.tag != ns + "svg" or root.get("viewBox", "").split() != ["0", "0", str(width), str(height)]:
        raise ValueError(f"Expected a {width} × {height} SVG")
    for node in root.iter():
        if node.tag.removeprefix(ns) not in allowed:
            raise ValueError(f"Unsupported element {node.tag}")
        for key, value in node.attrib.items():
            if (key.startswith(("{", "on")) or key in {"style", "href"}
                    or re.search(r"url\s*\(|\\", value, re.I)):
                raise ValueError(f"Unsupported SVG attribute {key}")
    subprocess.run(["rsvg-convert", "-w", str(round(width * scale)), "-h", str(round(height * scale)),
                    "-o", str(path)],
                   input=svg.encode(), check=True, timeout=15)


def pair(base, candidate, dest, *, reverse=None):
    """Only review/ goes to the reader. Keep the mapping and raw outputs separate."""
    if base.resolve() == candidate.resolve():
        raise ValueError("Expected two different sample directories")
    review = dest / "review"
    review.mkdir(parents=True)
    rng = random.SystemRandom()
    key = {}
    pages = []
    questions = []
    for case in CASES:
        slug = case["id"]
        if reverse is None:
            side = rng.choice("AB")
        else:
            side = "B" if reverse[slug] == "A" else "A"
        key[slug] = side
        question = {k: case[k] for k in ("id", "task", "material", "check")}
        pages.append(f'<h2>{case["topic"]}</h2><p>{escape(case["task"])}</p>'
                     f'<pre>{escape(case["material"])}</pre>')
        for letter in "AB":
            item = read((candidate if side == letter else base) / f"{slug}.json")
            sample = {k: item[k] for k in ("title", "before", "alt", "after")}
            if any(not isinstance(v, str) or not v.strip() for v in sample.values()):
                raise ValueError(f"Incomplete sample {slug} {letter}")
            image = f"{slug}-{letter}.png"
            render(item["svg"], review / image)
            question[letter] = dict(sample, image=image)
            title, before, alt, after = map(escape, sample.values())
            pages.append(f'<article><h3>{letter}　{title}</h3><p>{before}</p>'
                         f'<img src="{image}" alt="{alt}"><p>{after}</p></article>')
        questions.append(question)
    dump(dest / "key.json", key)
    dump(review / "samples.json", questions)
    dump(review / "ballot.json", {c["id"]: {"A": [None]*5, "B": [None]*5, "reason": ""}
                                  for c in CASES})
    rubric = ("按顺序为每篇文章的" + "、".join(DIMENSIONS) +
              "各打 1 到 5 分。1 分表示错误或缺失，3 分表示可用但有明显缺口，5 分表示充分且可核验。"
              "检查原材料、图片和正文。证据分核对来源、计算和不确定性；分析分检查机制和替代解释；"
              "图形分按渲染图检查读数、布局、箭头和缩放；图文分看图是否支持结论；行动分看建议及适用条件。"
              "核心事实错误或虚构证据时第一项最多 2 分。不要按篇幅、顺序或装饰多少打分。"
              "用一条具体证据解释每组差异，允许平局，填入 ballot.json。")
    (review / "rubric.txt").write_text(rubric, encoding="utf-8")
    html = ('<!doctype html><html lang="zh"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>图文对照评审</title><style>body{background:#f3f5f8;color:#192437;'
            'max-width:860px;margin:auto;padding:16px;font:17px/1.8 system-ui,sans-serif}'
            'article,pre{padding:20px;background:white;border-radius:12px;margin-bottom:18px}'
            'pre,p{white-space:pre-wrap;overflow-wrap:anywhere}img{width:100%;height:auto}'
            'h2{margin-top:48px;border-bottom:1px solid #becadc}h3{margin:0}</style>'
            f'<h1>图文对照评审</h1><p>{rubric}</p>' + "".join(pages) + '</html>')
    (review / "index.html").write_text(html, encoding="utf-8")


def validate(ballot):
    if not isinstance(ballot, dict) or set(ballot) != {c["id"] for c in CASES}:
        raise ValueError("Expected exactly one ballot per case")
    for name, vote in ballot.items():
        if not isinstance(vote, dict) or not isinstance(vote.get("reason"), str) or not vote["reason"].strip():
            raise ValueError(f"Missing evidence for {name}")
        for side in "AB":
            scores = vote.get(side)
            if (not isinstance(scores, list) or len(scores) != len(DIMENSIONS)
                    or any(type(s) is not int or not 1 <= s <= 5 for s in scores)):
                raise ValueError(f"Expected five scores in 1..5 for {name} {side}")


def compare(key, ballot, swapped):
    validate(ballot)
    validate(swapped)
    if set(key) != set(ballot) or not all(k in ("A", "B") for k in key.values()):
        raise ValueError("Invalid or incomplete mapping")
    results = {}
    for name in ballot:
        side = key[name]
        other = {"A": "B", "B": "A"}[side]
        rounds = [(ballot[name][side], ballot[name][other]),
                  (swapped[name][other], swapped[name][side])]

        def preference(new, old):
            if (new[0] < 3) != (old[0] < 3):
                return "loss" if new[0] < 3 else "win"
            if new[0] < 3 or sum(new) == sum(old):
                return "tie"
            return "win" if sum(new) > sum(old) else "loss"

        first, second = [preference(*r) for r in rounds]
        results[name] = dict(outcome=first if first == second else "unstable",
                             candidate=[r[0] for r in rounds], baseline=[r[1] for r in rounds])
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for name, fields in {"prepare": ("skills", "dest"), "pair": ("baseline", "candidate", "dest"),
                         "score": ("dest", "first", "swapped")}.items():
        action = actions.add_parser(name)
        for field in fields:
            action.add_argument(field, type=Path)
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.skills, args.dest)
    elif args.action == "pair":
        pair(args.baseline, args.candidate, args.dest / "first")
        pair(args.baseline, args.candidate, args.dest / "swapped",
             reverse=read(args.dest / "first/key.json"))
    else:
        key = read(args.dest / "first/key.json")
        reverse = read(args.dest / "swapped/key.json")
        if reverse != {name: "B" if value == "A" else "A" for name, value in key.items()}:
            raise ValueError("The second packet did not swap every pair")
        scores = compare(key, read(args.first), read(args.swapped))
        print(json.dumps(scores, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
