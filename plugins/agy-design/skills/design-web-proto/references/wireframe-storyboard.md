# Wireframe & Storyboard Exploration Playbook

Use this playbook for early-stage ideation, information architecture (IA) alignment, and rapid multi-screen user journey storyboarding before committing to visual polish.

## 1. Deliberate Low-Fidelity Visual Grammar

Wireframes strip away color and styling distractions so stakeholders evaluate **hierarchy, user flow, copy structure, and task completion** first:
- **Palette**: Strictly monochrome neutral ink (`#1F2328`, `#57606A`), paper white (`#FFFFFF`), structural fill (`#F3F4F6`), dashed placeholder borders (`1px dashed #8C959F`), and **at most one** muted annotation accent (e.g., terracotta `#D97757` or blueprint blue `#2563EB`) strictly for primary CTA emphasis and flow callouts.
- **No Fake Polish**: Zero drop shadows, zero gradients, zero decorative photography. Represent imagery with crossed/labeled `<ag-image-slot tone="neutral">` blocks.
- **Real Structural Copy**: Use authentic labels, navigation items, button verbs, and realistic headline lengths (`"Export Monthly Ledger"`, `"3 filters active"`)—never `Lorem ipsum` or `"Section Title Here"`, which hide real layout wrap and density issues.

## 2. Storyboard & Flow Canvas Layout

- **Left-to-Right Journey Rows**: Arrange happy-path screens horizontally on the canvas (`x` step = `boardWidth + 80px`, aligned `y`), placing secondary/error/modal branches directly below their parent screen (`y` step = `boardHeight + 100px`).
- **Labeled `<ag-flow-canvas>` Cells**: Tag every board with 1-indexed `data-screen-label="01 Entry"`, `"02 Filter"`, `"03 Empty State"`, `"04 Confirm"`.
- **Explicit Flow Connectors**: Mark clickable triggers with `data-flow-to="<board-id>"` and register `FlowEdge` entries (including `branches[]` for decision splits like `hasItems == false -> 03 Empty State`) in `.design/canvas.json`.

## 3. Fast Divergence

When exploring concepts, generate **3–4 structurally different wireframe layouts** (e.g., wizard stepper vs single-page split form vs command-palette workflow) in one pass so the user can converge before investing in hi-fi tokens and imagery.
