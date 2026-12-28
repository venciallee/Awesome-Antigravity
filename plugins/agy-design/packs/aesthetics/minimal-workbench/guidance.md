# Minimal Workbench — Zero-Decoration Native Editorial (`minimal-workbench`)

Native desktop editorial workbench aesthetic uniting macOS Split View discipline with Linear/Apple Notes minimalism. Ideal for AI writing studios, document-centric chats, spec workspaces, and technical knowledge tools.

## Core Aesthetic & Structural Invariants

1. **95/5 Five-Level Neutral Gray Ladder:** Spend `95%` of pixels across five calibrated neutral steps (`#FFFFFF` canvas → `#F7F7F7` materialized artifact card → `#F2F2F2` user bubble → `#ECEAEB` warm-gray left sidebar → `#D4D2D3` active rail item; dark mode `#141414 → #1C1C1C → #242424 → #181718 → #2E2C2D`). Separate panes strictly with `1px` hairlines (`#E8E8E8` / `#EFEFEF`) and **zero drop-shadows or background gradients**.
2. **Native Split-View Proportions:** Anchor layouts to a `49px` top chrome bar, a `19.8%` fixed left rail, a primary central canvas, and an adaptive right context/artifact pane toggling cleanly between `17.8%` (compact outline/meta) and `28.5%` (expanded preview/diff).
3. **Locked Reading Measure & Input Capsule:** Constrain central prose strictly to **`~750px`** (`38–42` CJK chars / `68–74ch` Latin) for effortless vertical scanning, while centering the bottom composer capsule slightly wider at **`~860px`** to frame the reading column visually.
4. **Bubbleless Prose, Collapsed Traces & Materialized Artifacts:**
   - Render assistant/editorial responses directly on the `#FFFFFF` canvas with **no enclosing bubble or card box**; keep only user prompts inside quiet `#F2F2F2` rounded bubbles.
   - Collapse tool calls and reasoning steps into a single quiet `#595959` trace line (`.ag-mw-trace`, expandable on click) so process telemetry never crowds the narrative.
   - Materialize generated deliverables (e.g., `Design Spec · Updated 2m ago`) as crisp `#F7F7F7` flat artifact cards (`.ag-mw-artifact`) with `1px solid #E8E8E8`.
5. **Booktabs Borderless Tables:** Format inline tables using classic typographic `booktabs` rules (`.ag-mw-table` / `data-table-variant="editorial-open"`): zero vertical lines, zero header background fills, flush-left alignment with prose, `1px` top/header/bottom rules, and `vertical-align: top` natural wrapping.
