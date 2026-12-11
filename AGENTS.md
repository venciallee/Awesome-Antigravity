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
- `pre-push` checks every commit being pushed and refuses the push if anything is found.
- CI runs the same script on the files and on a pull request's commits.

The script is `tools/check-private-info.py`. Run it with no arguments to check the working tree. It looks for email addresses, home-directory paths, private IP addresses, tokens, keys, this machine's user and host names, and non-noreply commit emails. Words specific to you, such as your name, your employer and internal project names, go in `.git/info/private-terms`, one per line. That file stays on your machine. Never add those words to the repository, including to this file, to tests or to examples.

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
- `pre-push`：检查这次要推送的每个提交，发现问题就拒绝推送。
- CI 用同一个脚本检查文件和 PR 里的提交。

脚本是 `tools/check-private-info.py`，不带参数运行时检查工作区。它查邮箱、带用户名的路径、内网 IP、令牌、密钥、本机用户名和主机名，以及不是 noreply 的提交邮箱。只跟你有关的词（你的名字、雇主、内部项目名）写进 `.git/info/private-terms`，一行一个。这个文件只在你本机，不会推送。这些词不能写进仓库，包括本文件、测试和例子。

### 写作 Skill

`skills/` 里的 5 个写作 Skill 由 `tools/writing-skills/src/` 构建。改源文件后，在仓库根目录重新构建：

```sh
python3 tools/writing-skills/build.py --no-png --repo-skills skills
```

`skills/` 和重新构建的结果不一致时，CI 会失败。
