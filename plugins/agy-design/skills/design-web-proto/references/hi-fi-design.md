# High-Fidelity Codebase-Grounded Design Playbook

Use this playbook when extending, redesigning, or mocking a real product whose codebase, screenshots, or design tokens exist locally.

## 1. Acquire Ground Truth Before Authoring

1. **Index First**: Run `design_index_system` to generate `.design/tokens.json`, `.design/tokens.css`, `.design/components.json`, and `.design/DESIGN.md`.
2. **Read Real Component Code**: If redesigning a specific screen or feature (e.g., composer, billing table, settings modal), read the actual component file(s) and theme tokens in the workspace. Lift exact hex/OKLCH values, border radii, padding scales, hover/focus transitions, and microcopy tone.
3. **Never Guess from Memory**: Recreating a real product from training-data recollection creates generic look-alikes. If neither source code nor screenshots exist, ask the user for context before building hi-fi screens.

## 2. Visual Vocabulary & Fidelity Discipline

- **Strict Token Binding**: Aim for `>= 90%` Design Token Adherence Rate (`DTAR`). Reference `var(--*)` from `.design/tokens.css` for all colors, surfaces, borders, radii, and spacing.
- **Copy Local Assets Selectively**: Copy only the exact logos, icons, or imagery referenced by your boards into `.design/assets/images/` (never bulk-copy large directories `> 20` files).
- **Placeholder Over Bad SVG**: If an illustration, map tile, or product photo is unavailable, use `<ag-image-slot aspect="..." label="..."/>` rather than hand-coding an amateur SVG drawing.
- **Expose Revisions as Tweaks or Sibling Boards**:
  - Atomic parameter explorations (density, radius, accent, sidebar collapsed vs expanded) -> `.design/tweaks.json` (`<ag-tweaks-panel>`).
  - Structural alternatives -> branch with `design_copy_board` so the user compares v1 and v2 side-by-side on the canvas.

## 3. Clean Code Structure Inside Boards

- Keep each `.design/boards/<id>.html` `<= 500` lines with semantic HTML5 and stable `data-ue-id` attributes on sections, headers, cards, forms, and buttons.
- Place board-specific CSS inside a single `<style>` block (compiled into `@layer board`) so `@layer overrides` and `@layer tweaks` always win cleanly during zero-token canvas editing.
