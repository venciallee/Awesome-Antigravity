# Options & Variation Matrix Playbook

Use this playbook when the user asks to explore multiple visual, layout, or interaction directions rather than a single locked design.

## Choosing the Right Presentation Mode

- **Purely visual options** (color palette, type pairing, hero composition, card anatomy): lay 3–4 labeled sibling artboards side-by-side on the infinite canvas (or inside `<ag-flow-canvas>` for standalone exports) with concise subtitles naming the axis being varied.
- **Interactive or dense multi-axis exploration** (same product screen with toggleable density, navigation variant, accent color, or copy tone): build **one** high-fidelity board and expose atomic variation switches via `.design/tweaks.json` (`<ag-tweaks-panel>`).

## Designing Meaningful Divergence (Not Cosmetic Color Swaps)

Produce **3+ genuinely distinct directions** across structural dimensions:

1. **Option A — By-the-Book Baseline**: Strictly adheres to the codebase's `.design/DESIGN.md` and active platform pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, or `web@wcag2.2`). Safe, low-risk, immediately shippable.
2. **Option B — Structural / Interaction Rethink**: Changes information architecture, navigation chrome, or primary action hierarchy (e.g., sheet-driven flow vs inline expansion, split pane vs progressive stepper, tabular data focus vs visual card feed).
3. **Option C — Editorial / Bold Visual Direction**: Explores scale contrast, negative space, surface layering, or typographic rhythm (for example pairing `aesthetics/editorial-paper` or `aesthetics/dribbble-craft`) while keeping 100% WCAG contrast and native usability intact.

## Atomic Option Discipline

- Keep copy and underlying data **identical** across options so the user compares layout and visual craft cleanly rather than different sample text.
- Label every board with `data-screen-label="Option A — Baseline"` (etc.) and concise 1-line rationale in `canvas.json` (`subtitle`), never cluttering the inside of the UI screen with meta-commentary banners.
- After the user picks a direction or asks to remix ("layout of B with typography of C"), branch a new board via `design_copy_board` instead of destroying the earlier options.
