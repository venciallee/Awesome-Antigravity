# 出图、渲染和自查

配图写完不算完，要渲染成 PNG 并**真的看一眼**。这一页说怎么做，以及不能运行代码时怎么办。

## 1. 能运行 Python（Claude Code、Codex、Antigravity、claude.ai 的代码沙箱）

```bash
# 1. 写规格（见 figure-spec.md），一次可以写多张
python3 scripts/figkit.py figs.json -o figures

# 2. 渲染 + 量面积 + 查结构
python3 scripts/check.py fig figures/*.svg --png-dir figures

# 3. 打开 figures/*.png 逐张看；有问题改 figs.json 回到 1

# 4. 文章粗查
python3 scripts/check.py article article.md

# 5. 事实、自洽和连贯：列出事实、找出图里有正文没有的数字、打印主线视图、生成自检表草稿
python3 scripts/check.py facts article.md --figs figures/*.svg --table selfcheck.md
```

要做视频或动画时，出片和抽帧检查见 `video.md` 第 4 节。

路径说明：`scripts/` 指本 skill 目录下的 scripts 文件夹。在 Claude Code 里可以写成 `${CLAUDE_SKILL_DIR}/scripts/figkit.py`；其他平台用 skill 目录的实际路径，或者先把两个脚本复制到工作目录。

check.py 依次尝试这些渲染器，有一个能用就行：

1. 本机 Chrome / Edge / Chromium（无头模式截图，也就是不打开窗口直接截图，效果最接近浏览器）
2. Python 的 playwright
3. Python 的 cairosvg（不会自动找中文字体，脚本会换成系统里能找到的中文字体）
4. `rsvg-convert`

都没有时，脚本会说明缺什么。要装依赖（例如 `pip install cairosvg pillow`）先问用户；不装也能继续：只做结构检查，跳过面积统计，并在交付时说明 PNG 没有渲染。

### check.py 报的问题怎么改

| 报警 | 意思 | 改法 |
|---|---|---|
| 底色 + 白 < 60% | 图太满 | 去掉容器底色、减少节点、拆成系列 |
| 强调色 > 10% | 强调太多 | 只留一个强调，其余回到灰 |
| 没有用到强调色 | 没有重点 | 给结论所在的那一个元素上强调色；纯架构图（Devin）可以忽略 |
| 深色 > 6% | 黑块太多 | 深色只留给一个根节点或一条主线 |
| 出现第二种彩色 | 颜色分散 | 换成灰；颜色本身表示类别时加 `--allow-categories` |
| 字号超过 4 种 | 层级乱 | 只用标题 / 名字 / 注释三档 |
| 节点里超过 2 行字 | 框里塞了文档 | 留名字，细节放正文或图注 |
| 有图例 | 读者要来回对照 | 改成直接标注 |
| 结论里没有数字 | 结论不具体 | 标题或副标题写出数字 |

脚本只能抓表面问题。下面几件事只有看 PNG 才知道：

- 第一眼落在哪？是不是结论所在的元素？
- 有没有字压线、出框、挤在一起？
- 箭头方向是否一致，有没有交叉？
- 缩到手机宽（约 375px）还能不能看清最小的字？

## 2. 不能运行代码（Gemini App 不开代码执行时、普通对话）

1. 从 `assets/templates/` 里挑最接近的模板，照着改 SVG 源码：只改文字、节点数和坐标，不动色值和字号。
2. 输出内联 SVG（或包在一个 HTML 页面里），让用户在浏览器打开。
3. 逐条过一遍 `common-figures.md` 末尾的自查清单，把结果写在交付说明里，并明确说「图没有渲染检查，请打开看一眼」。

## 3. 交付物

- `article.md`：正文，图片用相对路径引用，每张图有 alt（一句带数字的结论）。
- `figures/*.svg` 和 `figures/*.png`。
- `figs.json`：规格，方便以后改。
- 一段自查记录：check.py 的结果，加上你看 PNG 时发现并改掉的问题。
- 自检表：按 `facts-and-flow.md` 第 6 节，每个事实一行，写清位置、来源、是否通过；没通过又没改的单独说明。
- 做了视频时：`video.mp4`、`video.srt`、`storyboard.png`、`video.json` 和抽帧联系表。

## 4. 平台差异

| 平台 | 能跑脚本 | 说明 |
|---|---|---|
| Claude Code | 能 | 最完整 |
| Codex（CLI / App） | 能 | 沙箱默认可能禁网，不影响出图 |
| Antigravity | 能 | 单个文件读取上限 800 行，脚本都在上限内 |
| claude.ai | 能（需开启代码执行） | skill 文件夹会复制到沙箱，用相对路径 |
| Gemini App | 部分 | 脚本不能联网；没有代码执行时按第 2 节手改模板 |

视频合成和抽帧要 ffmpeg。本机没有时不要擅自安装，先问用户；不装也能交付分镜表（见 `video.md` 第 4 节）。
