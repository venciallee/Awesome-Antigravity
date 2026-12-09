# Awesome-Antigravity
Best practices about Antigravity and Gemini app

## Skills

- [Set up Xcode MCP and InstrumentsMCP](skills/setup-xcode-mcp/SKILL.md) for iOS development and performance profiling in Antigravity on macOS.
- [Set up Codex Computer Use](skills/setup-codex-computer-use/SKILL.md) and its invocation skill in Antigravity and Gemini Mac via LCU and a local MCP relay.
- [Use Codex Computer Use](skills/codex-computer-use/SKILL.md) with the `/codex-computer-use` skill. Type `/Codex-Computer-Use` in the picker and select the lowercase skill ID.

From this repository, run the setup directly:

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

To invoke it as `/setup-xcode-mcp` in Antigravity, copy the whole `skills/setup-xcode-mcp` directory to `~/.gemini/config/skills/`.

## Codex Computer Use

On Apple Silicon macOS, run this from a local Terminal:

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

Use `antigravity` or `gemini` instead of `both` to set up one client.

- **Antigravity** setup registers LCU and installs `codex-computer-use` globally. Reopen Antigravity and select the skill from `/` in a **This Computer** conversation.
- **Gemini Mac** setup starts the foreground relay and prints the local MCP command and the `SKILL.md` import path. The setup skill can finish both steps in the app when it has desktop access. In a Terminal-only setup, register the command under **Customize → Connectors → Custom → Local MCP**, then open **Customize → Skills → Create → Upload skill** and use the printed file if `codex-computer-use` is missing. Leave Terminal open while using the relay. Select the skill from `@` in a **Task**, or `/` on builds that use the slash picker.

To invoke setup from an agent, copy `skills/setup-codex-computer-use` into `~/.gemini/config/skills/` on Antigravity, or import its `SKILL.md` under **Customize → Skills** on Gemini Mac.
