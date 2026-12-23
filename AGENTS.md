# AGENTS

[English](#english) · [简体中文](#中文)

## English

### Keep personal and work information out of this repository

This repository is public. Nothing in it may identify the maintainer, an employer, or any work the maintainer does elsewhere. The rule covers files, file names, figures, sample articles, commit messages, commit author and committer fields, branch names, and pull request titles and descriptions.

Never write:

- real people's names, user names, email addresses, phone numbers or account IDs. The one exception is the repository owner's public GitHub handle in repository links;
- the name of an employer or of any company the maintainer works with, or their internal products, projects, code names, teams, domains and URLs;
- anything taken from work: code, designs, plans, documents, tickets, logs, chat messages, screenshots or data, including examples rewritten from them;
- machine details: host names, local user names, home-directory paths such as `/Users/<name>`, serial numbers, private IP addresses;
- credentials of any kind.

Examples, sample articles and figures use public sources, cited, or invented content that is clearly generic (`example.com`, "service A", "the old cache"). When a rule or lesson comes from real work, rewrite it as a general rule with an invented example before adding it.

Commit with a noreply address, for example `<id>+<login>@users.noreply.github.com`. Set it for your clone with `git config user.name` and `git config user.email`.

### Checks

Run this once after cloning:

```sh
git config core.hooksPath .githooks
```

- `post-commit` checks each new commit and reports problems. It cannot undo the commit, so fix the files and run `git commit --amend`.
- `pre-push` checks every commit that the push would publish and refuses the push if anything is found. Commits already on GitHub, such as `main` merged into your branch, are not checked again.
- CI runs the same script on the files and on a pull request's commits.

The script is `tools/check-private-info.py`. Run it with no arguments to check the working tree. It looks for email addresses, home-directory paths, private IP addresses, tokens, keys, this machine's user and host names, and non-noreply commit emails. Words specific to you, such as your name, your employer and internal project names, go in `.git/info/private-terms`, one per line. That file stays on your machine. Never add those words to the repository, including to this file, to tests or to examples.

### Keep the README current

After committing, and always before opening a pull request, decide whether users need to learn about the change. If they do, update the docs in the same pull request, in English and Chinese. Do this without being asked.

- **`README.md` is the front page.** A newcomer should see in this order what matters most, what is supported, and the one command that sets it up. Keep it short, show a picture of each capability, and link to a guide for everything else.
- **`docs/guides/` holds the details:** setup, example requests and how it works, one file per capability.
- **`docs/showcase/` holds the pictures.** Use real output where it shows nothing personal. Otherwise draw it in `cards.html`, mark it as an illustration, and run `render.sh`.

| Update the README or a guide for | Leave both alone for |
|---|---|
| a plugin or skill that is added, removed or renamed | refactoring, tests and CI |
| new or changed setup steps, requirements, commands or settings | fixes that only restore what the README already promises |
| a change in what is shared, stored, allowed or asked for approval | tool parameters and settings that belong in the plugin's own README |
| something users will notice in everyday use | |

- Say what users can do now and what to watch out for. Leave out how the code changed.
- Check every statement against the code on the branch, not against commit messages. If a statement depends on another open pull request, say so in yours and merge it after that one.
- If neither needs the change, add a line to a commit message: `README: not needed, <reason>`.

`tools/check-readme.py` reminds you after each commit and before each push, through the hooks above. It looks for feature commits, breaking changes, and edits to a plugin's or skill's own documentation. It never blocks, and it misses changes that show none of these signs, so decide even when it is silent.

### Deliver a change

When a change is finished and committed on its own branch, deliver it with one command:

```sh
python3 tools/ship.py                                  # one commit: its message becomes the pull request
python3 tools/ship.py --title TITLE --body-file FILE   # several commits, or a longer description
```

It pushes the branch, opens a pull request into `main` and asks GitHub to merge it once CI has passed. Nobody has to come back to press Merge. Run it again after new commits, for example to fix CI.

- `main` requires one check, `ci-ok`. It passes only when the repository checks, the unit tests and the end-to-end tests of every plugin the change can affect have passed. `tools/ci.py` holds these rules.
- Always target `main`. A pull request into another feature branch shows as merged, but its code does not reach `main`. The script refuses it.
- If CI fails, fix the cause. Do not remove, skip or loosen a check to get a change through.
- Use `--no-merge` when the maintainer wants to look first, for changes that widen what a plugin may share, allow or run without asking, and for changes to CI or `tools/ship.py`. CI cannot judge those. It also turns auto-merge off for a pull request that already had it.
- After a merge, CI runs again on `main`, without the tests that need a Mac. If it fails there, two changes that each passed do not work together. Fix that before anything else.
- The Gemini tests and the iPhone test need one of GitHub's Macs, which this repository shares with PocketIon. PocketIon goes first: the job `a-free-mac` waits while it has macOS jobs running or waiting, so a merge can take hours. After almost six hours the job fails. Run the failed jobs again then.

CI cannot test the signed-in Gemini app or a paid model. Say in the pull request what you tried by hand and what nobody has tried.

### Writing skills

The five writing skills in `skills/` are built from `tools/writing-skills/src/`. Edit the sources, then rebuild from the repository root:

```sh
python3 tools/writing-skills/build.py --no-png --repo-skills skills
```

CI fails when `skills/` differs from a fresh build.

## 中文

### 仓库里不能有个人和工作信息

这是公开仓库。仓库里任何内容都不能让人认出维护者本人、维护者的雇主，或维护者在别处做的工作。规则适用于文件内容、文件名、配图、样例文章、提交信息、提交的作者和提交者、分支名，以及 PR 的标题和描述。

不能写：

- 真人的姓名、用户名、邮箱、电话、账号 ID。例外只有仓库链接里仓库所有者公开的 GitHub 用户名；
- 雇主或任何合作公司的名字，以及它们的内部产品、项目、代号、团队、域名和链接；
- 来自工作的任何东西：代码、设计、方案、文档、工单、日志、聊天记录、截图、数据，也包括从这些内容改写出来的例子；
- 设备信息：主机名、本机用户名、带用户名的路径（如 `/Users/<name>`）、序列号、内网 IP；
- 任何凭据。

例子、样例文章和配图只用公开来源（注明出处），或一看就是编出来的通用内容（`example.com`、「服务 A」「旧缓存」）。规则或经验来自真实工作时，先改写成通用规则，配一个编出来的例子，再加进来。

提交时用 noreply 邮箱，例如 `<id>+<login>@users.noreply.github.com`，用 `git config user.name` 和 `git config user.email` 设置到本地克隆。

### 检查

克隆后运行一次：

```sh
git config core.hooksPath .githooks
```

- `post-commit`：每次提交后检查这次提交并报告问题。提交已经生成，钩子撤不回来，改好文件后用 `git commit --amend`。
- `pre-push`：检查这次推送会新公开的每个提交，发现问题就拒绝推送。已经在 GitHub 上的提交（例如合并进分支的 `main`）不再重复检查。
- CI 用同一个脚本检查文件和 PR 里的提交。

脚本是 `tools/check-private-info.py`，不带参数运行时检查工作区。它查邮箱、带用户名的路径、内网 IP、令牌、密钥、本机用户名和主机名，以及不是 noreply 的提交邮箱。只跟你有关的词（你的名字、雇主、内部项目名）写进 `.git/info/private-terms`，一行一个。这个文件只在你本机，不会推送。这些词不能写进仓库，包括本文件、测试和例子。

### 让 README 跟上改动

每次提交后，最晚在创建 PR 之前，判断用户是否需要了解这次改动。需要的话，在同一个 PR 里更新文档，中英文都要改。不用等人提醒。

- **`README.md` 是首页。** 新读者依次看到：最重要的是什么、支持什么、用哪一条命令接入。保持简短，每项能力配一张图，其余内容链接到指南。
- **`docs/guides/` 放细节**：安装、使用例子和工作原理，每项能力一篇。
- **`docs/showcase/` 放图。** 真实画面里没有个人信息就用真实画面，否则在 `cards.html` 里画，标明是示意图，再运行 `render.sh`。

| 需要更新 README 或指南 | 都不用更新 |
|---|---|
| 新增、删除或重命名插件、Skill | 重构、测试、CI |
| 安装步骤、前提条件、命令或设置有变化 | 只是让行为恢复成 README 已经写明的样子 |
| 共享、保存、允许的内容或授权方式有变化 | 应该写在插件自己 README 里的工具参数和设置 |
| 用户日常使用时会注意到的变化 | |

- 写用户现在能做什么、要注意什么，不写代码怎么改的。
- 每句话都对照分支上的代码核实，不能只看提交信息。如果某句话依赖另一个还没合并的 PR，在自己的 PR 里写明，等那个 PR 合并后再合并。
- 不需要更新时，在提交信息里加一行：`README: not needed, <原因>`。

`tools/check-readme.py` 通过上面的钩子，在每次提交后和推送前提醒。它会找新功能提交、不兼容改动，以及对插件或 Skill 自带文档的修改。它不会拦截，也会漏掉没有这些迹象的改动，所以没有提醒时也要自己判断。

### 交付改动

改动做完并提交到自己的分支后，用一条命令交付：

```sh
python3 tools/ship.py                                  # 只有一个提交：提交信息就是 PR 内容
python3 tools/ship.py --title 标题 --body-file 文件      # 有多个提交，或需要更长的说明
```

它会推送分支，向 `main` 开 PR，并让 GitHub 在 CI 通过后自动合入，不用再回来点合并。之后有新提交（比如修 CI），再运行一次即可。

- `main` 只要求一个检查：`ci-ok`。仓库检查，以及这次改动可能影响到的每个插件的单元测试和端到端测试全部通过，它才会通过。规则写在 `tools/ci.py`。
- 目标分支始终是 `main`。合进其他功能分支的 PR 也会显示“已合并”，但代码没有进 `main`。脚本会拒绝这种 PR。
- CI 失败就修原因，不要为了合入而删除、跳过或放宽检查。
- 维护者想先看一眼时，用 `--no-merge`。改动会让插件多共享内容、多放行操作或少问一次，或者改的是 CI 和 `tools/ship.py` 时，也用它，这些 CI 判断不了。PR 已经开了自动合入时，它会一并关掉。
- 合入后 CI 会在 `main` 上再跑一次，但不含需要 Mac 的测试。如果这时失败，说明两个各自通过的改动放在一起有问题，先修它。
- Gemini 的测试和 iPhone 测试要用 GitHub 的 Mac，这些机器和 PocketIon 共用。PocketIon 优先：只要它有 macOS 任务在跑或在排队，`a-free-mac` 这个任务就一直等，所以合入可能要几小时。等了将近 6 小时还没轮到就会失败，这时重跑失败的任务即可。

CI 测不了已登录的 Gemini App 和付费模型。在 PR 里写明哪些手动试过，哪些还没人试过。

### 写作 Skill

`skills/` 里的 5 个写作 Skill 由 `tools/writing-skills/src/` 构建。改源文件后，在仓库根目录重新构建：

```sh
python3 tools/writing-skills/build.py --no-png --repo-skills skills
```

`skills/` 和重新构建的结果不一致时，CI 会失败。
