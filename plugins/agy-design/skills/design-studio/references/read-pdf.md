# Reading PDFs & Reference Documents into Designs

Use Antigravity's native `read_file` with `DocumentOptions` (`StartPage`, `EndPage`, `ContentLayers: ["page_image", "page_text"]`, `MediaResolution: "medium"`) whenever the user supplies a PDF PRD, brand guideline deck, financial report, or wireframe packet as design input.

## Extraction Workflow

1. **Skim Structure First**: Read pages 1–10 with `ContentLayers: ["page_text"]` (or `"page_image"` at `"low"` resolution for visual decks) to map table of contents, brand palette pages, and key tables without blowing context.
2. **Targeted High-Detail Inspection**: Re-read specific visual pages (brand logo usage, color swatches, existing UI screenshots, architecture diagrams) with `ContentLayers: ["page_image"]` and `MediaResolution: "high"`.
3. **Translate into Structured `.design/` Artifacts**:
   - **Brand Guide PDF** -> Extract exact hex/RGB/CMYK-converted colors, font families, type scale, and spacing rules into `.design/tokens.json`, `.design/tokens.css`, and `.design/DESIGN.md`.
   - **PRD / Spec PDF** -> Distill screen inventory, user roles, state transitions, and edge cases (`empty`, `loading`, `error`, `permission-denied`) into board list + `FlowEdge` entries in `.design/canvas.json` before drawing screens.
   - **Report PDF -> Slide Deck** -> Convert dense prose into a 1-claim-per-slide storyboard (`1280×720`, >= 18–24px body) rather than dumping raw paragraphs onto slides.
4. **Asset Handling**: If the user needs raster figures from a PDF placed into a design, ask for original local image files or extract locally into `.design/assets/images/`; otherwise represent them cleanly with aspect-locked `<ag-image-slot>` placeholders.
