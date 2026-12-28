# PPTX, Vector PDF & Standalone Offline HTML Export Playbook

## 1. Native Editable PPTX (`pptx-editable`) vs. Screenshot PPTX (`pptx-screenshots`)

- **Canonical Coordinate Math**: Slide boards at `1280×720` map at exact integer **`9525 EMU/px`** onto widescreen `13.333" × 7.5"` PowerPoint slides (`12,192,000 × 6,858,000 EMU`).
- **When to choose `pptx-editable`**:
  - Stakeholders need to edit titles, numbers, bullets, tables, or speaker notes directly inside PowerPoint, Keynote, Google Slides, or Canva.
  - Emits native `p:sp` shapes, `a:t` text runs (`lIns="0"`, 4% width safety buffer, metric-compatible font fallback), `a:tbl` tables, `a:gradFill`, dual `asvg:svgBlip` + PNG vector fallbacks, and `<p:cNvPr descr="ue-id:..."/>` traceability.
  - Complex visual effects unsupported by OOXML (`backdrop-filter`, complex CSS filters/masks) are selectively rasterized behind editable native text layers.
  - If Chromium is absent, the exporter automatically falls back to its pure-TS HTML IR parser (report this clearly in the summary).
- **When to choose `pptx-screenshots`**:
  - Slides rely heavily on custom shaders, Liquid Glass blur, or dense custom graphics where pixel-exact rendering matters more than native text editing.
  - Captures 2× DPR PNG per slide and preserves searchable `<p:notesSlide>` text.

## 2. Print-Ready Vector PDF (`pdf`)

- Uses headless Chromium CDP `Page.printToPDF` with `preferCSSPageSize: true` honoring `@page` rules from `<ag-deck-stage>` (`1280px × 720px`, 1 slide per page) or `<ag-doc-page>` (`letter` / `a4`).
- Freezes SVG dimensions, snapshots any WebGL 3D canvases into crisp embedded PNGs, and returns a `vectorAudit` confirming text remains selectable vector glyphs rather than flattened bitmaps.

## 3. Standalone Offline HTML (`standalone-html`)

- Compiles selected boards into one completely self-contained `.html` file that opens cleanly from `file://` with zero internet access:
  - Inlines CSS tokens, active pack styles, only the `<ag-*>` starters referenced in the export, and SHA-256 deduplicated local assets as `data:` URIs.
  - Strips any external URLs so the file passes offline/air-gapped security review.
  - Embeds a compact interactive Flow + Deck keyboard/notes + offline Base64 `.glb` runner (~10 KB).
