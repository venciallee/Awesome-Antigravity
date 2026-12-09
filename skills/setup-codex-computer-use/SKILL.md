---
name: setup-codex-computer-use
description: Set up the original OpenAI Codex Computer Use runtime, MCP connection, and codex-computer-use invocation skill for Antigravity and Gemini Mac. Use this when the user asks to install, connect, or troubleshoot Codex Computer Use on their Apple Silicon Mac.
---

# Set up Codex Computer Use

Use the original OpenAI-signed Computer Use runtime from the installed ChatGPT desktop app. LCU provides the MCP adapter and uses that runtime in place. The Gemini connector reaches LCU through an authenticated loopback relay.

## Run setup from the Mac

Run from the local Mac that will perform the desktop operations. The prerequisites are Apple Silicon macOS, the official ChatGPT desktop app with Computer Use installed, and the selected client. The Gemini relay uses Node.js 20 or later.

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

Replace `both` with `antigravity` or `gemini` to set up one client. Resolve the script relative to this skill when it is installed separately. The installer downloads a pinned LCU release if needed and verifies its SHA-256 before installing. An existing LCU install is reused.

When acting on a setup request, run the command and complete the selected client's steps below during the same request. Use a **This Computer** session in Antigravity. Run the script in local macOS Terminal if the agent's command environment cannot start macOS app services or open its loopback listener. Gemini's uploaded skill scripts cannot download dependencies, so use the local Terminal for that part. Keep the Gemini relay in its own terminal session while completing the app steps.

## Antigravity

The setup script uses LCU's documented Antigravity adapter with `--approval ask` and installs the invocation skill at `~/.gemini/config/skills/codex-computer-use/SKILL.md`. It reuses identical files and preserves existing local edits. Reopen Antigravity to load the MCP server and turn lifecycle hooks. In **Customizations → Installed → MCP Servers**, verify that `lcu` exposes `js` and `js_reset`. In a new **This Computer** conversation, enter `/Codex-Computer-Use` and check for `codex-computer-use` in the picker.

## Gemini Mac

Use the app's UI to complete both steps if you have a desktop tool. Within Gemini, you can also use Gemini's native skill creation action with the `SKILL.md` printed by the setup command. Keep the name, description, and instructions from that file. If you have neither capability, provide the printed file path and upload steps and report that the app import is pending.

1. Open **Customize → Skills** and search for `codex-computer-use`. If it is missing, use **Create → Upload skill → Files** and select the exact `Import file` path printed by setup. Confirm the imported preview is named `codex-computer-use`, click **Create**, and wait for it to appear in Skills. Reuse the existing entry if it is already present. Do this step even if the connector setup is pending.
2. Open **Customize → Connectors → Custom → Local MCP**. Use the connector name and command printed by the script. Keep the default file-access setting and follow the app's connection review. Reuse a working connector if one is already configured for this relay.
3. In a new **Task**, check that `@codex-computer-use` selects the skill and that the local connector is available. Use `/` on builds that show the Skills picker there.

The relay listens on `127.0.0.1:18766`. Its authentication file lives under `~/.local/share/codex-computer-use-relay/` and is readable by its owner. Restart the relay with the same `gemini` setup command when needed. Stop it with Control-C when the session is over.

## Verify from the selected client

Use the [`codex-computer-use` skill](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/codex-computer-use) to call `js` and return a count from `cua.listApps({emit:false})`. Then test one harmless target window, such as Calculator.

Before testing a target app, tell the user that macOS may show a local `lcu-owner-auth` prompt when authorizing that app. Ask them to check the app name and approve in the system dialog with Touch ID or their Mac login password. For Calculator, the prompt names `Calculator (com.apple.calculator)`. An “always allow” approval lasts until revoked. If the client cannot show LCU's in-app approval, follow the app-specific authorization instructions in the LCU documentation. Wait for the user to complete the authorization before retrying.

If Gemini displays the connector but continues loading its actions, test the actual `js` call and confirm the Terminal relay is running. A listed connector alone verifies registration. If the relay never accepts a session, report the client connection error before attempting desktop actions.

[LCU installation and approvals](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/INSTALLATION.md) · [OpenAI Computer Use](https://learn.chatgpt.com/docs/computer-use) · [Antigravity skill discovery](https://antigravity.google/docs/skills/) · [Gemini Skills](https://support.google.com/gemini/answer/17094296)
