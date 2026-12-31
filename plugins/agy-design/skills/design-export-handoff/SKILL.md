---
name: design-export-handoff
description: >-
  Export, print, share or hand off AGY Design boards as PPTX, PDF, offline HTML, Figma, Claude Design, 3D renders or developer bundles.
---

# Deterministic Export & Developer Handoff Workflow

Compile `<workspace>/.design/` boards into production deliverables using `design_export` and `design_render_3d`.

Reuse the selected project's `workspaceRoot` for every call. Read `design_get_manifest` and confirm the target board IDs before compiling. Keep outputs local unless the user explicitly requests sharing.

For an interactive handoff, use `evidenceProfile: "handoff"` with explicit action outcomes. Use `formal` for formal acceptance. Check `design_get_manifest` with the run ID for the relevant build, missing evidence and uncovered boards. A requested local draft export can proceed with limitations disclosed. Only report readiness for the scope independently verified. A receipt is an observation and never grants consent to share.

## 1. Pre-Export Preflight & Privacy Gate

1. Run `design_doctor` once if Chromium/Blender availability is unknown so you can set accurate expectations (every exporter degrades gracefully if Chromium or Blender is absent).
2. Run `design_probe` on the target `boardIds` to ensure zero clipping, zero broken assets, and clean contrast before compiling. When Banana concepts are present, pass explicit `boardIds` to `design_export`, excluding `banana-concept-` references unless requested. If only concepts exist, ask whether to export static references or build an editable board first.
3. Before every export or external share, run `design_privacy_scan` on the same project and board selection. Resolve sensitive findings before proceeding. Use `privacyMode: "block"` for `design_export`.
4. **Release & Staleness Tracking**: Call `design_release({ tag, pinned: true })` to stamp a committed `.design/releases/<tag>/release.json` (`sourceHashes`, protected from `design_gc`), and call `design_check_staleness` before re-sharing deliverables (`fresh` / `stale` / `missing-output` / `output-modified` / `upgradeable-engine`).

## 2. Export Format Matrix (`design_export`)

| `format` | Output Artifact | Best For | Playbook |
|---|---|---|---|
| `pptx-editable` | `.pptx` (native `p:sp` shapes, `a:t` text, `a:tbl`, `asvg:svgBlip`) | Presentations teammates will edit in PowerPoint / Keynote / Google Slides / Canva | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `pptx-screenshots` | `.pptx` (2× DPR PNG slides + searchable speaker notes) | Pixel-exact complex CSS effects (`backdrop-filter`, intricate SVG/3D) | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `pdf` | Vector `.pdf` via CDP `Page.printToPDF` | Print-ready docs, fliers, reports, or Canva vector import | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `standalone-html` | Single self-contained offline `.html` with cleanly separated `<style>` (tokens→components→views), pure declarative HTML `<section>` views (zero inline `<script>` inside view markup), and a single isolated bottom controller block | Offline browser sharing, clickable prototype review, archiving | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `review-bundle` | Zero-server interactive review HTML with pinned comment pins + `review-feedback.json` export | Async PM/stakeholder review without Antigravity; ingest replies via `design_import_review_feedback` | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `handoff` | `.design/handoff/` 4-layer modular + engineering delivery bundle (`specs/ue/ue-spec.json`, `STANDARD.md`, `scripts/render-ue-spec.mjs --check`, `tokens/` + Swift/Kotlin/TS `DesignSpec` & parity tests, `verification/verify-ui-standard.mjs` ratchet linter + baseline, `components/`, pure `views/`, `logic/`, `prompts/` PR DAG, `.design-delta/` SHA-256 manifest, `BOARDS.md`, `RETIRED.md` tombstones, offline `index.html` gallery) | Coding-agent implementation in Antigravity (SwiftUI, Compose, React, MiniProgram) with CI drift/ratchet gates and PR-by-PR execution | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |
| `figma-svg` | Layered `<g id="ue-...">` var-resolved `.svg` | Instant copy/drop into Figma (free tier, zero setup) | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |
| `figma-ir` | `figma-ir.json` Auto Layout + Variables + stable `syncKey` reconciled via `.design/sync-map.json` | Idempotent in-place Figma updates via local `figma-bridge/` plugin (`setPluginData('agy:syncKey')`, preserving manual layout & `_agy-removed` non-destructive archival) | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |
| `claude-bundle` (`claude-design`) | `.design/exports/claude-design-<slug>/` + `.zip` (`CLAUDE-IMPORT-PROMPT.md`, flattened Light-DOM boards, resolved `design-system/`, tweaks, optional PNG previews) | High-fidelity transfer to Claude Design (default `privacyMode: "block"` cloud privacy gate + `data-agy-sync-id` round-trip tracking) | [claude-design-interop.md](./references/claude-design-interop.md) |
| `claude-canvas-html` | Single offline `.html` multi-artboard canvas + `:root` tokens + `/*EDITMODE-BEGIN*/` Tweaks bridge | 1-file drag-and-drop upload into Claude Design / Claude Desktop (`privacyMode: "block"` default) | [claude-design-interop.md](./references/claude-design-interop.md) |
| `claude-design-system` | `.design/exports/claude-ds-<slug>/` + `.zip` with 5 specimen cards (`Colors`, `Type`, `Spacing`, `Components`, `Brand`) | Syncing tokens into Claude Design's **"Create / Choose design system"** flow (`privacyMode: "block"` default) | [claude-design-interop.md](./references/claude-design-interop.md) |

