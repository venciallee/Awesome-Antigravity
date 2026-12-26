# Creating a Net-New Design System & UI Kit Playbook

Use this playbook when the user asks to create a brand design system, token library, or component UI kit from scratch (or consolidate scattered styles into a coherent system).

## 1. Three-Layer Token Hierarchy (W3C DTCG 2025.10)

Structure `.design/tokens.json` cleanly into primitive -> semantic -> component layers:
1. **Primitives** (raw scale): Neutral ramp (`50..950` in perceptually uniform OKLCH), 1–2 brand hues + feedback hues (success, warning, danger, info), 4px/8px spacing scale (`4, 8, 12, 16, 24, 32, 48, 64px`), radius ramp (`0, 6, 10, 16, 24, 9999px`), and modular typography scale.
2. **Semantic Roles** (what boards actually bind to!):
   - Surfaces: `--color-surface-canvas`, `--color-surface-card`, `--color-surface-elevated`, `--color-surface-subtle`
   - Ink / Text: `--color-text-primary`, `--color-text-secondary`, `--color-text-muted`, `--color-text-on-accent`
   - Borders: `--color-border-subtle`, `--color-border-strong`, `--color-focus-ring`
   - Actions: `--color-accent`, `--color-accent-hover`, `--color-danger`, `--color-success`
3. **Dual Mode Pairing**: Define both `[data-surface-mode="light"]` and `[data-surface-mode="dark"]` values in `.design/tokens.css` and verify every `text` / `surface` pair passes `>= 4.5:1` WCAG AA contrast (`design_probe`).

## 2. Multi-Board Design System Showcase

Present the system as focused, scannable sibling boards inside `<workspace>/.design/boards/` (each `<= 500` lines):
- **`ds-01-colors.html`**: Semantic surface, ink, border, and accent swatches showing live hex/OKLCH values and contrast badges (Light + Dark preview).
- **`ds-02-typography.html`**: Complete type scale specimen (`Display -> Headline -> Title -> Body -> Caption -> Mono`) with size, line-height, tracking, and real sample copy.
- **`ds-03-spacing-radii.html`**: Visual spacing rulers, concentric corner-radius pairings, and elevation/hairline steps.
- **`ds-04-components.html`**: Interactive states (`default`, `hover`, `focus-visible`, `active`, `disabled`, `error`) for Buttons, Inputs, Badges, Cards, Tabs, Toggles, and Dialog/Sheet patterns.

## 3. Deliverables & Reusability

Always emit `.design/tokens.json`, `.design/tokens.css`, `.design/DESIGN.md`, and a starter `.design/tweaks.json` (accent hue, corner radius scale, density) so the user can live-tune the entire system across all showcase boards with zero token cost.
