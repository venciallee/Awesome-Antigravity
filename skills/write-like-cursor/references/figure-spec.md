# figkit 规格（JSON）与手写 SVG 的约定

`scripts/figkit.py` 用一份 JSON 出图，色板、字号、标题区都按风格自动处理。先选构图。下列图型适合时用脚本，否则参考 `assets/templates/` 的字级和色板直接设计 SVG。自定义 SVG 或 HTML 保留源文件，无需虚构脚本参数。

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
| `kind` | `flow` / `series` / `sequence` / `limits` / `bars` / `stack` |
| `style` | `claude` / `openai` / `cursor` / `devin` |
| `title` | 图内标题。OpenAI、Devin 默认画进图；Claude、Cursor 默认不画（结论放图注 / alt），要画就加 `"title_in_image": true` |
| `subtitle` | 标题下一行灰字：口径或（Devin）结论句 |
| `metric` | 只有 Devin 用：标题右边的灰色胶囊，写指标名 |
| `note` | 图下方小字：数据来源、方法、局限 |
| `alt` | 一句有证据的完整结论，写进 SVG 的 `<title>`，粘到文章里做 alt |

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

## sequence

需要看清谁先收到什么时，按参与者分列。消息顺序从上到下，行距不代表耗时。用 `return` 标记返回，用 `highlight` 串起同一条证据。分支、并发或按真实时长对齐时直接定制布局。

```json
{"name":"ack","kind":"sequence","style":"openai",
 "title":"收到回执时，任务还没有执行完",
 "actors":["提交方","队列","执行器"],
 "messages":[{"from":"提交方","to":"队列","label":"提交任务"},
             {"from":"队列","to":"提交方","label":"返回任务编号","return":true,"highlight":true},
             {"from":"队列","to":"执行器","label":"分派任务"},
             {"from":"执行器","to":"队列","label":"写入完成状态","return":true}],
 "alt":"队列先返回任务编号，再分派任务。","note":"示意协议，图中只表示先后。"}
```

图下可以写“提交方需要用编号查询完成状态。把回执计为成功会漏掉后续执行失败的任务。”

## limits

对比多种方案的一到两个上限。每列从零起算，虚线为 `limit`，读数在图外单独右对齐。`values` 与 `metrics` 按位置对应。每列可以指定 `max`，须为正且容纳所有读数和上限。数值、上限均为非负数。最多突出一行，突出哪一行由作者决定。只用于上限型指标。比较下限、区间或同口径跨列大小时另选布局。

```json
{"name":"budget","kind":"limits","style":"openai",
 "title":"3 种方案中，只有分批处理同时满足两项上限",
 "metrics":[{"label":"耗时","unit":"ms","limit":200,"max":300},
            {"label":"峰值内存","unit":"MiB","limit":512,"max":768}],
 "items":[{"label":"串行","values":[265,320]},
          {"label":"全并行","values":[124,692]},
          {"label":"分批处理","values":[184,480],"highlight":true}],
 "note":"示意数据，虚线为上限。","alt":"分批处理耗时 184 ms，峰值内存 480 MiB，两项都在预算内。"}
```

图后点明分批处理仍有哪项风险。例如“分批处理只剩 32 MiB 内存余量。扩大输入前，先用最大的批次复测峰值。”正文同时写出 512 − 480 = 32 MiB，读者无图也能核对。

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
