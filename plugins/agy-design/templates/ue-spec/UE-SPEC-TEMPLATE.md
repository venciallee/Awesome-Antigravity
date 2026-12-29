# Collaborative Project UE Specification Worksheet (`UE-SPEC-TEMPLATE.md`)

This worksheet is **NOT** a rigid preset to impose on your product. Its purpose is to **guide the user and the LLM to collaboratively co-author THIS project's own custom UE specification** before drawing screens—so that:
1. Every screen across the entire project shares one coherent visual language, and
2. Downstream production code (CSS / Tailwind / SwiftUI / Compose / Flutter / MiniProgram) consumes the **exact same token names and values**, eliminating style drift and code chaos.

---

## Step 1 — Co-Author the Project's Own Spec (Custom-First)

Start from `custom-blank` (a neutral, style-agnostic structural scaffold with zero forced aesthetics), OR optionally start from a platform geometry scaffold (`mobile-ios`, `mobile-android`, `web-saas`, `miniprogram`) purely to save time on safe areas and baseline scales while still overriding any visual dimension via `customSpec`.

Co-define the project's choices with the user across **4 fast alignment prompts** (skip any already specified by the user):

1. **Style Direction & Brand Palette** (`styleBrief` + `colors` — optional inspiration: `color-palettes-30.json`):
   - What visual mood/identity belongs to *this* project (e.g., editorial warm paper, tactile hardware dark, minimalist fintech, playful consumer, industrial telemetry)?
   - Primary brand accent hex (`brandAccent`), canvas/surface tint, and whether light, dark, or dual mode is needed.
   - **Color Simplicity & Elevation Guidance**: Guide palettes toward calm, enduring refinement — let stepped neutral surfaces + `0.5px` hairlines carry ~95% of visual structure, keep accent usage whisper-quiet (`<= 5%` area), and favor crisp monochrome primary actions (light-on-obsidian or charcoal-on-paper) or a single low-chroma domain tone over loud saturated fills. Use semantic colors strictly for micro status dots and true alerts.
2. **Typography, Modular Scale & CJK/Latin Craft** (`typography` + `density` — reference `typography-scales-cjk.css`):
   - Choose one of the 4 modular 4px-snapped type scales (`pro-1125` Dense Dev/Pro `1.125`, `balanced-1200` Mobile/SaaS `1.200`, `editorial-1250` Editorial/Docs `1.250`, `deck-1333` `1280×720` Keynote `1.333`).
   - Always order **Latin fonts BEFORE CJK fonts** in `fontSans`/`fontMono`, apply `tabularNums` for metrics/tables, and enforce CJK optical calibration (`line-height: 1.65–1.80`, `+0.015em` body tracking, `<= 600` weight cap for `<= 14px` CJK, `max-width: 38em` for `30–40` Hanzi/line, `line-break: strict`, `text-spacing-trim: trim-start`, `text-autospace: normal`, `font-feature-settings: "halt" 1`).
   - Density (`compact` `0.85×` | `comfortable` `1.0×` | `spacious` `1.25×` snapped to `baseUnitPx`).
3. **Layout Archetype, Geometry, Table Spectrum & Surface Language** (`radii` + `cornerStyle` + `spacing` + `layoutAndTypographyGuardrails` + `tableGuardrails` — reference `layout-archetypes-12.json` & `tables-3-archetypes.css`):
   - Pick matching production layout archetype(s) from the 12 `@container`-driven archetypes (4 Mobile, 7 Web/SaaS/Pro/Docs/Editorial/Form/Table, 1 `1280×720` 6-layout Slide Deck grammar) — explicitly banning `grid-auto-flow: dense`.
   - Choose the right **Table Archetype** by column count & context: `editorial-open` (2–3 col chromeless flush-left chat/doc summary, no header bg, no vertical borders, no last-row bottom border, `vertical-align: top`), `saas-operational` (4–8 col Stripe/Linear sticky table with 3 densities, opaque sticky surfaces, right-aligned `tabular-nums`, `7px` status dots, `<640px` responsive modes), or `editable-grid` (8+ col batch spreadsheet editing with subtle vertical borders & `2px` cell focus ring).
   - Corner personality (`sharp` | `rounded` | `pill`) and concentric nesting formula (`r_inner = max(floor, r_outer - padding)`).
   - Surface hierarchy approach (1px crisp hairlines, tonal container steps, or subtle elevation; max 1 nested bordered card).
4. **Motion Feel & Platform / Aesthetic Packs** (`motion` + `motionFeel` + optional `activePacks`):
   - Motion feel (`crisp` | `fluid` | `reduced` with `prefers-reduced-motion` instant fallback).
   - Optional platform ergonomics pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `web@wcag2.2`, `miniprogram@wechat`) and optional aesthetic pack matched to the domain (`minimal-workbench`, `editorial-paper`, `warm-async-workspace`, `swiss-technical`, `organic-lifestyle`, `luxury-commerce`, `expressive-consumer`, `dribbble-craft`)—or a fully custom `customSpec` extracted from user references when none of the built-in aesthetics fit.

---

## Step 2 — Lock the Co-Authored Spec (`design_init_spec_from_template`)

Call `design_init_spec_from_template` with `templateId: "custom-blank"` (or an optional geometry scaffold) plus the user-approved `customSpec` overrides (`styleBrief`, `colors`, `typography`, `spacing`, `radii`, `motion`, `interaction`, `activePacks`). This deterministically compiles all **6 dimensions** into shared design + code artifacts:

