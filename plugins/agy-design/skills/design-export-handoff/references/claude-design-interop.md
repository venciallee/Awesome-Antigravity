# Claude Design ↔ AGY Design Bidirectional Interop Playbook

Zero-dependency, file-based interop between cloud-hosted **Claude Design** (`claude.ai/design` / Claude Desktop) and local-first **AGY Design** (`.design/` Format v2).

---

## 1. Importing from Claude Design (`design_import_claude`)

Use `design_import_claude({ sourcePath, mode?, extractTokens?, extractTweaks?, preserveApproved?, overwriteModifiedDrafts?, dryRun? })` to ingest local files exported from Claude Design into `.design/`.

### Supported Inputs (`mode: "auto"`)
1. **Standalone HTML & Multi-Artboard Canvas HTML (`mode: "html"`)**:
   - Auto-detects single-screen HTML as well as multi-artboard containers (`<deck-stage> > section`, `[data-artboard]`, `[data-screen-label]`, `<design-canvas>`, and `<iframe srcdoc="...">` frames).
   - Preserves explicit coordinates (`x, y, w, h`), `1920×1080` slide metadata, or auto-places boards cleanly at `+80px` horizontal / `+240px` vertical spacing.
   - Runs a **6-step zero-CDN CSP sanitization pipeline** before writing to `.design/boards/`:
     1. Strips external `<script src="https://...">`, remote stylesheets/`@import`, and `<template id="__bundler_thumbnail">`.
     2. Normalizes Google Fonts / remote `@font-face` into Latin-first CJK-safe system stacks (keeping bundled local `.woff2` fonts via `registerAssetBlob()`).
     3. Unwraps `<iframe srcdoc="...">` into Open Shadow DOM HTML and strips remote `https://` iframes with diagnostics.
     4. Strips `eval()`/`new Function()`, shims benign `localStorage` to an in-memory `Map`, and stubs cloud-only `window.claude.complete(...)` with a diagnostic.
     5. Replaces remote `<img src="https://...">` with labeled neutral local SVG placeholders by default (`fetchRemoteAssets: false`; zero silent network fetches).
     6. Extracts `> 8 KiB` base64 `data:` images into SHA-256 deduplicated `.design/assets/blobs/`.
   - Mines `:root` / dark-mode CSS custom properties into `.design/tokens.css` & `tokens.json`, parses `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/` or `const TWEAKS = {...}` (zero `eval()`) into `.design/tweaks.json`, and converts sticky notes into anchored `CommentThread` entries.
2. **Handoff Directory or `.zip` Archive (`mode: "bundle"`)**:
   - Pure-Node `zlib` ZIP reader with Zip-Slip (`ERR_ZIP_TRAVERSAL`) and `500` files / `50 MiB` / `100:1` ratio (`ERR_ZIP_LIMIT`) guards.
   - Auto-discovers `boards/*.html`, `tokens.css`/`.json`, SHA-256 deduplicated `assets/` and `icons/*.svg`, and merges `README.md`/`HANDOFF.md` inside a delimited `<!-- claude-import:source=... -->` block in `.design/DESIGN.md` without overwriting user notes.
3. **PNG / JPEG / WebP Visual References (`mode: "images"`) + 2-Step AI Reconstruction**:
   - Reads header dimensions zero-dep, detects `@2x` mobile scale (e.g., `786×1704 → 393×852`), and lands a `tags: ["claude-import-ref"]` reference board backed by `.design/assets/blobs/`.
   - **Step-2 AI Reconstruction**: Inspect the imported blob PNG visually, author editable HTML+CSS right beside it at `(x + w + 80, y)` via `design_upsert_board` bound to `.design/tokens.css`, then run `design_probe` and `design_app_get_diff_pair` (YIQ pixel heatmap) to verify fidelity.
4. **Incremental Re-Import & Freeze Protection**:
   - Matches returning boards via `<!-- agy-design:sync ... -->` / `data-agy-sync-id`, `.design/.local/claude-import-map.json`, or normalized slug.
   - With `preserveApproved: true` (default), re-importing a modified board that matches an `approved` or `implemented` AGY board **never** overwrites it or crashes with `ERR_BOARD_FROZEN` — instead it calls `branchBoard()` to create `<id>-claude-v<N>` (`+80px` right) ready for 4-mode Visual/Structural Diff.
   - Pass `dryRun: true` to preview the full import plan and diagnostics with zero disk writes.

---

## 2. Exporting to Claude Design (`design_export`)

