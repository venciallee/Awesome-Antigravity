---
name: setup-agy-design
description: Install, update, and verify the AGY Design plugin for Google Antigravity, including local canvas MCP checks and optional Chrome, Blender, and ffmpeg detection. Use for /setup-agy-design or AGY Design installation and troubleshooting requests.
---

# Set up AGY Design in Antigravity

Run the bundled installer script on the user's machine from an Antigravity **This Computer** session or a local terminal. Resolve `scripts/setup.mjs` relative to this `SKILL.md`, even when the current workspace is a different repository.

```sh
node "<skill-dir>/scripts/setup.mjs"
```

## Prerequisites

- **Required:** Node.js 22 or later (no `npm install` or build step is needed; the plugin bundles a zero-dependency prebuilt runtime in `runtime/dist/`).
- **Optional local engines:**
  - **Chrome or Chromium** (or `CHROME_PATH` / `CHROMIUM_PATH`): enables headless CDP visual probes (`design_probe`), screenshot PPTX, vector PDF, and contact sheets.
  - **Blender** (`blender` in `PATH` or `BLENDER_PATH`): enables procedural `.glb` meshes and Cycles/EEVEE 3D studio renders. Without Blender, 3D scenes fall back to Pure-Three.js in the canvas.
  - **ffmpeg** (`ffmpeg` in `PATH` or `FFMPEG_PATH`): enables encoding motion-stage frame sequences into MP4/WebM videos.

## Installation behavior

1. **Inside an `Awesome-Antigravity` checkout:** the script detects `plugins/agy-design` locally and links `~/.gemini/config/plugins/agy-design` to it (`--copy` copies the plugin instead so the cloned repo can be moved or removed).
2. **Installed as a standalone skill** (copied into `~/.gemini/config/skills/setup-agy-design/` without the full repository): the script fetches `plugins/agy-design` from `https://github.com/venciallee/Awesome-Antigravity.git` into `~/.gemini/config/awesome-antigravity/agy-design` using a shallow Git archive and links `~/.gemini/config/plugins/agy-design` to it. Pass `--update` to refresh that managed copy from `main`.
3. **Existing installation safety:** if `~/.gemini/config/plugins/agy-design` already points to a different directory or is a regular folder, the script preserves it and stops instead of overwriting it. Ask the user before re-running with `--force`.
4. **Automatic verification:** after linking, the script verifies required plugin files (`plugin.json`, `mcp_config.json`, `runtime/dist/mcp-server.js`, `runtime/dist/ui/canvas.html`, `skills/design/SKILL.md`, `agents/design-verifier.md`), runs `doctor.js`, and executes a live local stdio MCP probe (`initialize`, `tools/list`, `resources/list` for `ui://agy-design/canvas.html`, and `design_doctor`).

## Verify or check an existing installation

Run read-only checks without modifying files:

```sh
node "<skill-dir>/scripts/setup.mjs" --check
```

When verifying a particular local build, run `node "<skill-dir>/scripts/setup.mjs" --check --source "<checkout-or-plugin>"`. It compares the runtime and bundled design inputs before starting a fresh MCP process. A mismatch leaves the installation unchanged. An already running session may still use an older build.

Then finish in Antigravity:

1. Reopen Antigravity (or reload plugins) so it loads `~/.gemini/config/plugins/agy-design`.
2. Check **Customizations → Installed → Plugins** (or **MCP Servers**) to confirm **AGY Design** (`agy-design`) is enabled.
3. Start a conversation and run `design_doctor` or type `/design` to open the side-pane canvas.

## Report results clearly

Report four items separately:

1. **Plugin link / install path** (`~/.gemini/config/plugins/agy-design` and its resolved source).
2. **Node.js readiness** (must be 22+).
3. **MCP smoke check** (tool count, `ui://agy-design/canvas.html` resource, and `design_doctor` result).
4. **Optional engines** (Chrome/Chromium, Blender, ffmpeg) — clarify that missing optional tools do not block core canvas design, static checks, or native editable PPTX export.

## Diagnose common issues

- **Node.js < 22 or `node` not found:** install Node.js 22+ (for example via Homebrew `brew install node` or nvm) and ensure it is on `PATH` (or in `/opt/homebrew/bin` / `/usr/local/bin`).
- **Existing path conflict:** inspect `~/.gemini/config/plugins/agy-design` with `ls -la` before deciding whether to keep it or re-run with `--force`.
- **Network unavailable in standalone mode:** clone `Awesome-Antigravity` locally and pass `--source /path/to/Awesome-Antigravity/plugins/agy-design`.
- **Optional engines missing:** set `CHROME_PATH`, `BLENDER_PATH`, or `FFMPEG_PATH` if installed in a non-standard location, then re-run `--check`.
