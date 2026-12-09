---
name: setup-xcode-mcp
description: Set up and verify Apple's Xcode MCP and InstrumentsMCP for Google Antigravity on macOS, including iOS builds, tests, previews, and performance profiling.
---

# Set up Xcode and Instruments MCP in Antigravity

Run the bundled script on the Mac that runs Xcode, using an Antigravity **This Computer** session or a local terminal. It needs Xcode, Git, and Node.js 20 or later with npm. The first install downloads InstrumentsMCP from its upstream repository and installs its locked npm dependencies.

```sh
node /path/to/setup-xcode-mcp/scripts/setup.mjs
```

Resolve the script path relative to this skill. The script adds `xcode` and `instruments` to `~/.gemini/config/mcp_config.json`, keeps existing entries, and builds the pinned InstrumentsMCP checkout beside the config. It backs up an existing config before writing. Both servers use local stdio. Node launches the compiled InstrumentsMCP server directly after installation.

In Xcode, open the project and check **Xcode → Settings → Intelligence → Allow External Agents to Use Xcode Tools**. Choose **While Xcode is Open** if external access is disabled and the user wants to enable it. Honor any workspace authorization prompt Xcode displays on the first project operation. The installer uses `DEVELOPER_DIR` for the two new entries and leaves the system `xcode-select` preference under the user's control. To use a different Xcode installation, supply its developer directory for this invocation.

```sh
DEVELOPER_DIR=/path/to/Xcode.app/Contents/Developer node /path/to/setup-xcode-mcp/scripts/setup.mjs
```

## Verify from Antigravity

1. Open **Customizations → Installed → MCP Servers** and check that `xcode` and `instruments` show enabled tools. If direct edits to the config are still absent, reopen Antigravity when it is safe to interrupt any running tasks.
2. In a **This Computer** session, call `XcodeListWorkspaces` on `xcode` (`XcodeListWindows` on older Xcode builds). If Xcode requests approval, use the intended workspace on this Mac. A successful tool list alone verifies discovery, and a workspace operation verifies authorization.
3. Call `instruments_status` on `instruments`. It should report `available: true` and the `xctrace` version. Analyze an existing `.trace` with `profile_cpu` and `trace_path`, or run a short recording on an explicitly selected app and device. Report the returned sample count and trace path. For a physical iPhone, make sure Xcode sees the device and the target app is running before attaching. Scripted taps and swipes on Simulator require AXe.

Re-run just the local stdio smoke checks with:

```sh
node /path/to/setup-xcode-mcp/scripts/setup.mjs --check
```

## Diagnose a failed check

- If the installer cannot find `mcpbridge` or `xctrace`, check that full Xcode is installed and has completed first launch. If the Mac has multiple versions, use `DEVELOPER_DIR` as above.
- If an existing entry fails, inspect that entry in the config before changing it. The script keeps existing definitions and reports their actual probe results. For an Xcode workspace authorization failure, use Xcode's own workspace approval flow.
- If `instruments_status` succeeds and recording fails, capture the actual `xctrace record` error. Local stdio and `xctrace version` can work within a sandbox that restricts profiling system services. A host recording followed by `profile_cpu` with its `trace_path` verifies the analysis flow separately.

Sources: [Apple Xcode MCP setup](https://developer.apple.com/documentation/xcode/giving-external-agents-access-to-xcode), [Antigravity MCP setup](https://antigravity.google/docs/mcp/), [InstrumentsMCP](https://github.com/nemanjavlahovic/instruments-mcp-server).
