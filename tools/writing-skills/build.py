#!/usr/bin/env python3
"""把 src/ 里的一份源文件构建成五个平台可直接安装的版本，输出到 dist/。

  python3 build.py            # 构建全部
  python3 build.py --no-png   # 不渲染模板 PNG（没有渲染器时）

dist/
  claude-code/<skill>/            复制到 ~/.claude/skills/ 或项目 .claude/skills/
  claude-ai/<skill>.zip           claude.ai：Customize > Skills 上传，每个 skill 一个 zip
  codex/skills/<skill>/           复制到 ~/.agents/skills/ 或仓库 .agents/skills/
  codex/prompts/write-like-*.md   可选：旧版自定义提示词（/prompts:write-like-x），已被官方标为弃用
  antigravity/<skill>/            复制到 ~/.gemini/config/skills/ 或工作区 .agents/skills/
  gemini-app/<skill>.zip          Gemini App：Customize > Skills > Create > Upload，SKILL.md 在 zip 根目录

  python3 build.py --repo-skills ../../skills   # 在 Awesome-Antigravity 里：同时更新仓库的 skills/
"""
import argparse
import json
import os
import re
import shutil
import sys
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "src")
DIST = os.path.join(ROOT, "dist")
sys.path.insert(0, os.path.join(SRC, "shared", "scripts"))
import figkit  # noqa: E402

STYLES = {
    "claude": dict(
        key="claude", style="claude", brand="Claude（Anthropic）", brand_short="Claude",
        best="概念解释、最佳实践、教程、项目复盘、事故复盘、科普图文",
        oneliner="Claude 风格：先纠正一个误解或给出结果，再用一个日常类比讲机制，数字和局限紧跟；配图是暖白底、一种珊瑚橙、其余暖灰，同一张底图逐块点亮。",
        pitfalls="- 开头铺背景。第一段就要给结果或纠正一个误解。\n"
                 "- 类比讲完不回到机制和数字。类比只是入口。\n"
                 "- 图里堆字、三种强调。珊瑚橙只强调一组关系，标题不画进图，结论写在图注。\n"
                 "- 只说好处。每节至少写一句代价或局限。"),
    "codex": dict(
        key="codex", style="openai", brand="OpenAI（Codex 团队所在的 openai.com 与开发者博客）", brand_short="OpenAI",
        best="研究报告、数据分析、架构说明、方案评审、案例",
        oneliner="OpenAI 风格：路线图开场，结论先行到极致，局限写进结构（方法 / 用途 / 局限表）；配图是白底一种蓝，黑白胶囊框加淡彩分层容器，复杂机制拆成 (1)(2)(3) 编号系列。",
        pitfalls="- 没有路线图。第二段要说清本文分几部分。\n"
                 "- 局限只放结尾一句。要写进结构：表格、单独一节或每个方案的「其代价在于」。\n"
                 "- 一张图讲完整个机制。拆成编号系列，讲过的步骤变灰。\n"
                 "- 焦点和基线用两种颜色。要用同一色相的深浅。"),
    "cursor": dict(
        key="cursor", style="cursor", brand="Cursor", brand_short="Cursor",
        best="工程深挖、性能优化、算法与基础设施、观点文、经验总结",
        oneliner="Cursor 风格：短句断言开场，一句话可以独占一段，小标题就是结论，参数要讲到「为什么是 3」；图少而精，用一种橙色，图后用短句写判断，alt 说明关系，结尾一个 ■。",
        pitfalls="- 句子太长、铺垫太多。每段先给判断。\n"
                 "- 配图太多。没有值得比较的关系就不配。\n"
                 "- 图后重复读数。用短句点明代价或行动，不加编号图注。\n"
                 "- 每个杠杆写法不一样。用同一模板：做了什么 → 为什么费 → 改了什么 → 省了多少。"),
    "devin": dict(
        key="devin", style="devin", brand="Devin（Cognition）", brand_short="Devin",
        best="功能发布、模型和跑分公告、成本或权限类企业功能、进展汇报",
        oneliner="Devin 风格：先按篇幅定档（公告 / 功能 / 深挖），数字成对给（新值、旧值、对手），抽象功能用 Alice / Bob / Carol 演一遍，护栏写成绝对句，用一句行动号召（比如「现在就试试」）收尾；配图近白底加细边框，标题 + 指标胶囊 + 结论副标题，电光蓝只给赢家，架构图全灰。",
        pitfalls="- 短公告硬加小标题和背景。120–330 字的公告三段写完。\n"
                 "- 数字只给一个。要对比前代和最近的对手。\n"
                 "- 架构图上色。架构图全灰，蓝色只给数据图的赢家。\n"
                 "- 图下面没有方法说明。每张图下面一行灰字写数据来源。"),
}