| # | Dimension | Canonical Tokens (Design & Code Contract) | Automated Enforcement (`design_probe`) |
|---|---|---|---|
| **1** | **Color Roles** | `--color-bg-canvas`, `--color-bg-surface`, `--color-bg-subtle`, `--color-text-primary`, `--color-text-secondary`, `--color-border-subtle`, `--color-accent`, `--color-on-accent`, `--color-success`, `--color-warning`, `--color-danger` (`light` / `dark` / optional `elevated`) | `SPEC-COLOR-TOKEN` blocks unmapped raw hex literals; WCAG 2.2 AA `>= 4.5:1` contrast checked automatically. |
| **2** | **Type Scale & Tracking** | `--font-sans`, `--font-mono`, `--text-<role>`, `--leading-<role>`, `--track-<role>`, `tabular-nums` | `SPEC-TYPE-SCALE` flags arbitrary font sizes outside `typography.scale[].sizePx` unless bound to `var(--text-*)`. |
| **3** | **4/8px Spacing & Grid** | `--space-base`, `--space-*`, `--space-page-margin`, `--space-section-gap`, `--space-card-pad` | `SPEC-SPACING-GRID` flags off-grid `padding`/`margin`/`gap` literals not aligned to `baseUnitPx`/`scalePx`. |
| **4** | **Concentric Radii & Surfaces** | `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-xl`, `--radius-pill` | Concentric nesting discipline across cards, inputs, modals, and buttons. |
| **5** | **Motion & Feedback** | `--dur-fast`, `--dur-normal`, `--dur-slow`, `--ease-standard`, `--ease-snappy`, `--ease-bouncy`, `--ease-exit` | `SPEC-MOTION-TOKEN` checks literal durations and cubic Bézier curves per item. Keep stagger delays separate from duration tokens. Replay the interaction with reduced motion to verify the fallback. |
| **6** | **7 Interaction States** | `default`, `hover`, `focus-visible`, `active`, `disabled`, `loading`, `empty-error` | Consistent interactive feedback across buttons, inputs, lists, and screens. |
| **7** | **Layout & Typography Guardrails** | `layoutAndTypographyGuardrails` (from `layout-archetypes-12.json` & `typography-scales-cjk.css`) | `HIER-NEST-01` (`<= 1` nested bordered card), `HIER-HERO-01` (competing focal groups), `HIER-CTA-01` (`<= 1` solid primary CTA), `HIER-SCALE-01` (`<= 6` font sizes / `<= 3` families), `HIER-BADGE-01` (`<= 2` badges/card), `HIER-PROX-01` (same-axis group separation), `HIER-DENSE-01` (ban `grid-auto-flow: dense`), `HIER-TABLE-01` (right-aligned `tabular-nums`), `TYPE-CJK-01/02` (Latin-first + CJK leading/weight), `TYPE-CLAMP-01` (`1.35×` Dynamic Type zero-clip). |
| **8** | **Data Table Guardrails** | `tableGuardrails` + `editorialOpenTableRules` (from `tables-3-archetypes.css`) | `TABLE-ALIGN-01` (`th===td`, numeric right), `TABLE-TABULAR-01` (`tabular-nums`), `TABLE-ZEBRA-01` (no vertical cage + zebra clash), `TABLE-STICKY-01` (opaque sticky + `border-collapse: separate`), `TABLE-TOUCH-01` (`>= 44px` / touch-safe actions), `TABLE-SCROLL-01` (scoped horizontal scroll + `<= 45%` mobile sticky col), `TABLE-DENSITY-01`, `TABLE-EMPTY-01`, and `TABLE-OPEN-01` (chromeless `editorial-open` enforcement + enterprise exemption). |

Companion reference catalogs in `templates/ue-spec/`:
- `color-palettes-30.json` — 30 WCAG-verified dual-mode color × layout pairings (Dribbble, Apple, Claude/Editorial lineages)
- `layout-archetypes-12.json` — 12 `@container`-responsive production layout archetypes (with 3-archetype table catalog & Claude 3-surface layout patterns)
- `typography-scales-cjk.css` — zero-CDN golden CSS for the 4 modular scales (`pro-1125`, `balanced-1200`, `editorial-1250`, `deck-1333`), CJK+Latin optical calibration, baseline KPIs, and `.clamp-2`
- `tables-3-archetypes.css` — zero-CDN `@container`-aware golden CSS covering `[data-table-variant="editorial-open" | "saas-operational" | "editable-grid"]`

Generated single-source-of-truth files in `<workspace>/.design/`:
- `.design/ue-spec.json` — canonical project specification JSON
- `.design/tokens.json` (W3C DTCG) & `.design/tokens.css` (`@layer tokens`) — consumed identically by UE boards and production code exports
- `.design/DESIGN.md` — concise spec brief with explicit **CSS / Code Variable Mapping Table**
- `.design/tweaks.json` — live zero-token controls for accent, density, and corner radius
- `.design/boards/00-ue-spec-sheet.html` — live visual spec board on the canvas

---

## Step 3 — Visual Sign-Off & Design-to-Code Consistency

1. Open the canvas (`design_open_canvas`) so the user inspects `00-ue-spec-sheet.html` and optionally fine-tunes accent/density/radius live via `<ag-tweaks-panel>` at **0 LLM tokens**.
2. Author every product screen (`01-*.html`, `02-*.html`, ...) strictly bound to `var(--*)` from `.design/tokens.css`.
3. When handing off to production code (`design_export({ format: "handoff" })` or `design_sync_check`), engineers and coding agents consume the exact same token names from `.design/tokens.json` / `.design/DESIGN.md`, keeping design and implementation 100% locked together.