## 3. 4-Layer Modular Handoff Contract

Before running `design_export({ format: "handoff" })` or `standalone-html`, verify boards pass `design_probe` (`ARCH-UI-LOGIC-01` = `0`, `P0` = `0`) so exported deliverables preserve strict separation:
- **Layer 1 (`tokens/`)**: `tokens.css` + `tokens.json` (`var(--*)` variables).
- **Layer 2 (`components/`)**: reusable pure Light-DOM UI components (`<name>.html` + `<name>.css`) flattened from `.design/components/`.
- **Layer 3 (`views/`)**: pure declarative semantic screen HTML (`views/<id>.html` + `views/<id>.css`) with **zero inline `<script>` and zero `onclick=` handlers** (interactions bound via `data-action` / `data-ue-id`).
- **Layer 4 (`logic/`)**: isolated board controllers (`logic/<id>.controller.js`, sourced from `.design/logic/<id>.js`) and `logic/flows.json`, indexed by the `HANDOFF.md` Module Architecture Map.
- **Layer 0 (`specs/ue/`, `scripts/`, `verification/`, `prompts/`, `.design-delta/`)**: single-source `specs/ue/ue-spec.json` with `scripts/render-ue-spec.mjs --check` CI drift guard, `verification/verify-ui-standard.mjs` ("baseline only goes down" ratchet linter), ordered `prompts/00..N` PR execution briefs, `.design-delta/manifest.json` SHA-256 sync ledger, retired board tombstones (`RETIRED.md`), and zero-CDN offline gallery (`index.html`).

## 4. Importing from Claude Design (`design_import_claude` / `/import-from-claude-design`)

For dedicated Claude Design imports and multi-page syncs, use the [`import-from-claude-design`](../import-from-claude-design/SKILL.md) skill (or call `design_import_claude({ sourcePath, mode?, pageId?, pageName?, preservePages?, dryRun? })` directly) to ingest Claude Design multi-page `canvas.json` `.zip` projects, `__bundler` single-page HTML exports, standalone/canvas HTML, or `@2x` PNG references with 6-step zero-CDN sanitization, `:root` token & `/*EDITMODE-BEGIN*/` Tweaks extraction, sticky-note comment conversion, and freeze-safe auto-branching for `approved` boards. Full workflow & boundaries: [claude-design-interop.md](./references/claude-design-interop.md).

## 5. Reporting Export Results

After calling `design_export`, inspect the returned `warnings[]` and `stats` (slide/page count, raster fallback count, font swaps, file path). If warnings indicate missing Chromium fallback or clipped text, fix the root cause or explain the trade-off transparently to the user.
