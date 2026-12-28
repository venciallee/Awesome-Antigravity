---
name: "write-like-claude"
description: "用 Claude（Anthropic） 的写作、目录、配色和画图风格写用户要求的内容（概念解释、最佳实践、教程、项目复盘、事故复盘、科普图文），产出 Markdown 正文 + SVG/PNG 配图 + 可选的短视频，并附事实、自洽、连贯和突出四方面的自检表。只在用户点名这种风格时使用，例如输入 /write-like-claude、「像 Claude 那样写」「用 Claude 的风格画图」；没有点名时用 write-and-draw。"
---

# 用 Claude（Anthropic） 风格写作和画图

Claude 风格：先纠正一个误解或给出结果，再用一个日常类比讲机制，数字和局限紧跟；配图是暖白底、一种珊瑚橙、其余暖灰，同一张底图逐块点亮。

用户这次消息里的要求就是要写的内容（主题、读者、篇幅、材料）。

## 参考文件（按需读取）

| 文件 | 什么时候读 |
|---|---|
| `references/style-claude.md` | **先读**：这种风格的写法、目录模板、色板、画图规则 |
| `references/article-types.md` | 判断这次是哪种文章类型，挑目录骨架 |
| `references/common-writing.md` | 写大纲和正文前 |
| `references/common-figures.md` | 画图前 |
| `references/figure-spec.md` | 用脚本出图时 |
| `references/render-check.md` | 渲染和自查时 |
| `references/facts-and-flow.md` | 写正文前读第 1–5 节；交付前按第 6 节自检 |
| `references/video.md` | 用户要视频、动画或 GIF 时 |
| `references/revise.md` | 改已有文档时：用户给了现成文档或在线文档、要改名、只改几处 |
| `assets/templates/` | 不能运行代码、要手写 SVG 时 |

## 流程

1. **读风格文件**，记住它的开头写法、小标题写法和色板。
2. **定文章类型。** 查 `article-types.md`。如果这种类型不是 Claude 风格最擅长的，仍然用 Claude 风格（用户点名了），从风格文件里挑最接近的目录模板，并用一行告诉用户你是怎么套的。
3. **写大纲**，标出每张图的位置和它要说明的结论。小标题按 `common-writing.md` 第 2 节分文章类型写；长方案、设计文档先给目录确认。
4. **写正文**，按风格文件的口吻、`common-writing.md` 和 `facts-and-flow.md` 第 1–5 节：每个数字、名称、结论都有来源或标「推断」「示意」；术语第一次出现就解释；段与段之间接得上。写完删掉 `common-writing.md` 第 4 节表里的 AI 味写法。
5. **画图（和视频）。** 按 `common-figures.md` 第 1 节选构图。讲机制时画出对象前后的变化，讲差距时标出比较的两端。照 `figure-spec.md` 写 `figs.json`（`"style": "claude"`），用 `scripts/figkit.py` 出 SVG。不能运行脚本或模板表达不了关键关系时，参考 `assets/templates/` 的色板和字级手绘 SVG。数字和术语对齐正文。用户要视频或动画时，按 `video.md` 里 Claude 那一列的做法，用 `scripts/vidkit.py` 合成。
6. **渲染并看图**：`scripts/check.py fig figures/*.svg --png-dir figures`，然后打开每张 PNG 看；有视频时跑 `scripts/check.py video` 并看联系表。
7. **事实、自洽、连贯和突出自检**：按 `facts-and-flow.md` 第 6 节的七步过一遍（突出按第 5 节表里 Claude 那一列），用 `scripts/check.py facts` 列清单和主线视图，改掉发现的问题，整理出自检表。
8. **交付**：正文、`figures/`、`figs.json`、做了视频时的视频文件，以及几行说明（哪些数字是示意或推断、图和视频是否渲染检查过），附上自检表。短文或小改动的自检表只列没通过、已改和标了推断的项。要写进在线文档或已有文档时，按 `revise.md` 逐块改、读回核对。

## 这种风格最容易写错的地方

- 开头铺背景。第一段就要给结果或纠正一个误解。
- 类比讲完不回到机制和数字。类比只是入口。
- 图里堆字、三种强调。珊瑚橙只给一个元素，标题不画进图，结论写在图注。
- 只说好处。每节至少写一句代价或局限。

## 硬规则

- 只借写法和配色，不画 Claude 的 logo，不加对方站点的元素。
- 一张图一个强调色，其余是灰（架构图、变更图的分组区域可以铺浅底）；直接标注，少用图例（变更图例外）。
- 不编造数字和引语。
- 同一件事在正文、图、图注、视频里说法一致；前后章节不矛盾。
- 中文正文不写「不是…而是」立论、排比三连、空金句收尾和填充语；中英文、数字之间加空格。
- 写「没有」「做不到」之前先查现有系统；没测过的快慢、轻重比较标「推断」。
- 不用黑话；术语第一次出现就解释。
- 重点、亮点和特别说明要突出，但一屏只突出一两处。
