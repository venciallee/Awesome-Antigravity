# Apple iOS — Timeless HIG Foundations (`apple-ios-base`)

Use `<ag-ios-frame>` (`393×852pt` iPhone 16 baseline) with `data-platform="ios"`. Never draw web mockups inside an iPhone bezel.

## Non-Negotiable Craft Rules

1. **Content-First Deference:** Let lists, media, and primary tasks own the viewport. Extend scrollable content edge-to-edge behind safe areas while keeping all interactive controls clear of `--safe-top` (`59pt` Dynamic Island) and `--safe-bottom` (`34pt` Home Indicator).
2. **Touch & Rhythm:** Every interactive control requires a `>= 44×44pt` hit area (`>= 8pt` gap between siblings). Build on the `8pt` grid (`4pt` micro-steps) with `16pt` horizontal margins (`20pt` on Plus/Pro Max).
3. **11-Step Dynamic Type & Optical Tracking:** Use `17pt/22pt` Body (`-0.025em`), `34pt/41pt` Bold Large Title collapsing to `17pt` Semibold inline title on scroll, and hard floor `11pt` Caption 2 (`10pt` permitted only on Tab Bar labels). Apply `font-variant-numeric: tabular-nums` (`.ag-tabular`) to all prices, timers, and counters. Layouts MUST survive `1.35×` Dynamic Type scaling without clipping or horizontal overflow.
4. **Inset Grouped Lists Over Boxed Cards:** Prefer `#F2F2F7` canvas + `#FFFFFF` grouped containers (`0.5pt` text-aligned inset hairline separators, `>= 44pt` rows, trailing `chevron.right` in `tertiaryLabel`) over web-style bordered cards with heavy drop shadows.
5. **Semantic Color & Elevated Dark Mode:** Use **1 primary system accent tint** (`--accent`) for interactive affordance, reserving `systemRed` for destructive actions and `systemGreen` for positive toggles. In Dark Mode, use OLED `#000000` base → `#1C1C1E` cards → `#2C2C2E` tertiary; mark modal sheets/popovers with `data-elevation="elevated"` so they step up in luminance (`#1C1C1E` / `#2C2C2E`) instead of relying on invisible black drop shadows.
6. **Navigation & Modality:** Use **3–5 tabs** in the bottom Tab Bar (never `> 5`, never a top-left hamburger drawer, never an Android FAB, never web breadcrumbs). Present scoped sub-tasks in bottom **Sheets** (`.medium` 50% or `.large` detents, `36×5pt` grabber, parent view receding cleanly, clear `Cancel`/`Done`).
7. **Icons, Motion & Microcopy:** Match SVG stroke weight optically to text (`1.5px` Regular / `1.85px` Semibold), using filled glyphs for selected tabs and outline/hierarchical for unselected. Use WWDC23 spring tokens (`--spring-smooth`, `--spring-snappy`, `--spring-bouncy`) with `prefers-reduced-motion` fallback. Write imperative Title-Case verbs (`"Delete Draft"`, never `"Click here"` or ambiguous `"OK/Yes"` on destructive alerts).
8. **Empty & Loading States:** Follow `ContentUnavailableView` (centered hierarchical symbol + concise Title + 1-line guidance + 1 primary CTA). Omit blocking spinners for `< 1s` loads.
