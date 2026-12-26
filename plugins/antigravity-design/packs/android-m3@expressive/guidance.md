# Android — Material Design 3 Expressive (`android-m3@expressive`)

Use `<ag-android-frame>` (`412×915dp` Compact baseline) with `data-platform="android"`.

## Core Engineering & Craft Rules

1. **Mandatory Edge-to-Edge (`WindowInsets`):** Render root backgrounds full-bleed behind transparent system bars (no opaque legacy black/colored status bars). Pad interactive headers below `--inset-top` (`36dp` punch-hole default) and bottom chrome above `--inset-bottom` (`24dp` gesture pill / `48dp` 3-button nav). Reserve `16–24dp` left/right edges for Predictive Back gestures.
2. **5 Window Size Classes & Adaptive Navigation:**
   - **Compact (`< 600dp`):** 4 columns, `16dp` margin, Bottom **Navigation Bar** (`80dp` classic or `64dp` Expressive, `3–5` items, `64×32dp` `secondaryContainer` active pill).
   - **Medium (`600–839dp`):** 8 columns, `24dp` margin, **Navigation Rail** (`80dp` wide) or flexible bar.
   - **Expanded / Large / Extra-Large (`>= 840dp`):** 12 columns, `24dp` margin, **Expanded Navigation Rail** (`220–360dp`) + list-detail / multi-pane layout.
3. **48×48dp Touch Targets & 4dp/8dp Grid:** Every interactive control MUST have a `>= 48×48dp` touch target (`>= 8dp` gap). Standard list rows are `56dp` (1-line), `72dp` (2-line), `88dp` (3-line).
4. **HCT Tonal Surface Elevation (No Shadow-Only Dark Mode):** Step elevated elements upward through the 5 semantic surface containers (`surface` → `surfaceContainerLow` → `surfaceContainer` → `surfaceContainerHigh` → `surfaceContainerHighest`). On scroll, transition Top App Bar (`64dp` small / `112dp` medium / `152dp` large) from `surface` to `surfaceContainer` rather than adding a dark drop shadow.
5. **15+15 Expressive Type & 10-Level Shape Scale:** Primary reading copy is `16sp/24sp` Body Large; hard minimum floor is `11sp` Label Small. Use M3 Expressive Emphasized variants (`--md-*-emph`) for hero/CTA contrast and the 10-level shape scale (`0dp` → `48dp` / `Full`).
6. **Single FAB & Platform Purity:** Max **1 primary FAB** per screen (`40`/`56`/`80`/`96dp` or Extended `56dp` height) docked `16dp` from trailing edge and above the Navigation Bar. Never leak iOS Liquid Glass pills, iOS `< Back` text chevrons, or top segmented iOS controls into Android screens.
