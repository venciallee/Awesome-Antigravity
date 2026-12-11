# 写作 + 画图 skill：各平台安装说明

下面的命令都在 `tools/writing-skills/` 里运行。先执行一次 `python3 build.py`，生成 `dist/`（不入库）。Antigravity 用户也可以直接复制仓库根目录 `skills/` 里的同名文件夹。

一共 5 个 skill：

| skill | 做什么 | 怎么触发 |
|---|---|---|
| `write-and-draw` | 按任务自动选文章类型、目录、逻辑和四种风格之一，写正文并配图 | 直接说「帮我写一篇……并配图」，平台会自动用它；也可以手动点名 |
| `write-like-claude` | Claude 风格：类比 → 机制 → 数字 → 局限；暖白底珊瑚橙 | 只在点名时用 |
| `write-like-codex` | OpenAI 风格（Codex 团队的写法）：路线图开场、编号系列图、局限写进表格；白底一种蓝 | 只在点名时用 |
| `write-like-cursor` | Cursor 风格：短句断言、一句一段、少图、■ 收尾；一种橙 | 只在点名时用 |
| `write-like-devin` | Devin 风格：数字成对、人物场景、护栏绝对句、CTA；近白底电光蓝 | 只在点名时用 |

每个 skill 都是自包含的文件夹，包含四部分：

- `SKILL.md`：流程和硬规则。
- `references/`：写作规则、路由表、风格文件，以及事实与连贯自检（`facts-and-flow.md`）和视频规则（`video.md`）。
- `scripts/`：`figkit.py` 出图，`check.py` 渲染、自查和抽帧检查，`vidkit.py` 合成短视频。
- `assets/templates/`：四种风格的模板图。

脚本的依赖分三档：`figkit.py` 只用 Python 标准库；`check.py` 渲染 PNG 要本机 Chrome 或 `pip install cairosvg pillow`，量颜色要 Pillow；`vidkit.py` 和 `check.py video` 还要 ffmpeg。缺哪样，skill 会说明并换一种方式交付（比如没有 ffmpeg 就交分镜表）。

## 1. Claude Code

```bash
mkdir -p ~/.claude/skills
cp -R dist/claude-code/* ~/.claude/skills/
```

- 只想在某个项目里用：复制到项目的 `.claude/skills/`。
- 用法：`/write-and-draw 写一篇事故复盘，材料在 docs/incident.md`，或 `/write-like-cursor 讲讲我们的缓存优化`。
- 四个风格 skill 设了 `disable-model-invocation: true`，只在你输入斜杠命令时运行，不会自己跳出来。

## 2. claude.ai（网页 / 桌面 / 手机 App）

1. 设置里打开代码执行（skill 依赖它）。
2. Customize > Skills，逐个上传 `dist/claude-ai/` 里的 5 个 zip（每个 zip 第一层就是 skill 文件夹）。
3. 打开开关。对话里直接说要求，或说「用 write-like-devin 写……」。

claude.ai 上传只认 `name` 和 `description` 等规范字段，所以这里的 SKILL.md 去掉了 Claude Code 专用字段；风格 skill 靠描述里的「只在点名时使用」避免误触发。

## 3. Codex（CLI / IDE 插件 / App）

```bash
mkdir -p ~/.agents/skills
cp -R dist/codex/skills/* ~/.agents/skills/
```

- 也可以放在仓库的 `.agents/skills/`，只对这个仓库生效。
- 用法：输入 `$write-like-codex 写一篇架构说明……`，或用 `/skills` 菜单选。`write-and-draw` 也会按描述自动触发。
- 四个风格 skill 带了 `agents/openai.yaml`，其中 `allow_implicit_invocation: false`，只在点名时运行。
- **可选**：想要 `/` 开头的命令，把 `dist/codex/prompts/*.md` 复制到 `~/.codex/prompts/`，就能用 `/prompts:write-like-codex 你的要求`。官方已把这种自定义提示词标为弃用，未来可能失效。
- 旧版 Codex 读 `~/.codex/skills`；新版文档写的是 `~/.agents/skills`，两边都放也不冲突。

