---
name: codex-computer-use
description: Invoke the original OpenAI Codex Computer Use backend from Antigravity or Gemini Mac. Use when the user invokes /Codex-Computer-Use or /codex-computer-use, or explicitly asks for Codex Computer Use to observe or act in a desktop app.
---

# /Codex-Computer-Use

Use the original Codex Computer Use `cua` JavaScript API through the MCP server set up by [`setup-codex-computer-use`](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/setup-codex-computer-use).

## Select the client and tool

- **Antigravity:** start a **This Computer** conversation and select `codex-computer-use` from the `/` menu. Find the `js` tool belonging to the `lcu` MCP server. If the tool is loaded lazily, use Antigravity's MCP tool discovery and call the server named `lcu`.
- **Gemini Mac:** import this `SKILL.md` under **Customize → Skills**. In a **Task**, select this skill using `/` or `@`, depending on the picker, and explicitly select the local Codex Computer Use connector printed by setup. Call that connector's `js` tool. If `client:list_mcp` times out and a direct call is available, call the selected connector directly. Report the actual `js` result and the discovery error, and follow the [Gemini timeout checks](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/setup-codex-computer-use#diagnose-gemini-mcp-timeouts) to diagnose discovery.

The registered skill ID is `codex-computer-use`. If entering `/Codex-Computer-Use` does not surface it, type `/codex-computer-use` and select the match. Use the installed connector name to distinguish the original Codex runtime from the client's built-in desktop tools.

## Run the user's request

1. With no task after the command, call the selected server's `js` tool with the read-only check below and report the returned count. With a task, use the app and action the user specified. Ask about the target only when it is ambiguous and the choice matters.

   ```js
   nodeRepl.write({ count: (await cua.listApps({ emit: false })).length });
   ```

2. Before requesting access to an app that may need approval, tell the user in their language that macOS may show a local `lcu-owner-auth` prompt for that app. If it appears, ask them to check the app name and approve with Touch ID or their Mac login password in the system dialog. If the prompt says “always allow,” the approval lasts until revoked. Authenticate only in the macOS dialog. Wait for the user's approval when required and respect a denial.
3. Bind to the requested app with `cua.getApp` and read the returned window state. Use current accessibility elements for input and inspect a fresh state after acting. Keep read-only requests read-only. Use `js_reset` only for stale JavaScript bindings or when requested. If LCU reports `Computer Use was not approved`, follow **When app approval fails** below instead of retrying blindly. If the connector or `js` is unavailable, follow **When `lcu` or `js` is unavailable** below instead of surfacing only the raw error.
4. Report the observed result. A matching skill, visible connector, or MCP tool list alone verifies discovery. A returned observation or verified change establishes the task result.

## When app approval fails

If LCU reports `Computer Use was not approved` and the client cannot show an in-app approval dialog:

1. If local shell access is available, run `~/.local/share/lcu/current/bin/lcu apps allow <app>` (with at least a 300-second timeout) so macOS can show the `lcu-owner-auth` Touch ID or login-password dialog directly.
2. If `lcu apps allow` fails (for example, `EPERM` accessing `ComputerUseAppApprovals.json` under macOS Group Containers, or the host cannot show `lcu-owner-auth`), stop retrying and offer the user these two options in their language:
   - **Approve once in Codex / ChatGPT (recommended fallback, no macOS terminal permission changes needed):** open the Codex / ChatGPT desktop app, start a Computer Use prompt that performs a simple read-only check on the exact target app (such as reading its window title), and click **Always Allow**. The desktop app owns the shared `ComputerUseAppApprovals.json` store, so `lcu` picks up the approval immediately.
   - **Or run `lcu apps allow <app>` after granting terminal access:** in **System Settings → Privacy & Security**, grant the host app or terminal **Full Disk Access** (or allow access to other apps' data), reopen it, and run `~/.local/share/lcu/current/bin/lcu apps allow <app>`.
3. Remind the user that an **Always Allow** approval lasts until revoked with `~/.local/share/lcu/current/bin/lcu apps revoke <app>`, and wait for them to confirm before retrying `cua.getApp`.

## When `lcu` or `js` is unavailable

Do not just echo raw errors such as `tool js is not enabled for server lcu` (Antigravity returns this even when the `lcu` server is not installed or registered at all) or vaguely suggest checking settings. Before replying, run quick read-only checks if local file or shell access is available, then explain the exact gap in the user's language with one concrete fix:

- **Antigravity:** check `/Applications/ChatGPT.app` (or `~/Applications/ChatGPT.app`), `~/.local/share/lcu/current/bin/lcu`, and the `"lcu"` entry in `~/.gemini/config/mcp_config.json`.
  - If `ChatGPT.app` is missing, tell the user to install the official ChatGPT desktop app (with Computer Use) first, then run setup.
  - If `lcu` is not installed or missing from `mcp_config.json`, explain that only the skill is present and `lcu` has not been set up yet. Give the exact command (`bash skills/setup-codex-computer-use/scripts/setup.sh antigravity` from this repo, or follow [`setup-codex-computer-use`](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/setup-codex-computer-use)) and offer to run it, noting that Antigravity must be reopened afterward.
  - If `lcu` is installed and present in `mcp_config.json` but missing from the current session, tell the user setup is already on disk — reopen Antigravity (or check **Customizations → Installed → MCP Servers** to confirm `lcu` is enabled) and retry in a new **This Computer** conversation.
- **Gemini Mac:** check whether the local connector was selected in the Task, whether `~/.local/share/codex-computer-use-relay/relay.json` exists, and whether the relay is running. If the relay is stopped, tell the user to run `bash skills/setup-codex-computer-use/scripts/setup.sh gemini` in a local Terminal and keep that window open. For `client:list_mcp` timeouts, follow the [Gemini timeout checks](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/setup-codex-computer-use#diagnose-gemini-mcp-timeouts).
- **Without local inspection access:** explain plainly that `lcu` / `js` is not loaded in this session, note the likely cause (setup not run, client not reopened, or connector not selected), and link to [`setup-codex-computer-use`](https://github.com/venciallee/Awesome-Antigravity/tree/main/skills/setup-codex-computer-use). Include the raw error only as secondary detail.

Example: `/Codex-Computer-Use Read the current Calculator display and report its value.`

References: [Antigravity skill commands](https://antigravity.google/docs/skills/), [Gemini skill picker](https://support.google.com/gemini/answer/17094296).
