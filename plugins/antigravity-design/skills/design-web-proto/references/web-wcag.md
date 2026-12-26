# Responsive Web & WCAG 2.2 Accessibility Reference

> **Live Source of Truth**: Activate `packs/web@wcag2.2` in `.design/canvas.json` so `tokens.css`, `guidance.md`, and `WEB-*` rules in `rules.json` govern every web artboard.

## 1. Responsive Breakpoints & Grids

- **Canonical Container Widths** (via `<ag-web-shell>` `container-type: inline-size`):
  - **Desktop (`1440px` / `1280px`)**: 12-column CSS Grid (`gap: 24px`, outer margin `32–64px`, content `max-width: 1200–1320px`).
  - **Tablet (`768px`–`1024px`)**: 8-column CSS Grid (`gap: 20px`, outer margin `24px`), collapsible sidebar drawer.
  - **Mobile Web (`375px`–`430px`)**: 4-column CSS Grid (`gap: 16px`, outer margin `16px`), stacked single-column cards.
- **Reading Measure**: Constrain long-form prose containers to `max-width: 65ch` (`60–75ch` range) for comfortable line scanning.
- **Dynamic Viewport Units**: Use `100%`, `100cqh`, `100dvh`, or `100svh`—**never** raw `100vh` (flagged by `WEB-*` rules because mobile browser bars clip fixed footers).

## 2. WCAG 2.2 AA / AAA & APCA Compliance

| Check | Requirement | Notes |
|---|---|---|
| **Normal Text Contrast** | `>= 4.5:1` (AA) / `>= 7:1` (AAA) · APCA `>= Lc 60` | Applies to text `< 18pt` (`24px`) or `< 14pt` (`18.67px`) bold |
| **Large Text & UI Components** | `>= 3:1` (AA) · APCA `>= Lc 45` | Icons, input borders, focus rings, toggle tracks, chart series |
| **Target Size (WCAG 2.2 SC 2.5.8)** | `>= 24×24px` minimum (`>= 44×44px` recommended on coarse touch) | Never crowd icon buttons without spacing |
| **Focus Visibility (SC 2.4.11)** | Distinct `:focus-visible` outline (`>= 2px`, `3:1` contrast) never obscured by sticky headers/footers | Never write `outline: none` without a replacement focus indicator |
| **Form Input Floor** | `>= 16px` font-size on mobile web `<input>`/`<select>`/`<textarea>` | Prevents involuntary iOS Safari auto-zoom on focus |
| **Reduced Motion** | Wrap non-essential transitions in `@media (prefers-reduced-motion: no-preference)` | Respects vestibular accessibility preferences |

## 3. Semantic HTML & Keyboard Discipline

- Use native `<button>`, `<a href>`, `<input>`, `<label for>`, `<nav>`, `<main>`, `<header>`, and heading hierarchy (`<h1>` -> `<h2>` -> `<h3>` without skipped levels).
- Distinguish `:hover` (pointer-only affordance) from `:focus-visible` (keyboard affordance) and `:active` (press feedback). Never hide essential actions exclusively behind `:hover` without a keyboard/touch alternative.