SHARED_REFS = ["analysis.md", "common-writing.md", "common-figures.md", "article-types.md", "figure-spec.md", "render-check.md",
               "facts-and-flow.md", "video.md", "revise.md"]
SCRIPTS = ["figkit.py", "check.py", "vidkit.py"]

# 通用模板：同一份内容，四种风格各出一套，供不能跑脚本时手改。
TEMPLATE_SPECS = [
    {"name": "flow", "kind": "flow", "dir": "LR", "stage_strip": True,
     "title": "检索占这次请求耗时的 70%", "subtitle": "一次请求的三个连续阶段", "metric": "latency",
     "alt": "请求依次经过解析、检索、生成三步，检索占总延迟的 70%",
     "nodes": [{"id": "a", "label": "解析", "sketch": "split", "sub": "20 ms", "value": 20},
               {"id": "b", "label": "检索", "sketch": "search", "sub": "350 ms", "value": 350, "highlight": True},
               {"id": "c", "label": "生成", "sketch": "merge", "sub": "130 ms", "value": 130}],
     "edges": [{"from": "a", "to": "b", "label": "query"}, {"from": "b", "to": "c", "label": "top 20"}],
     "groups": [{"label": "服务端", "nodes": ["a", "b", "c"]}],
     "note": "示意数据，三个阶段共耗时 500 ms。"},
    {"name": "limits", "kind": "limits", "title": "3 种方案中，只有分批处理同时满足两项上限",
     "subtitle": "同一组任务，虚线标出每项上限", "metric": "batch",
     "metrics": [{"label": "耗时", "unit": "ms", "limit": 200, "max": 300},
                 {"label": "峰值内存", "unit": "MiB", "limit": 512, "max": 768}],
     "items": [{"label": "串行", "values": [265, 320]},
               {"label": "全并行", "values": [124, 692]},
               {"label": "分批处理", "values": [184, 480], "highlight": True}],
     "alt": "分批处理耗时 184 ms、峰值内存 480 MiB，两项都在预算内。",
     "note": "示意数据。分批处理只剩 32 MiB 内存余量，放量前还要核对更大输入下的峰值。"},
    {"name": "bars", "kind": "bars",
     "title": "新方案把耗时降到一半", "subtitle": "每次构建的平均耗时", "metric": "build time", "unit": " 分钟",
     "alt": "新方案的平均构建耗时 6 分钟，旧方案 12 分钟",
     "comparison": "节省 6 分钟",
     "items": [{"label": "旧方案", "value": 12, "baseline": True},
               {"label": "加缓存", "value": 9, "baseline": True},
               {"label": "新方案", "value": 6, "highlight": True}],
     "note": "示意数据，三种方案使用相同的构建任务。"},
    {"name": "stack", "kind": "stack", "unit": "k", "max": 100,
     "title": "压缩后只剩约五分之一", "subtitle": "一次请求的上下文构成（token）", "metric": "context",
     "alt": "压缩前上下文约 100k token，压缩后 21k，主要省在旧历史",
     "rows": [{"label": "之前", "segments": [{"label": "系统", "value": 5, "tone": "light"},
                                            {"label": "旧历史", "value": 80},
                                            {"label": "最近", "value": 15, "tone": "light"}]},
              {"label": "之后", "highlight": True,
               "segments": [{"label": "系统", "value": 5, "tone": "light"},
                            {"label": "摘要", "value": 1, "tone": "accent"},
                            {"label": "最近", "value": 15, "tone": "light"}]}],
     "note": "示意数据，各段长度按 token 数绘制。"},
    {"name": "sequence", "kind": "sequence", "title": "收到回执时，任务还没有执行完",
     "subtitle": "3 个参与者，按消息先后排列", "actors": ["提交方", "队列", "执行器"],
     "messages": [{"from": "提交方", "to": "队列", "label": "提交任务"},
                  {"from": "队列", "to": "提交方", "label": "返回任务编号", "return": True, "highlight": True},
                  {"from": "队列", "to": "执行器", "label": "分派任务"},
                  {"from": "执行器", "to": "队列", "label": "写入完成状态", "return": True}],
     "alt": "队列先返回任务编号，再分派任务。", "note": "示意协议。回执只证明队列已接收任务，提交方还需要按编号查询完成状态。"},
    {"name": "series", "kind": "series", "dir": "LR",
     "alt": "一次工具调用分三步：模型提出调用、harness 执行、结果写回上下文",
     "nodes": [{"id": "m", "label": "模型", "sketch": "split", "sub": "提出调用"},
               {"id": "h", "label": "Harness", "sketch": "search", "sub": "执行检索"},
               {"id": "c", "label": "上下文", "sketch": "merge", "sub": "写回结果"}],
     "edges": [{"from": "m", "to": "h", "label": "call"}, {"from": "h", "to": "c", "label": "result"}],
     "steps": [{"title": "(1) 模型提出调用", "highlight": ["m"], "show": ["m"]},
               {"title": "(2) Harness 执行检索", "highlight": ["h"], "show": ["m", "h"], "done": ["m"]},
               {"title": "(3) 结果写回上下文", "highlight": ["c"], "show": ["m", "h", "c"], "done": ["m", "h"]}]},
]


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def write(p, s):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(s)


