# Modern Responsive Web & WCAG 2.2 AA (`web@wcag2.2`)

Use `<ag-web-shell>` (`1440×900px` Desktop / `834px` Tablet / `390px` Mobile) with `data-platform="web"`.

## Core Engineering & Accessibility Rules

1. **Responsive Grid & `@container` Queries:** Structure layouts on **12 cols (`>= 1024px`) / 8 cols (`640–1023px`) / 4 cols (`< 640px`)** and adapt components via `@container (min-width: ...)` so boards reflow cleanly inside split panes and `320px` WCAG 1.4.10 Reflow tests with zero horizontal scroll.
2. **Dynamic Viewport Safety (Ban Raw `100vh`):** Always use `100dvh`, `100svh`, or `100cqh` — never unguarded `100vh` (which clips sticky CTAs behind mobile browser toolbars).
3. **Typography, Measure & Input Zoom Guard:** Cap long-form prose at **`60–75ch`** (`line-height: 1.5–1.65`). Keep body copy `16px` (`14px` floor for dense SaaS tables), hard micro floor `>= 12px`, and **`>= 16px` on `<input>`/`<select>`/`<textarea>`** to prevent mobile browser auto-zoom.
4. **WCAG 2.2 AA Contrast & APCA:** Enforce `>= 4.5:1` for normal text, `>= 3.0:1` for large text (`>= 24px` regular / `>= 18.67px` bold) and non-text UI borders/icons/focus rings (`SC 1.4.11`), targeting `APCA Lc >= 60` for body copy.
5. **Keyboard, Semantics & Focus Visibility:** Use native `<a href>` (preserving Cmd/Ctrl+Click & URL state) and `<button type="button">`; never use positive `tabindex > 0`. Always style `:focus-visible` (`>= 2px` outline, `>= 3:1` contrast), set `scroll-padding-top` (`SC 2.4.11` Focus Not Obscured), and satisfy `SC 2.5.8` target size (`>= 24×24px` AA; `>= 44×44px` on touch/coarse pointers).
6. **Web Authenticity:** Gate hover-only reveals with `@media (hover: hover) and (pointer: fine)` and never hide essential actions behind hover. Never render fake iOS status bars, Home Indicators, or mobile bottom tab bars inside a desktop browser viewport.

## 2025–2026 Web Marketing Title Bar IA, Focal Narrative & Anti-Duplication

- **Canonical 3-Zone Marketing Title Bar (Stripe / Linear Standard):**
  - **Left:** Brand mark + Brand name ONLY — **strictly ban** API version pills (`API 2026.12`, `v2.4`) or status tags glued beside the logo.
  - **Middle:** `3–5` crisp single-line non-overlapping navigation links — **ban** floating red/colored active underlines on a landing home page nav bar.
  - **Right:** Quiet `Sign in` link + **1 high-contrast solid Primary CTA** — **strictly ban** fake marketing SLA green dots (`● 99.998% SLA`) in the nav and duplicate `Docs` / `Sandbox Docs` buttons competing with hero links.
- **Single-Hero Focal Narrative & Data Integrity:** Cap competing above-the-fold CTAs at `<= 2` (1 primary + 1 quiet secondary). Never repeat the exact same KPI, version number, SLA, or compliance string `2–3×` across nav, hero, stat strip, and footer. Never let a massive dark `#141413` code slab crush the visual weight of a thin serif H1. Always lock short KPI numerals and deltas with `white-space: nowrap` (`TYPE-KPI-WRAP-01`) so values like `94.2%` never wrap vertically, and never leak internal/debug copy (`状态编码:`, `1440×900`, `Style-Agnostic Scaffold`) into visible UI.
- **Hard Domain-Era Purity:** Never let `editorial-paper` warm-beige literary serif styling leak onto hard-tech Developer APIs, payment infrastructure, or cloud compute consoles (route those to `minimal-workbench` or `swiss-technical` with crisp geometric sans). Ban dated 2014–2019 chrome (boxed action buttons inside every table row, floating active home underlines, multi-badge nav bars).

## 80 -> 95 Craft Elevation (ADA 2026 & Mobbin Benchmarks)

- **Semantic Status Glyphs & Micro-Iconography:** Upgrade raw monochrome status cells (`Paid`, `Pending`, `In Progress`) and iconless property/inspector rows to calm desaturated tinted status indicators with leading colored dots or crisp `14px` partial-circle SVG glyphs (`>= 4.5:1` ink, `>= 3:1` non-text `SC 1.4.11`).
- **Dual-Channel Accessibility (`SC 1.4.1` Use of Color):** Never communicate state, category, or workflow progress by color alone — pair color cues with explicit text, numerals, distinct glyph geometry, or inline action/audio affordances.
- **Calibrated Data Viz & Cohesive Web Materiality:** Replace unlabeled toy polylines and sterile generic card grids with calibrated axes, focal value markers, `tabular-nums` tables, and purposeful tonal surface ladders grounded in the product's domain.
- **Living Pre-Data Previews & Inline Onboarding Checklists:** Replace dead-end dashed wireframe empty boxes with accessible pre-data spatial previews (shaded chart preview + range indicators + primary recovery CTA) and inline collapsible setup checklists (native `<details>` or `aria-expanded` disclosures) that preserve page context.