Pass `format: "claude-design"` (alias for `"claude-bundle"`), `"claude-bundle"`, `"claude-canvas-html"`, or `"claude-design-system"` to `design_export`.

### Three Deterministic Export Targets
1. **`claude-bundle`** *(Default, `.design/exports/claude-design-<slug>/` + `.zip`)*:
   - Upload the `.zip` into Claude Design chat/Desktop (or import the committed folder via GitHub) and paste `CLAUDE-IMPORT-PROMPT.md`.
   - Contains `CLAUDE-IMPORT-PROMPT.md`, `manifest.json`, Light-DOM flattened `boards/<id>.html`, resolved `design-system/` (`tokens.css`, `tokens.json`, `DESIGN.md`, `ue-spec.json`), `assets/`, `tweaks/tweaks.json`, and optional CDP `previews/<id>.png` (gracefully skipped when Chromium is absent).
2. **`claude-canvas-html`** *(Single `.design/exports/claude-canvas-<slug>.html`)*:
   - Drag-and-drop 1 offline `.html` file into Claude Design / Claude Desktop.
   - Renders all selected boards on a pannable canvas with 1-indexed `data-screen-label`, resolved `:root` tokens, round-trip sync headers, and strictly **one** valid `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/` JSON block + listener-before-announce `postMessage` Tweaks bridge.
3. **`claude-design-system`** *(`.design/exports/claude-ds-<slug>/` + `.zip`)*:
   - Tailored for Claude Design's **"Create / Choose design system"** workflow: bundles `CLAUDE-DS-PROMPT.md`, `tokens.css`, `tokens.json`, `DESIGN.md`, and 5 clean HTML specimen sheets matching Claude's 5 tabs (`01-colors.html`, `02-typography.html`, `03-spacing.html`, `04-components.html`, `05-brand.html`).

### Built-In Flattening, Mandatory Cloud Privacy Gate & Round-Trip Sync
- **Zero-Shadow-DOM Flattening**: `<ag-ios-frame>`, `<ag-android-frame>`, `<ag-miniprogram-frame>` (preserving `87×32px` top-right Capsule), `<ag-web-shell>`, `<ag-window-frame>`, `<ag-deck-stage>`, `<ag-doc-page>`, and `<ag-image-slot>` are compiled into clean semantic Light-DOM HTML+CSS (`data-ue-id` preserved, 1-indexed `data-screen-label` stamped).
- **Mandatory Cloud Privacy Gate (`privacyMode: "block"` Default)**: Because Claude Design is cloud-hosted, ALL `claude-*` exports default `privacyMode` to `"block"` and scan every outgoing text file (`boards/*.html`, `tokens.*`, `DESIGN.md`, `ue-spec.json`, `CLAUDE-*-PROMPT.md`, `manifest.json`, plus `.design/.local/privacy-terms.local`) before writing any file. Pass `privacyMode: "redact"` only if you want deterministic redaction instead of blocking.
- **Round-Trip Provenance**: Every exported board carries `<!-- agy-design:sync v=1 board=... uid=... rev=... sha256=... -->` and `data-agy-sync-id="<uid>"`, recorded in `.design/sync-map.json` (`claude` ledger alongside `figma`). Editing in Claude Design and re-importing via `design_import_claude` updates matching drafts or safely branches `approved` boards for instant side-by-side diffing instead of creating duplicates.

---

## 3. Fidelity & Boundary Matrix

| Element / Capability | Status | Practical Rule |
| :--- | :---: | :--- |
| Static HTML/CSS, Flex/Grid, inline SVG, multi-artboard `srcdoc` coords, `:root` tokens, local assets, `/*EDITMODE-BEGIN*/` Tweaks, round-trip `data-agy-sync-id` | **Lossless** | Round-trips cleanly with zero external runtime dependencies. |
| Google Fonts / remote images (default) / sticky notes / `localStorage` prototype state / PNG exports | **Mapped / Degraded** | Normalized to Latin-first stacks, neutral SVG placeholders, `CommentThread` pins, in-memory `Map` shim, or `claude-import-ref` boards + 2-step AI reconstruction. |
| Public Claude Design REST/RPC API, official Claude Design MCP server, direct local `.design/` mount | **Not Available** | Claude Design has no public write API or local mount; always transfer via deterministic HTML/ZIP exports (never brittle session/cookie scrapers). |
| External CDN JS frameworks (React/Babel Play CDN), `eval()`, live `window.claude.complete(...)` | **Unsupported Offline** | Blocked by Antigravity's `default-src 'none'` CSP; reported cleanly in `diagnostics[]`. |