# ---------------------------------------------------------------- 色板表
ROLE_NAMES = [("bg", "画布底色"), ("frame", "外框 / 分隔"), ("node", "节点填充"), ("node_stroke", "节点描边"),
              ("container", "分组容器"), ("container2", "第二层容器"), ("line", "连线"), ("text", "主文字"),
              ("text2", "次文字"), ("muted", "弱化 / 讲过的"), ("accent", "强调色（唯一）"),
              ("accent_bg", "强调浅底"), ("accent_text", "强调文字"), ("accent_deep", "数据焦点深色"),
              ("accent_light", "基线 / 次要浅色"), ("dark", "深色（慎用）"), ("bar", "非焦点柱"), ("grid", "网格线")]


def palette_table(style):
    t = figkit.TOKENS[style]
    src = t.get("source", {})
    rows = ["| 角色 | 色值 | 来源 |", "|---|---|---|"]
    for k, label in ROLE_NAMES:
        v = t.get(k)
        if not v or v == "none":
            continue
        s = src.get(k, src.get("*", "measured"))
        s = (s.replace("official", "官方品牌规范").replace("measured", "截图取色").replace("derived", "推断"))
        rows.append(f"| {label} | `{v}` | {s} |")
    cat = t.get("cat")
    if cat:
        s = src.get("cat", src.get("*", "measured"))
        s = s.replace("official", "官方品牌规范").replace("measured", "截图取色").replace("derived", "推断")
        rows.append(f"| 分类色（颜色本身表示类别时才用） | {' '.join('`'+c+'`' for c in cat)} | {s} |")
    rows.append("")
    rows.append(f"字体：{'正文无衬线；标签用等宽' if t['label_font'] == 'mono' else '全部无衬线'}"
                f"（标签{ {'upper': '全大写', 'lower': '全小写', 'upper-small': '小号大写'}.get(t['label_case'], '') }）；"
                f"圆角 {'胶囊' if t['radius'] >= 999 else str(t['radius']) + 'px'}；"
                f"标题{'画进图里' if t['title_in_image'] else '不画进图，写在图注 / alt'}。"
                f"运行 `python3 scripts/figkit.py --tokens {style}` 可以看到完整色板。")
    return "\n".join(rows)


def style_ref(style):
    return read(os.path.join(SRC, "styles", style, "style.md")).replace("{{PALETTE_TABLE}}", palette_table(style))


# ---------------------------------------------------------------- 模板
def build_templates(out, png):
    os.makedirs(out, exist_ok=True)
    rendered = []
    for st in figkit.TOKENS:
        for spec in TEMPLATE_SPECS:
            s = json.loads(json.dumps(spec))
            s["style"] = st
            s["name"] = f"{st}-{spec['name']}"
            figkit.build(s, st, out, s["name"])
    if png:
        import check  # noqa
        for f in sorted(os.listdir(out)):
            if f.endswith(".svg"):
                p = os.path.join(out, f)
                r = check.render(p, p[:-4] + ".png")
                rendered.append((f, r))
    return rendered


