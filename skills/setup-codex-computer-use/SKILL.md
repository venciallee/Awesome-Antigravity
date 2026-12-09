---
name: setup-codex-computer-use
description: Set up the original OpenAI Codex Computer Use runtime for Antigravity and Gemini Mac through LCU. Use this when the user asks to install, connect, or troubleshoot Codex Computer Use on their Apple Silicon Mac.
---

# Set up Codex Computer Use

Use the original OpenAI-signed Computer Use runtime from the installed ChatGPT desktop app. LCU provides the MCP adapter and uses that runtime in place. The Gemini connector reaches LCU through an authenticated loopback relay.

## Run setup from the Mac

Run from the local Mac that will perform the desktop operations. The prerequisites are Apple Silicon macOS, the official ChatGPT desktop app with Computer Use installed, and the selected client. The Gemini relay uses Node.js 20 or later.

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

Replace `both` with `antigravity` or `gemini` to set up one client. Resolve the script relative to this skill when it is installed separately. The installer downloads a pinned LCU release if needed and verifies its SHA-256 before installing. An existing LCU install is reused.

In Antigravity, use a **This Computer** session. Run the script in the local macOS Terminal if the agent's command environment cannot start macOS app services or open its loopback listener. For an imported Gemini skill, run the repository script in Terminal. Gemini's uploaded skill scripts cannot download dependencies.

## Antigravity

The setup script uses LCU's documented Antigravity adapter with `--approval ask`. This registers the `lcu` MCP server and the turn lifecycle hooks in the user's Antigravity configuration. Reopen Antigravity to load them. In **Customizations → Installed → MCP Servers**, verify that `lcu` exposes `js` and `js_reset`.

## Gemini Mac

Keep the setup process running in Terminal. In the Gemini desktop app, open **Customize → Connectors → Custom → Local MCP**. Use the connector name and command printed by the script. Keep the default file-access setting and follow the app's connection review. Select that connector in a **Task** when using the invocation skill.

The relay listens on `127.0.0.1:18766`. Its authentication file lives under `~/.local/share/codex-computer-use-relay/` and is readable by its owner. Restart the relay with the same `gemini` setup command when needed. Stop it with Control-C when the session is over.

## Verify from the selected client

Use the [`codex-computer-use` skill](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/codex-computer-use) to call `js` and return a count from `cua.listApps({emit:false})`. This verifies a real runtime call. Then test one harmless target window, such as Calculator. Complete any app authorization through LCU or macOS. If the client cannot show the prompt, follow LCU's app-specific authorization instructions.

If Gemini displays the connector but continues loading its actions, test the actual `js` call and confirm the Terminal relay is running. A listed connector alone verifies registration. If the relay never accepts a session, report the client connection error before attempting desktop actions.

References: [LCU installation and approvals](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/INSTALLATION.md), [OpenAI Computer Use](https://learn.chatgpt.com/docs/computer-use), [Gemini Skills](https://support.google.com/gemini/answer/17094296).
