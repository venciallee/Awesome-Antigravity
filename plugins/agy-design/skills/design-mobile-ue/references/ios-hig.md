# iOS Human Interface Guidelines Reference

> **Live Source of Truth**: Always prefer the active `packs/apple-ios-base/` and `packs/apple-ios@26-liquid-glass/` (`tokens.css`, `guidance.md`, `rules.json`) over static defaults. This reference summarizes structural invariants for `<ag-ios-frame>` authoring.

## Viewport & Safe-Area Geometry

- **Presets**: `iphone-16` (`393×852pt`, top safe `59pt` Dynamic Island, bottom safe `34pt` Home Indicator), `iphone-16-pro-max` (`440×956pt`, top `62pt`, bottom `34pt`), `ipad-pro-11` (`834×1194pt`).
- **Safe-Area Contract**: Consume `var(--safe-top)` / `var(--ag-safe-top)` and `var(--safe-bottom)` / `var(--ag-safe-bottom)` for fixed chrome and scroll-view content insets. Backgrounds may bleed edge-to-edge; interactive controls and text MUST stay strictly inside the safe area.
- **Grid & Spacing**: 8pt base grid (`4pt` micro-adjustments), `16pt`–`20pt` horizontal screen margins, `16pt` vertical section spacing, `12pt`–`16pt` inset grouped list padding.

## Typography & Dynamic Type

- **System Stack**: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif` (and `"SF Mono", ui-monospace` for tabular code/numbers; enable `font-variant-numeric: tabular-nums` on timers, balances, and counters).
- **11-Step Dynamic Type Scale** (Default / Large):
  - `Large Title`: `34px / 41px` (Bold)
  - `Title 1 / 2 / 3`: `28px / 22px / 20px`
  - `Headline`: `17px / 22px` (Semibold) · `Body`: `17px / 22px` (Regular)
  - `Callout`: `16px` · `Subheadline`: `15px` · `Footnote`: `13px`
  - `Caption 1 / 2`: `12px / 11px` (hard floor `11px`; never render `< 11px`)
- **Reflow Resilience**: Layouts must survive `1.35×` Dynamic Type scaling without overlapping text or clipped primary buttons.

## Navigation, Modality & Touch Targets

- **Touch Targets**: Keep a hit box `>= 44×44pt`. Give adjacent primary actions clear separation. For compact secondary groups, inspect the spacing of the visible marks independently of their hit boxes.
- **Navigation Bar (`<ag-ios-navbar>`)**: Root views use Large Title (`34pt`) collapsing to inline (`17pt` semibold) on scroll; child views use left chevron back + concise title + at most 1–2 trailing actions.
- **Tab Bar (`<ag-ios-tabbar>`)**: 3–5 top-level destinations; never overload tabs with actions (use toolbar buttons or sheets instead).
- **Sheets (`<ag-ios-sheet>`)**: Use `medium` (`~50%`) or `large` (`~92%`) detents with top grabber (`36×5px`), `>= 24px` top corner radius, and clear dismiss affordance.
- **Semantic Colors & Dark Mode**: Bind to semantic tokens (`--ios-bg-primary`, `--ios-bg-secondary`, `--ios-bg-grouped`, `--ios-label-primary`, `--ios-label-secondary`, `--ios-separator`). In dark mode, elevated sheets and modals step lighter (`#1C1C1E` -> `#2C2C2E`) rather than relying on dark drop shadows.