# ---------------------------------------------------------------- SKILL.md
def frontmatter(fields):
    lines = ["---"]
    for k, v in fields.items():
        if isinstance(v, bool):
            lines.append(f"{k}: {'true' if v else 'false'}")
        else:
            lines.append(f"{k}: {json.dumps(v, ensure_ascii=False)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def split_fm(text):
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    fm = {}
    for line in m.group(1).splitlines():
        k, v = line.split(":", 1)
        fm[k.strip()] = v.strip()
    return fm, text[m.end():]


ARG_BLOCK = ("用户的要求：$ARGUMENTS\n\n（上面这一行在不支持参数的平台上会是空的，那就以用户这次消息里的要求为准。）\n")
ARG_PLAIN = "用户这次消息里的要求就是要写的内容（主题、读者、篇幅、材料）。\n"


def skill_text(skill, platform):
    """返回 (fields, body)。"""
    if skill == "write-and-draw":
        fm, body = split_fm(read(os.path.join(SRC, "skills", "write-and-draw.md")))
        fields = {"name": fm["name"], "description": fm["description"]}
    else:
        key = skill.split("write-like-")[1]
        S = STYLES[key]
        raw = read(os.path.join(SRC, "skills", "write-like.md"))
        trigger = {"claude-code": f"/write-like-{key}", "claude-ai": f"/write-like-{key}",
                   "codex": f"$write-like-{key}", "antigravity": f"/write-like-{key}",
                   "gemini-app": f"@write-like-{key} 或 /write-like-{key}"}[platform]
        for k, v in dict(KEY=S["key"], STYLE=S["style"], BRAND=S["brand"], BRAND_SHORT=S["brand_short"],
                         BEST=S["best"], ONELINER=S["oneliner"], PITFALLS=S["pitfalls"], TRIGGER=trigger).items():
            raw = raw.replace("{{" + k + "}}", v)
        fm, body = split_fm(raw)
        fields = {"name": fm["name"], "description": fm["description"]}
    fields = {k: (json.loads(v) if v.startswith('"') else v) for k, v in fields.items()}

    if platform == "claude-code":
        body = body.replace("`scripts/figkit.py`", "`${CLAUDE_SKILL_DIR}/scripts/figkit.py`")
        body = body.replace("`scripts/check.py", "`${CLAUDE_SKILL_DIR}/scripts/check.py")
        if skill != "write-and-draw":
            fields["argument-hint"] = "[主题、读者、篇幅或材料]"
            fields["disable-model-invocation"] = True
        else:
            fields["argument-hint"] = "[要写的内容]"
            body = body.replace("## 流程\n", "## 流程\n\n用户的要求：$ARGUMENTS\n\n", 1)
    else:
        body = body.replace(ARG_BLOCK, ARG_PLAIN)
    if platform == "gemini-app":
        body = body.replace("`assets/templates/`", "`assets/templates/`（模板 SVG 的源码在同名 .md 里，旁边是 PNG 预览）")
    assert len(fields["description"]) <= 1024, (skill, len(fields["description"]))
    assert re.fullmatch(r"[a-z0-9-]{1,64}", fields["name"])
    assert body.count("\n") < 500
    return fields, body


SKILLS = ["write-and-draw"] + [f"write-like-{k}" for k in STYLES]


def assemble(skill, platform, dest, tmpl_dir):
    fields, body = skill_text(skill, platform)
    write(os.path.join(dest, "SKILL.md"), frontmatter(fields) + body)
    refs = os.path.join(dest, "references")
    for r in SHARED_REFS:
        write(os.path.join(refs, r), read(os.path.join(SRC, "shared", r)))
    styles = list(figkit.TOKENS) if skill == "write-and-draw" else [STYLES[skill.split("write-like-")[1]]["style"]]
    for st in styles:
        write(os.path.join(refs, f"style-{st}.md"), style_ref(st))
    for s in SCRIPTS:
        shutil.copy(os.path.join(SRC, "shared", "scripts", s), _mk(os.path.join(dest, "scripts", s)))
    tdir = os.path.join(dest, "assets", "templates")
    os.makedirs(tdir, exist_ok=True)
    for f in sorted(os.listdir(tmpl_dir)):
        if not any(f.startswith(st + "-") for st in styles):
            continue
        src = os.path.join(tmpl_dir, f)
        if platform == "gemini-app" and f.endswith(".svg"):
            # Gemini App 的支持列表里没有 .svg：源码放进 .md
            write(os.path.join(tdir, f[:-4] + ".md"),
                  f"# 模板 {f}\n\n复制下面的 SVG 源码，另存为 {f} 后修改文字和数字。\n\n```svg\n{read(src)}\n```\n")
        else:
            shutil.copy(src, os.path.join(tdir, f))
    if platform == "codex" and skill != "write-and-draw":
        key = skill.split("write-like-")[1]
        write(os.path.join(dest, "agents", "openai.yaml"),
              "interface:\n"
              f"  display_name: \"Write like {STYLES[key]['brand_short']}\"\n"
              f"  short_description: \"用 {STYLES[key]['brand_short']} 的写作和画图风格写文章\"\n"
              "policy:\n"
              "  allow_implicit_invocation: false\n")


def _mk(p):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    return p


def zip_dir(src_dir, zip_path, top):
    """top=True：zip 里第一层是 skill 文件夹；False：SKILL.md 在 zip 根目录。"""
    name = os.path.basename(src_dir.rstrip("/"))
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for base, dirs, files in os.walk(src_dir):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for f in sorted(files):
                if f in (".DS_Store",) or f.endswith(".pyc"):
                    continue
                p = os.path.join(base, f)
                rel = os.path.relpath(p, src_dir)
                z.write(p, os.path.join(name, rel) if top else rel)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-png", action="store_true")
    ap.add_argument("--repo-skills", metavar="DIR",
                    help="另外把 Antigravity 版本（不含模板 PNG）写进 DIR，例如仓库的 skills/ 目录")
    a = ap.parse_args()

    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    tmpl = os.path.join(DIST, "_templates")
    rendered = build_templates(tmpl, not a.no_png)
    bad = [f for f, r in rendered if not r]
    if bad:
        print("没能渲染的模板 PNG：", bad)

    for platform in ["claude-code", "claude-ai", "codex", "antigravity", "gemini-app"]:
        for skill in SKILLS:
            if platform == "codex":
                dest = os.path.join(DIST, "codex", "skills", skill)
            elif platform in ("claude-ai", "gemini-app"):
                dest = os.path.join(DIST, "_staging", platform, skill)
            else:
                dest = os.path.join(DIST, platform, skill)
            assemble(skill, platform, dest, tmpl)
            if platform == "claude-ai":
                os.makedirs(os.path.join(DIST, "claude-ai"), exist_ok=True)
                zip_dir(dest, os.path.join(DIST, "claude-ai", skill + ".zip"), top=True)
            if platform == "gemini-app":
                os.makedirs(os.path.join(DIST, "gemini-app"), exist_ok=True)
                zip_dir(dest, os.path.join(DIST, "gemini-app", skill + ".zip"), top=False)

    # Codex 旧版自定义提示词（可选，已弃用）
    for key, S in STYLES.items():
        write(os.path.join(DIST, "codex", "prompts", f"write-like-{key}.md"),
              "---\n"
              f"description: 用 {S['brand_short']} 的写作和画图风格写文章（调用 write-like-{key} skill）\n"
              "argument-hint: [主题、读者、篇幅或材料]\n"
              "---\n\n"
              f"使用 $write-like-{key} skill，按它的流程写下面的内容并配图：\n\n$ARGUMENTS\n")

    if a.repo_skills:
        for skill in SKILLS:
            dest = os.path.join(os.path.abspath(a.repo_skills), skill)
            if os.path.isdir(dest):
                shutil.rmtree(dest)
            shutil.copytree(os.path.join(DIST, "antigravity", skill), dest,
                            ignore=shutil.ignore_patterns("*.png", "__pycache__", ".DS_Store"))
        print("已写入：", os.path.abspath(a.repo_skills))

    shutil.rmtree(os.path.join(DIST, "_staging"))
    shutil.move(tmpl, os.path.join(DIST, "template-previews"))
    for base, dirs, files in os.walk(DIST):
        for d in list(dirs):
            if d == "__pycache__":
                shutil.rmtree(os.path.join(base, d))
    print("完成：", DIST)


if __name__ == "__main__":
    main()
