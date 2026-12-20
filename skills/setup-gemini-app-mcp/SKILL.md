---
name: setup-gemini-app-mcp
description: Install or verify Gemini App MCP and its gemini-app coding skill on macOS for Codex, Claude Code or Antigravity. Use for /setup-gemini-app-mcp and setup requests. Do not dispatch coding tasks during setup.
---

# /setup-gemini-app-mcp

Run the bundled installer yourself on the user's Mac. Resolve `scripts/setup.mjs` relative to this SKILL.md, even when the user's working directory is a different project. Use the current client unless the user named another. Use `codex`, `claude` or `antigravity`. In Antigravity use a This Computer session. Never register the server inside Gemini.

1. Run `node "<skill-dir>/scripts/setup.mjs" <client>` with no repository argument first. This reuses the registered allowlist. If it reports `REPO_REQUIRED`, find the current Git root with `git rev-parse --show-toplevel`. Ask the user which repository roots they authorize unless they already explicitly named them for setup. Tell them that dispatch makes **all tracked files and Git metadata** in a committed snapshot available to the signed-in Gemini account. Never infer consent from the working directory. If the user declines, stop.
2. For a new registration run `node "<skill-dir>/scripts/setup.mjs" <client> "<approved-root>"` with each approved root as a separate argument. Use the local Mac context with access to the user's client settings. The installer uses a content-verified public release from a matching checkout or fetches it from GitHub. It builds the Swift helper, installs the runtime and gemini-app skill, registers the server and runs local checks. No npm publication or API key is needed. Never modify a conflicting entry or expand access automatically.
3. Report registration, eight-tool discovery, and Gemini Accessibility readiness separately. If only the last check fails, keep the existing install. Ask the user to open and sign in to Gemini or review macOS Accessibility for the launching host as appropriate. Re-run the same command to verify. Never change system permissions, answer approval dialogs, share files or send a test prompt for the user.
4. Explain that the client may need a new conversation or reload. If connected, confirm the eight gemini-app tools are available. Suggest selecting `gemini-app` for coding. Remind the user that Codex, Claude Code or Antigravity owns review and external verification.

Rule One applies throughout. If the client, account, data scope or effects are unclear, stop before acting and let the user decide.