## 4. Antigravity（IDE / App / CLI）

```bash
mkdir -p ~/.gemini/config/skills
cp -R dist/antigravity/* ~/.gemini/config/skills/
```

- 只对某个工作区生效：复制到 `<工作区>/.agents/skills/`。
- 用法：App 和 CLI 里输入 `/write-like-claude 你的要求`；CLI 新加 skill 后运行一次 `/skills reload`。
- 独立版 IDE 也读旧位置 `~/.gemini/antigravity/skills/`，如果新位置不生效可以放那里。

## 5. Gemini App（gemini.google.com / Mac App）

1. 只能在网页版或 Mac App 上传。
2. Customize > Skills > Create > Upload，逐个上传 `dist/gemini-app/` 里的 5 个 zip（`SKILL.md` 在 zip 根目录）。
3. 用法：输入 `/` 或 `@` 选 skill（Google 正在把 `/` 改成 `@`），也会自动触发。

限制：

- Gemini 的 skill 脚本不能联网，没有代码执行时画不出 PNG。这时 skill 会照 `assets/templates/` 手改 SVG，并提醒你打开看一眼。
- 上传列表里没有 `.svg`，所以模板 SVG 的源码放在同名 `.md` 里，旁边是 PNG 预览。
- Gem 正在被 skill 取代：据 gHacks 报道，Google 在 2026-11-17 把个人账号的 Gem 转成 skill，2026-12-17 删掉旧 Gem。

## 6. 改规则

只改 `src/`，然后运行：

```bash
python3 build.py --repo-skills ../../skills
```

它会重新生成 `dist/` 下五个平台的版本，并更新仓库根目录 `skills/` 里的 5 个 Antigravity 版 skill（不带模板 PNG）。

## 7. 哪些是推断、哪些受平台限制

- **色值**：Claude 的主色、底色、灰色按 Anthropic 官方品牌规范核对过；其余（Claude 节点色，OpenAI、Cursor、Devin 全部）是截图取色，Cursor 的灰阶是按其白底黑字推出来的。原站 CSS 这次没能直接读到。
- **哪类文章用哪家风格**：按四家各自写得最多、最好的文章类型分配，是判断不是规定，随时可以点名换。
- **Codex 旧提示词里的 `$ARGUMENTS`**：按官方文档写法，未实测。
- **Gemini App 的 `/` 和 `@`**：Google 说正在从 `/` 换到 `@`，两种都写了。
- **样例里 Devin 的 Alice / Bob 场景、Devin 架构图的部件名**是示意，文中已标出；四篇样例里「我们的理解」「我们推测」这类说法是改写时加的判断，原文没有。
- **视频规则里四种风格的做法**是把各家静态图规则延伸到动画，属于推断；字幕的字数和速度上限来自 Netflix 字幕规范。

## 来源

- Claude Code skills：https://code.claude.com/docs/en/skills
- claude.ai 上传 skill：https://claude.com/docs/skills/how-to
- Codex skills：https://learn.chatgpt.com/docs/build-skills
- Codex 自定义提示词（弃用）：https://learn.chatgpt.com/docs/custom-prompts
- Antigravity skills：https://antigravity.google/docs/skills.md
- Gemini App skills：https://support.google.com/gemini/answer/18560919
- Anthropic 品牌规范 skill：https://github.com/anthropics/skills
- 样例事实：https://cursor.com/blog/self-summarization
- 字幕上限：https://partnerhelp.netflixstudios.com/hc/en-us/articles/215986007-Chinese-Simplified-Timed-Text-Style-Guide
- Gem 转 skill 的时间：https://ghacks.net/2026/11/05/google-will-turn-gemini-gems-into-skills-on-november-17-and-remove-the-old-gems-on-december-17
