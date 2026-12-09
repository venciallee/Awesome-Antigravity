# Awesome-Antigravity
Best practices about Antigravity and Gemini app

## Skills

- [Set up Xcode MCP and InstrumentsMCP](skills/setup-xcode-mcp/SKILL.md) for iOS development and performance profiling in Antigravity on macOS.
- [Set up Codex Computer Use](skills/setup-codex-computer-use/SKILL.md) in Antigravity and Gemini Mac via LCU and a local MCP relay.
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

The installer registers Antigravity's LCU adapter and starts the foreground Gemini relay. In Gemini Mac, use the printed command under **Customize → Connectors → Custom → Local MCP** and complete the connection review. Leave Terminal open while using the relay. Use `antigravity` or `gemini` instead of `both` to prepare just one client.

To activate the skills, copy both `skills/setup-codex-computer-use` and `skills/codex-computer-use` to `~/.gemini/config/skills/` for Antigravity. In Gemini Mac, import their `SKILL.md` files individually from **Customize → Skills**. Select `codex-computer-use` from the `/` picker, or `@` on Gemini builds that use the updated picker.
