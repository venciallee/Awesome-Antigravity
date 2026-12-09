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
3. Bind to the requested app with `cua.getApp` and read the returned window state. Use current accessibility elements for input and inspect a fresh state after acting. Keep read-only requests read-only. Use `js_reset` only for stale JavaScript bindings or when requested. If LCU reports `Computer Use was not approved`, show the exact target app and ask the user to complete the supported authorization before retrying. If the connector or `js` is unavailable, report its actual error and point to the setup skill.
4. Report the observed result. A matching skill, visible connector, or MCP tool list alone verifies discovery. A returned observation or verified change establishes the task result.

Example: `/Codex-Computer-Use Read the current Calculator display and report its value.`

References: [Antigravity skill commands](https://antigravity.google/docs/skills/), [Gemini skill picker](https://support.google.com/gemini/answer/17094296).
