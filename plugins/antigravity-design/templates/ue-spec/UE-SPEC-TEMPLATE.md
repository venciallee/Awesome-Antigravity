# Collaborative Project UE Specification Worksheet (`UE-SPEC-TEMPLATE.md`)

This worksheet is **NOT** a rigid preset to impose on your product. Its purpose is to **guide the user and the LLM to collaboratively co-author THIS project's own custom UE specification** before drawing screens—so that:
1. Every screen across the entire project shares one coherent visual language, and
2. Downstream production code (CSS / Tailwind / SwiftUI / Compose / Flutter / MiniProgram) consumes the **exact same token names and values**, eliminating style drift and code chaos.

---

## Step 1 — Co-Author the Project's Own Spec (Custom-First)

Start from `custom-blank` (a neutral, style-agnostic structural scaffold with zero forced aesthetics), OR optionally start from a platform geometry scaffold (`mobile-ios`, `mobile-android`, `web-saas`, `miniprogram`) purely to save time on safe areas and baseline scales while still overriding any visual dimension via `customSpec`.

Co-define the project's choices with the user across **4 fast alignment prompts** (skip any already specified by the user):

1. **Style Direction & Brand Palette** (`styleBrief` + `colors`):
   - What visual mood/identity belongs to *this* project (e.g., editorial warm paper, tactile hardware dark, minimalist fintech, playful consumer, industrial telemetry)?
   - Primary brand accent hex (`brandAccent`), canvas/surface tint, and whether light, dark, or dual mode is needed.
2. **Typography & Information Density** (`typography` + `density`):
   - Display/body/mono font stack voice + tabular numerals (`tabularNums`) for data/metrics.
   - Density (`compact` `0.85×` | `comfortable` `1.0×` | `spacious` `1.25×` snapped to `baseUnitPx`).
3. **Geometry, Radii & Surface Language** (`radii` + `cornerStyle` + `spacing`):
   - Corner personality (`sharp` | `rounded` | `pill`) and concentric nesting formula (`r_inner = max(floor, r_outer - padding)`).
   - Surface hierarchy approach (1px crisp hairlines, tonal container steps, or subtle elevation).
4. **Motion Feel & Platform Guardrails** (`motion` + `motionFeel` + optional `activePacks`):
   - Motion feel (`crisp` | `fluid` | `reduced` with `prefers-reduced-motion` instant fallback).
   - Optional platform ergonomics pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `web@wcag2.2`, `miniprogram@wechat`)—only if the project targets that platform's native touch/safe-area rules.

---

## Step 2 — Lock the Co-Authored Spec (`design_init_spec_from_template`)

Call `design_init_spec_from_template` with `templateId: "custom-blank"` (or an optional geometry scaffold) plus the user-approved `customSpec` overrides (`styleBrief`, `colors`, `typography`, `spacing`, `radii`, `motion`, `interaction`, `activePacks`). This deterministically compiles all **6 dimensions** into shared design + code artifacts:

| # | Dimension | Canonical Tokens (Design & Code Contract) | Automated Enforcement (`design_probe`) |
|---|---|---|---|
| **1** | **Color Roles (60–30–10)** | `--color-bg-canvas`, `--color-bg-surface`, `--color-bg-subtle`, `--color-text-primary`, `--color-text-secondary`, `--color-border-subtle`, `--color-accent`, `--color-on-accent`, `--color-success`, `--color-warning`, `--color-danger` (`light` / `dark` / optional `elevated`) | `SPEC-COLOR-TOKEN` blocks unmapped raw hex literals; WCAG 2.2 AA `>= 4.5:1` contrast checked automatically. |
| **2** | **Type Scale & Tracking** | `--font-sans`, `--font-mono`, `--text-<role>`, `--leading-<role>`, `--track-<role>`, `tabular-nums` | `SPEC-TYPE-SCALE` flags arbitrary font sizes outside `typography.scale[].sizePx` unless bound to `var(--text-*)`. |
| **3** | **4/8px Spacing & Grid** | `--space-base`, `--space-*`, `--space-page-margin`, `--space-section-gap`, `--space-card-pad` | `SPEC-SPACING-GRID` flags off-grid `padding`/`margin`/`gap` literals not aligned to `baseUnitPx`/`scalePx`. |
| **4** | **Concentric Radii & Surfaces** | `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-xl`, `--radius-pill` | Concentric nesting discipline across cards, inputs, modals, and buttons. |
| **5** | **Motion & Spring Curves** | `--dur-fast`, `--dur-normal`, `--dur-slow`, `--ease-standard`, `--ease-snappy`, `--ease-bouncy`, `--ease-exit` | `SPEC-MOTION-TOKEN` ensures consistent durations/easings with `prefers-reduced-motion` instant fallback. |
| **6** | **7 Interaction States** | `default`, `hover`, `focus-visible`, `active`, `disabled`, `loading`, `empty-error` | Consistent interactive feedback across buttons, inputs, lists, and screens. |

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
