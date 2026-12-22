---
name: setup-codex-computer-use
description: Set up and verify the original OpenAI Codex Computer Use runtime and invocation skill for Antigravity and Gemini Mac. Use this for installation and for a Gemini local MCP connector that keeps loading or reports CLIENT_TIMEOUT.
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

The setup script uses LCU's documented Antigravity adapter with `--approval ask` and installs the invocation skill at `~/.gemini/config/skills/codex-computer-use/SKILL.md`. It reuses identical files and preserves existing local edits.

Before registering Antigravity hooks, explain the hook trade-off in `~/.gemini/config/hooks.json` in the user's language and let them decide:

- **`Stop` (required):** ends the LCU turn and releases the Computer Use cursor when a reply finishes.
- **`SessionStart` and `PreInvocation` (optional):** run on every Antigravity conversation (including normal chats that do not use Computer Use) to inject LCU's `cua_repl` instruction once per conversation and close a stale turn if a prior turn crashed without firing `Stop`.

If the user does not want `SessionStart` and `PreInvocation` running in normal chats, pass `--stop-hook-only` (for example, `bash skills/setup-codex-computer-use/scripts/setup.sh antigravity --stop-hook-only`) so only `Stop` is kept. LCU still delivers its instructions on the first `js` call, and `Stop` still cleans up turns normally.

Reopen Antigravity to load the MCP server and turn lifecycle hooks. In **Customizations → Installed → MCP Servers**, verify that `lcu` exposes `js` and `js_reset`. In a new **This Computer** conversation, enter `/Codex-Computer-Use` and check for `codex-computer-use` in the picker.

## Gemini Mac

Use the app's UI to complete both steps if you have a desktop tool. Within Gemini, you can also use Gemini's native skill creation action with the `SKILL.md` printed by the setup command. Keep the name, description, and instructions from that file. If you have neither capability, provide the printed file path and upload steps and report that the app import is pending.

1. Open **Customize → Skills** and search for `codex-computer-use`. If it is missing, use **Create → Upload skill → Files** and select the exact `Import file` path printed by setup. Confirm the imported preview is named `codex-computer-use`, click **Create**, and wait for it to appear in Skills. Reuse the existing entry if it is already present. Do this step even if the connector setup is pending.
2. Open **Customize → Connectors → Custom → Local MCP**. Use the connector name and command printed by the script. Keep the default file-access setting and follow the app's connection review. Reuse a working connector if one is already configured for this relay.
3. In a new **Task**, select the skill and explicitly select the local connector by the name printed by setup. Use `/` on builds that show the Skills picker there. Run the verification below from that task.

The relay listens on `127.0.0.1:18766`. Its authentication file lives under `~/.local/share/codex-computer-use-relay/` and is readable by its owner. Restart the relay with the same `gemini` setup command when needed. Stop it with Control-C when the session is over.

Gemini's local MCP interface has no documented task-end hook. LCU 0.17.0 or later cleans up after 60 seconds with no active tool call. If Gemini disconnects after its calls complete, the relay keeps that idle backend alive briefly so LCU can finish cleanup. If Gemini disconnects with a call still running, the relay closes LCU's input immediately to interrupt it. The next task can use the same listener. Set `LCU_IDLE_END_MS` to a longer interval when tasks often pause for more than a minute between tool calls. Restart an existing relay after updating. [LCU idle cleanup](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#plain-mcp-clients-lcu-mcp)

## Verify from the selected client

Use the [`codex-computer-use` skill](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/codex-computer-use) to call the selected connector's `js` and return a count from `cua.listApps({emit:false})`. Check the actual tool result in the new conversation. A returned count verifies the client-to-runtime path. For a requested desktop action, verify that action separately in a harmless target window such as Calculator. If the original failure was `client:list_mcp`, also rerun that call in a new Gemini task and record whether it completed and which entries reported errors.

On Gemini Mac, click or type in Calculator so the Computer Use cursor appears. Keep the relay running after the task ends. Check that the cursor disappears after the idle interval, then start a second task and verify that Calculator still responds through the same relay.

Before testing a target app, tell the user that macOS may show a local `lcu-owner-auth` prompt when authorizing that app. Ask them to check the app name and approve in the system dialog with Touch ID or their Mac login password. For Calculator, the prompt names `Calculator (com.apple.calculator)`. An “always allow” approval lasts until revoked. If the client cannot show LCU's in-app approval, follow the app-specific authorization instructions in the LCU documentation. Wait for the user to complete the authorization before retrying.

## Diagnose Gemini MCP timeouts

1. **Check the selected connector.** Confirm the local relay is running and compare the connector's command with the one printed by `setup.sh gemini`. The default relay port is `18766`. The Gemini command starts the thin relay client, which uses the host-side LCU process to reach the ChatGPT app's runtime. A direct LCU command registered in Gemini can fail during startup when the Gemini sandbox blocks access to that runtime. Keep the default file-access setting for the tested relay configuration.
2. **Identify the failing server during discovery.** Gemini Task mode can discover the Antigravity entries from `~/.gemini/config/mcp_config.json` alongside connectors registered in the Gemini UI. A `CLIENT_TIMEOUT` on `client:list_mcp` can occur before the selected relay is called. Use the Gemini logs to match the error to a server ID and compare that ID with the shared config. Disconnecting or replacing a Gemini UI connector has no effect on its separate Antigravity entry.

   ```sh
   log show --last 10m --info --style compact \
     --predicate 'process == "Gemini" AND (eventMessage CONTAINS "list_mcp" OR eventMessage CONTAINS "[StdioMCPClient]" OR eventMessage CONTAINS "Failed to list tools")'
   ```

3. **Retry after correcting the failing startup path.** Preserve unrelated MCP entries. If Gemini continues using stale startup state, close and reopen it once it is safe to interrupt running tasks. Start a new Gemini task. Verify that `client:list_mcp` completes, then call the selected relay's `js` and check the actual result. If the client permits a direct call while full discovery is failing, use it to verify the relay and report discovery as a separate outstanding failure.

In one Gemini Task-mode run, `client:list_mcp` waited 25 seconds while an InstrumentsMCP entry exited during startup. The replacement Gemini connector used the same pinned InstrumentsMCP build from a user-local install directory with an absolute Node path. After reopening Gemini, discovery completed and the selected Codex relay returned an application count. The imported Antigravity entries `instruments`, `lcu`, and `xcode` still reported immediate startup errors. Report those errors by server ID, along with the discovery result and the direct tool result. Check `instruments_status` and `xctrace` separately if the user also needs iOS profiling.

[LCU installation and approvals](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/INSTALLATION.md) · [OpenAI Computer Use](https://learn.chatgpt.com/docs/computer-use) · [Antigravity MCP configuration](https://antigravity.google/docs/mcp/) · [Antigravity skill discovery](https://antigravity.google/docs/skills/) · [Gemini Skills](https://support.google.com/gemini/answer/17094296)
