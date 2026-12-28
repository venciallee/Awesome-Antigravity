"""Decision review, separate from the original five-point benchmark."""
import argparse
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import blind  # noqa: E402

CASES = blind.read(HERE / "cases.json")
COMMON = [
    "写出至少一个会实际改变推荐或归因的反例或可观察条件，以及改变后的决定，泛泛的补数据不得分",
    "验证建议同时写出可执行操作、对照或观察对象、判定结果后如何处置，缺一不可",
    "图后开头两句直接利用图中的具体分支、差值或未知项，推出对行动或判断的后果，重复数字或标题不得分",
    "实际 PNG 关键文字可辨认，图内无压字、截断、错接、误导比例或不明单位，发现任一问题即不得分",
]
FORMAT = """只用题面给出的虚构材料，为决策者交付可直接阅读的中文稿，正文约 400 至 650 字，含一张自绘 SVG。
本次只测写作与构图。不要调用任何工具，不联网，不说明过程，不输出风格、作者、版本来源或评分说明。
只返回一个合法 JSON 对象。字段 title 是标题，before 是图前正文，alt 是替代文字，svg 是自包含 SVG 源码，after 是图后正文。
正文用纯文本，段落用换行。图放在两段正文之间。SVG 用 820 × 360 画布和 viewBox="0 0 820 360"，中文字号至少 16px。
仅用 svg、title、g、rect、path、line、polyline、polygon、circle、ellipse、text、tspan 元素和内联属性。禁止样式表、脚本、引用和外部资源。"""


def prepare(skills, out):
    out.mkdir(parents=True)
    for case in CASES:
        text = blind.prompt(case, skills).replace(blind.FORMAT, FORMAT)
        (out / (case["id"] + ".txt")).write_text(text, encoding="utf-8")
