---
name: design-export-handoff
description: >-
  Compile and export Antigravity Design boards into Native Editable PPTX,
  Screenshot PPTX, Print-Ready Vector PDF, Standalone Offline HTML, Developer
  Handoff Bundles, Layered Figma SVG, Figma Plugin Bridge IR, and 3D renders.
  Use when the user asks to export, download, print, hand off to engineering,
  or transfer designs to PowerPoint, PDF, Figma, or Canva. Do NOT use for
  authoring new UI screens (use design-mobile-ue or design-web-proto).
---

# Deterministic Export & Developer Handoff Workflow

Compile `<workspace>/.design/` boards into production deliverables using `design_export` and `design_render_3d`.

## 1. Pre-Export Preflight & Privacy Gate

1. Run `design_doctor` once if Chromium/Blender availability is unknown so you can set accurate expectations (every exporter degrades gracefully if Chromium or Blender is absent).
2. Run `design_probe` on the target `boardIds` to ensure zero clipping, zero broken assets, and clean contrast before compiling.
3. **Mandatory Privacy Gate**: Run `design_privacy_scan` (or pass `privacyMode: "block" | "redact" | "warn"` to `design_export`) before sharing externally so accidental API keys, emails, phone numbers, Luhn credit cards, or local home paths are caught before rasterization or bundling.
4. **Release & Staleness Tracking**: Call `design_release({ tag, pinned: true })` to stamp a committed `.design/releases/<tag>/release.json` (`sourceHashes`, protected from `design_gc`), and call `design_check_staleness` before re-sharing deliverables (`fresh` / `stale` / `missing-output` / `output-modified` / `upgradeable-engine`).

## 2. Export Format Matrix (`design_export`)

| `format` | Output Artifact | Best For | Playbook |
|---|---|---|---|
| `pptx-editable` | `.pptx` (native `p:sp` shapes, `a:t` text, `a:tbl`, `asvg:svgBlip`) | Presentations teammates will edit in PowerPoint / Keynote / Google Slides / Canva | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `pptx-screenshots` | `.pptx` (2× DPR PNG slides + searchable speaker notes) | Pixel-exact complex CSS effects (`backdrop-filter`, intricate SVG/3D) | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `pdf` | Vector `.pdf` via CDP `Page.printToPDF` | Print-ready docs, fliers, reports, or Canva vector import | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `standalone-html` | Single self-contained offline `.html` (zero external URLs) | Offline browser sharing, clickable prototype review, archiving | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `review-bundle` | Zero-server interactive review HTML with pinned comment pins + `review-feedback.json` export | Async PM/stakeholder review without Antigravity; ingest replies via `design_import_review_feedback` | [pptx-pdf-export.md](./references/pptx-pdf-export.md) |
| `handoff` | `.design/handoff/` (`MANIFEST.json`, `SPEC.md`, tokens, geometry, screenshots) | Coding-agent implementation in Antigravity (SwiftUI, Compose, React, MiniProgram) | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |
| `figma-svg` | Layered `<g id="ue-...">` var-resolved `.svg` | Instant copy/drop into Figma (free tier, zero setup) | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |
| `figma-ir` | `figma-ir.json` Auto Layout + Variables + stable `syncKey` reconciled via `.design/sync-map.json` | Idempotent in-place Figma updates via local `figma-bridge/` plugin (`setPluginData('agy:syncKey')`, preserving manual layout & `_agy-removed` non-destructive archival) | [handoff-figma-canva.md](./references/handoff-figma-canva.md) |

## 3. Reporting Export Results

After calling `design_export`, inspect the returned `warnings[]` and `stats` (slide/page count, raster fallback count, font swaps, file path). If warnings indicate missing Chromium fallback or clipped text, fix the root cause or explain the trade-off transparently to the user.
