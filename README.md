# Awesome-Antigravity

[English](#english) · [简体中文](#中文)

## English

**Make Antigravity better.** Here you find ready-to-install plugins and skills for [Google Antigravity](https://antigravity.google) and the Gemini Mac app. Some also work in Codex and Claude Code.

**Try these two first:** [let Gemini write code for your agent](docs/guides/gemini-app.md#english), and [let Antigravity test your mobile app](docs/guides/mobile-use.md#english).

### What it supports

<table>
<tr>
<td width="420"><a href="docs/guides/gemini-app.md#english"><img src="docs/showcase/gemini-app.en.png" width="400" alt="Codex asks Gemini for a script. Two of seven checks fail, Gemini fixes them, and all seven pass."></a></td>
<td>

**[Hand coding tasks to Gemini](docs/guides/gemini-app.md#english)**

Gemini writes the code. Your agent tests it and sends failures back.

**Works in:** Codex, Claude Code, Antigravity<br>
**Needs:** Gemini Mac app, signed in. No API key.

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/mobile-use.md#english"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/mobile-use.en.jpg"><img src="docs/showcase/mobile-use.en.webp" width="400" alt="Mobile Use scrolls the iPhone settings, opens Appearance and taps Dark, and the screen turns dark"></picture></a></td>
<td>

**[Test mobile apps](docs/guides/mobile-use.md#english)**

It taps through your app on a simulator while you watch live.

**Works in:** Antigravity<br>
**Needs:** Xcode for iOS and watchOS, or the Android SDK

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/agy-design.md#english"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/agy-design.en.png"><img src="docs/showcase/agy-design.en.webp" width="400" alt="AGY Design canvas showing an iPhone 16 Pro, Apple Watch Ultra 3 and 16:9 keynote slide morphing live via zero-token Tweaks, passing WCAG checks and exporting to PPTX"></picture></a></td>
<td>

**[Design UI, mobile UE and decks locally (AGY Design)](docs/guides/agy-design.md#english)**

Design interfaces, campaign artwork, game scenes and motion on a local canvas. [Extend the scene library](docs/guides/agy-design.md#choose-a-scene), check accessibility and export to PPTX, PDF or Figma. Optional [Banana Design](docs/guides/agy-design.md#banana-design) lets you compare online image concepts before building editable screens.

**Works in:** Antigravity<br>
**Needs:** Node.js 22+. Chrome, Blender and ffmpeg are optional.

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/xcode.md#english"><img src="docs/showcase/xcode.en.png" width="400" alt="The build succeeds, 48 tests pass, and a chart shows that loadCache takes 62% of CPU time during launch"></a></td>
<td>

**[Build, test and profile iOS apps](docs/guides/xcode.md#english)**

It runs your Xcode project's tests and finds what makes the app slow.

**Works in:** Antigravity<br>
**Needs:** Xcode

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/codex-computer-use.md#english"><img src="docs/showcase/codex-computer-use.en.png" width="400" alt="The agent opens Calculator, works out 128 × 46 and reports 5,888"></a></td>
<td>

**[Operate the apps on your Mac](docs/guides/codex-computer-use.md#english)**

It clicks, types and reads the screen in the apps you approve.

**Works in:** Antigravity, Gemini Mac app<br>
**Needs:** Apple silicon, ChatGPT desktop app

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/writing.md#english"><img src="docs/showcase/writing.png" width="400" alt="The start of a sample article in Chinese, with a flow diagram and a bar chart"></a></td>
<td>

**[Write technical articles with figures](docs/guides/writing.md#english)**

It writes the text, draws the figures and checks the facts.

**Works in:** Antigravity, Codex, Claude Code, claude.ai, Gemini app<br>
**Needs:** Python 3

</td>
</tr>
</table>

The mobile, AGY Design and article pictures show real output (the sample article is in Chinese). The others are illustrations.

### Set up with one command

Get the code first. Most commands below also need Node.js 20 or later.

```sh
git clone https://github.com/venciallee/Awesome-Antigravity.git && cd Awesome-Antigravity
```

Run the command for what you want, then reopen your client.

**Hand coding tasks to Gemini.** Replace `claude` with `codex` or `antigravity` if you use one of those. Gemini can read everything committed in the repository you name.

```sh
node skills/setup-gemini-app-mcp/scripts/setup.mjs claude /path/to/your-repo
```

**Test mobile apps**

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
```

**Design UI, mobile UE and decks locally (AGY Design).** Needs Node.js 22 or later. Links the plugin, checks Node and optional engines, and runs a local MCP smoke check. See [the install guide](docs/guides/agy-design.md#set-up) for `/setup-agy-design` skill setup, `--copy` and manual steps. Use [`/design-cg`](docs/guides/agy-design.md#games-and-animation) for games and animation.

```sh
node skills/setup-agy-design/scripts/setup.mjs
```

**Use Xcode and Instruments.** Afterwards, [allow external agents in Xcode](docs/guides/xcode.md#set-up).

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

**Operate Mac apps.** This is for Antigravity. The Gemini Mac app needs [a few more steps](docs/guides/codex-computer-use.md#set-up).

```sh
bash skills/setup-codex-computer-use/scripts/setup.sh antigravity
```

**Write articles.** This is for Antigravity. See [the other clients](docs/guides/writing.md#set-up).

```sh
mkdir -p ~/.gemini/config/skills && cp -R skills/write-* ~/.gemini/config/skills/
```

### Usage and how it works

| | Usage | How it works |
|---|---|---|
| Hand coding tasks to Gemini | [Examples](docs/guides/gemini-app.md#use-it) | [Read](docs/guides/gemini-app.md#how-it-works) |
| Test mobile apps | [Examples](docs/guides/mobile-use.md#use-it) | [Read](docs/guides/mobile-use.md#how-it-works) |
| Design UI, mobile UE and decks locally | [Examples](docs/guides/agy-design.md#use-it) | [Read](docs/guides/agy-design.md#how-it-works) |
| Use Xcode and Instruments | [Examples](docs/guides/xcode.md#use-it) | [Read](docs/guides/xcode.md#how-it-works) |
| Operate Mac apps | [Examples](docs/guides/codex-computer-use.md#use-it) | [Read](docs/guides/codex-computer-use.md#how-it-works) |
| Write articles | [Examples](docs/guides/writing.md#use-it) | [Read](docs/guides/writing.md#how-it-works) |

### Also useful

[PocketIon](https://github.com/venciallee/PocketIon) lets you follow Antigravity sessions and approve commands from your iPhone, Apple Watch or Android phone. [App Store](https://apps.apple.com/us/app/pocketion/id6844347255) (not yet in mainland China). It is the maintainer's own unofficial app, not affiliated with or endorsed by Google.

To contribute, read [`AGENTS.md`](AGENTS.md) first. This repository is public, so nothing in it may contain personal or work information.

### Notices & license

- **Independent project:** Awesome-Antigravity is an independent, unofficial open-source project and is not affiliated with, sponsored by, or endorsed by Google, Apple, Anthropic, OpenAI, Cursor, Cognition, Figma, or any other vendor mentioned here. All product names and trademarks belong to their respective owners.
- **Style guides & packs:** The writing skills (`write-like-*`) and design packs distill patterns from public documentation and public engineering posts; they do not represent official vendor guidelines.
- **Third-party software & terms:** This repository is released under the [MIT License](LICENSE), which covers only the code in this repository. Setup scripts download third-party open-source projects (such as `amontlabs/lcu`, `instruments-mcp-server`, or `idb`) and integrate with locally installed third-party apps; each remains subject to its own license and terms of service, and you are responsible for ensuring your use complies with applicable terms and organizational policies.

## 中文

**让 Antigravity 更好用。** 这里提供装好就能用的插件和 Skill，主要面向 [Google Antigravity](https://antigravity.google) 和 Gemini Mac App，部分也支持 Codex 和 Claude Code。

**最值得先试的两个：**[让 Gemini 替你的 Agent 写代码](docs/guides/gemini-app.md#中文)，[让 Antigravity 测试你的移动 App](docs/guides/mobile-use.md#中文)。

### 支持什么

<table>
<tr>
<td width="420"><a href="docs/guides/gemini-app.md#中文"><img src="docs/showcase/gemini-app.zh.png" width="400" alt="Codex 让 Gemini 写一个脚本，7 项验收有 2 项没过，Gemini 修好后全部通过"></a></td>
<td>

**[把编码任务交给 Gemini](docs/guides/gemini-app.md#中文)**

Gemini 写代码，你的 Agent 负责验收，没过就发回去返工。

**在哪里用**：Codex、Claude Code、Antigravity<br>
**还需要**：已登录的 Gemini Mac App，不需要 API Key

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/mobile-use.md#中文"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/mobile-use.zh.jpg"><img src="docs/showcase/mobile-use.zh.webp" width="400" alt="Mobile Use 在 iPhone 设置里上滑，打开外观，点击深色，界面随即变成深色"></picture></a></td>
<td>

**[测试移动 App](docs/guides/mobile-use.md#中文)**

在模拟器上操作你的 App 并检查结果，画面实时可见。

**在哪里用**：Antigravity<br>
**还需要**：iOS、watchOS 要 Xcode，Android 要 Android SDK

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/agy-design.md#中文"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/agy-design.zh.png"><img src="docs/showcase/agy-design.zh.webp" width="400" alt="AGY Design 本地画布动图：iPhone 16 Pro、Apple Watch Ultra 3 与 16:9 演示文稿三屏同步零 Token 调参、通过 WCAG 检查并一键导出 PPTX"></picture></a></td>
<td>

**[本地画移动端 UE、前端与 PPT 设计稿（AGY Design）](docs/guides/agy-design.md#中文)**

在本地画布设计界面、运营海报、游戏场景与动效。可[扩展场景库](docs/guides/agy-design.md#选择场景)、检查可访问性并导出 PPTX、PDF 或 Figma。也可用 [Banana Design](docs/guides/agy-design.md#banana-design-zh) 在线生成概念图，选定后再制作可编辑画板。

**在哪里用**：Antigravity<br>
**还需要**：Node.js 22 及以上；Chrome、Blender 和 ffmpeg 可选

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/xcode.md#中文"><img src="docs/showcase/xcode.zh.png" width="400" alt="构建成功，48 项测试通过，图表显示启动时 loadCache 占 62% 的 CPU 耗时"></a></td>
<td>

**[构建、测试 iOS App，排查性能](docs/guides/xcode.md#中文)**

直接跑你的 Xcode 项目，再找出是什么拖慢了 App。

**在哪里用**：Antigravity<br>
**还需要**：Xcode

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/codex-computer-use.md#中文"><img src="docs/showcase/codex-computer-use.zh.png" width="400" alt="Agent 打开计算器，算出 128 × 46 等于 5,888"></a></td>
<td>

**[操作 Mac 上的 App](docs/guides/codex-computer-use.md#中文)**

在你授权的 App 里点击、打字、读取界面。

**在哪里用**：Antigravity、Gemini Mac App<br>
**还需要**：Apple 芯片、ChatGPT 桌面 App

</td>
</tr>
<tr>
<td width="420"><a href="docs/guides/writing.md#中文"><img src="docs/showcase/writing.png" width="400" alt="一篇样例文章的开头，带一张流程图和一张条形图"></a></td>
<td>

**[写带配图的技术文章](docs/guides/writing.md#中文)**

写正文、画配图，交付前核对事实。

**在哪里用**：Antigravity、Codex、Claude Code、claude.ai、Gemini App<br>
**还需要**：Python 3

</td>
</tr>
</table>

移动 App、AGY Design 和文章三张图是真实效果，其余是示意图。

### 一条命令接入

先下载代码。下面的命令大多还需要 Node.js 20 或更高版本。

```sh
git clone https://github.com/venciallee/Awesome-Antigravity.git && cd Awesome-Antigravity
```

想用哪个就运行哪一条，然后重开客户端。

**把编码任务交给 Gemini。** 用 Codex 或 Antigravity 时，把 `claude` 换成 `codex` 或 `antigravity`。你填的仓库里，所有已提交的内容 Gemini 都能读到。

```sh
node skills/setup-gemini-app-mcp/scripts/setup.mjs claude /path/to/your-repo
```

**测试移动 App**

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
```

**本地画移动端 UE、前端与 PPT 设计稿（AGY Design）。** 需要 Node.js 22 或更高版本。脚本会自动链接插件、检查 Node 与可选引擎并跑通本地 MCP 探针；使用 `/setup-agy-design` Skill、`--copy` 或手动安装见[安装说明](docs/guides/agy-design.md#安装)。 游戏与动画请用 [`/design-cg`](docs/guides/agy-design.md#游戏与动画)。

```sh
node skills/setup-agy-design/scripts/setup.mjs
```

**接入 Xcode 和 Instruments。** 运行后还要[在 Xcode 里允许外部 Agent](docs/guides/xcode.md#安装)。

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

**操作 Mac 上的 App。** 这条用于 Antigravity，Gemini Mac App 还要[多做几步](docs/guides/codex-computer-use.md#安装)。

```sh
bash skills/setup-codex-computer-use/scripts/setup.sh antigravity
```

**写文章。** 这条用于 Antigravity，其他客户端见[安装说明](docs/guides/writing.md#安装)。

```sh
mkdir -p ~/.gemini/config/skills && cp -R skills/write-* ~/.gemini/config/skills/
```

### 用法和原理

| | 用法 | 原理 |
|---|---|---|
| 把编码任务交给 Gemini | [看例子](docs/guides/gemini-app.md#使用) | [看原理](docs/guides/gemini-app.md#工作原理) |
| 测试移动 App | [看例子](docs/guides/mobile-use.md#使用) | [看原理](docs/guides/mobile-use.md#工作原理) |
| 本地画移动端 UE、前端与 PPT 设计稿 | [看例子](docs/guides/agy-design.md#使用) | [看原理](docs/guides/agy-design.md#工作原理) |
| 接入 Xcode 和 Instruments | [看例子](docs/guides/xcode.md#使用) | [看原理](docs/guides/xcode.md#工作原理) |
| 操作 Mac 上的 App | [看例子](docs/guides/codex-computer-use.md#使用) | [看原理](docs/guides/codex-computer-use.md#工作原理) |
| 写文章 | [看例子](docs/guides/writing.md#使用) | [看原理](docs/guides/writing.md#工作原理) |

### 其他

[PocketIon](https://github.com/venciallee/PocketIon) 让你在 iPhone、Apple Watch 或 Android 手机上查看 Antigravity 会话、批准命令，可从 [App Store](https://apps.apple.com/us/app/pocketion/id6844347255) 下载（中国大陆区暂未上架）。它是本仓库维护者自己的非官方 App，与 Google 没有关联，也没有得到 Google 认可。

想参与修改，请先看 [`AGENTS.md`](AGENTS.md)。这是公开仓库，不能包含任何个人信息或工作信息。

### 声明与许可

- **独立非官方项目**：Awesome-Antigravity 是独立的社区开源项目，与 Google、Apple、Anthropic、OpenAI、Cursor、Cognition、Figma 及文中提及的其他厂商均无官方关联、赞助或背书；所有产品名称与商标均归其各自权利人所有。
- **写作与设计规范**：写作 Skill（`write-like-*`）与 Design Packs 仅基于公开文档和公开技术博客总结实践规律，不代表相关厂商的官方指南。
- **第三方组件与服务条款**：本仓库自身代码采用 [MIT 协议](LICENSE)开源。安装脚本会下载第三方开源组件（如 `amontlabs/lcu`、`instruments-mcp-server`、`idb` 等），并接入本机已安装的第三方应用；这些组件和应用分别受其各自的开源协议与服务条款约束，请在使用前自行确认符合相关条款与所在组织策略。
