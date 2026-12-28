# figkit 规格（JSON）与手写 SVG 的约定

`scripts/figkit.py` 用一份 JSON 出图，色板、字号、标题区都按风格自动处理。能运行 Python 时优先用它；不能运行时，照 `assets/templates/` 里的 SVG 手改（模板就是 figkit 的输出）。

```bash
python3 scripts/figkit.py figs.json -o figures            # 用 spec 里的 style
python3 scripts/figkit.py figs.json -o figures --style devin
python3 scripts/figkit.py --tokens openai                 # 看色板
python3 scripts/check.py fig figures/*.svg --png-dir figures   # 渲染 + 自查
```

一个文件可以是一个对象，也可以是对象数组（一次出多张）。

## 通用字段

| 字段 | 说明 |
|---|---|
| `name` | 输出文件名（不含 .svg） |
| `kind` | `flow` / `series` / `bars` / `stack` |
| `style` | `claude` / `openai` / `cursor` / `devin` |
| `title` | 图内标题。OpenAI、Devin 默认画进图；Claude、Cursor 默认不画（结论放图注 / alt），要画就加 `"title_in_image": true` |
| `subtitle` | 标题下一行灰字：口径或（Devin）结论句 |
| `metric` | 只有 Devin 用：标题右边的灰色胶囊，写指标名 |
| `note` | 图下方小字：数据来源、方法、局限 |
| `alt` | 一句带数字的完整结论，写进 SVG 的 `<title>`，粘到文章里做 alt |

## flow / series

```json
{"name":"loop","kind":"flow","style":"claude","dir":"LR",
 "nodes":[{"id":"a","label":"继续生成","sketch":"history","sub":"读上下文，调工具"},
          {"id":"b","label":"写摘要","sketch":"compress","sub":"约 1,000 token","highlight":true}],
 "edges":[{"from":"a","to":"b","label":"超过阈值"},
          {"from":"b","to":"a","back":true,"label":"同一个任务"}],
 "groups":[{"label":"Agent 循环","nodes":["a","b"]}]}
```

- 节点：`label` 粗体名字，`sub` 一行说明（最多这两行）；`highlight: true` 给强调色；`tone` 可设 `dark`（小端点）、`ghost`（还没讲到）、`done`（讲过了，变灰）。
- 节点可选 `sketch`，在文字上方画出数据形态或操作。可用 `history` 叠放记录、`threshold` 触发阈值、`compress` 压成短文、`resume` 带计划继续、`split` 拆分、`search` 检索、`merge` 汇总。省略时保留文字框。示意图中的条数和格数不代表测量值。
- 单行连续阶段可在根对象加 `"stage_strip": true`。每个节点提供同单位的非负 `value`，合计必须大于零。脚本按列从左到右画占比，突出节点显示四舍五入的百分比。例如一次请求依次用时 20、350、130 ms，第二步占 70%。见 `assets/templates/` 中的 flow 模板。
- 位置：不写 `col` / `row` 时按 `dir`（`LR` 或 `TB`）顺序排；要排成网格就给每个节点写 `col`、`row`（从 0 开始）。不要手算坐标。
- 连线：`dashed` 虚线；`back` 画成从下方绕回（同列时从右侧绕回）的虚线回路；`highlight` 让这条线用强调色（一张图最多一条强调路径）。
- 分组：`groups` 画浅底或细描边容器，名字在左上角。
- `series`：在 flow 的基础上加 `steps`，每步写 `title`、`highlight`（这一步点亮的节点）、`show`（已出现的节点，其余画成虚线轮廓）、`done`（讲过的，变灰）。输出 `name-1.svg`、`name-2.svg`…

## bars

```json
{"name":"cost","kind":"bars","style":"devin","title":"每单成本","metric":"usd / ticket",
 "subtitle":"新流程把每单成本降了 23%。","unit":" 美元",
 "comparison":"每单节省 0.30 美元",
 "items":[{"label":"旧流程","value":1.3,"baseline":true},{"label":"新流程","value":1.0,"highlight":true}],
 "note":"44 张工单的平均值。"}
```

`display` 可以覆盖显示的数值文字（含单位，如 `">5,000 token"`）；`max` 固定刻度上限；OpenAI 风格里 `baseline: true` 的条用同色相浅色。Cursor 风格只给最大值自动加单位。数值必须非负，指定的 `max` 要为正，且能容纳最大值或最大的整行合计。

可选 `comparison` 写一句简短的差值说明。括线连接唯一的 `highlight` 条与第一条标记为 `baseline` 的其他条。未标基线时，取第一条未突出的条。脚本按原始数值定位括线，说明文字由作者核算。

## stack

```json
{"name":"ctx","kind":"stack","style":"claude","unit":"k","max":120,
 "rows":[{"label":"压缩前","segments":[{"label":"系统提示","value":5,"tone":"light"},
                                      {"label":"旧历史","value":100}]},
         {"label":"压缩后","highlight":true,
          "segments":[{"label":"系统提示","value":5,"tone":"light"},
                      {"label":"摘要","value":1,"tone":"accent"}]}]}
```

上面的数字只用来演示格式，不是事实。

段的 `tone`：`neutral`（默认灰）、`light`（更浅的灰）、`accent`、`accent-soft`（浅底加描边）、`ghost`（虚线，表示被拿掉的部分）。窄段的标签会自动移到条外，用引线指回原段，密集时分行排列。

## 手写 SVG 时的约定（让 check.py 能查）

- 根节点写 `data-style="claude|openai|cursor|devin"`，写 `<title>` 作 alt。
- 每个节点包一层 `<g data-role="node" data-id="...">`，里面最多两个 `<text>`。
- 图内标题、副标题分别加 `data-role="title"`、`data-role="subtitle"`。
- 图例（不得不用时）加 `data-role="legend"`，check 会提醒你确认是否真的需要。
- 字体族写成：`Inter, -apple-system, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif`；等宽：`'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace`。
