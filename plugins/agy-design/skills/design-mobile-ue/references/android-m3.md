# Android Material Design 3 & M3 Expressive Reference

> **Live Source of Truth**: Activate `packs/android-m3@expressive` in `.design/canvas.json` so `tokens.css`, `guidance.md`, and `AND-*` rules in `rules.json` apply automatically.

## Viewport, Window Size Classes & Edge-to-Edge

- **Starter Frame**: `<ag-android-frame device="pixel-9" nav-mode="gesture" edge-to-edge="true">` (`412×915dp` Compact default) or `device="foldable-medium"` / `840×1180dp` Expanded.
- **Window Size Classes**:
  - **Compact (`< 600dp`)**: Bottom `Navigation Bar` (`80dp` height with active pill indicator) + `Top App Bar` (`64dp`) + optional bottom-end `FAB` (`56dp`).
  - **Medium (`600–839dp`)**: Vertical `Navigation Rail` (`80dp` wide) + 2-pane or centered max-width content.
  - **Expanded (`>= 840dp`)**: Permanent `Navigation Drawer` (`240–360dp`) + supporting detail pane.
- **Edge-to-Edge WindowInsets**: Content scrolls behind transparent status bar (`24–36dp`, `--safe-top`) and navigation bar (`24dp` gesture pill or `48dp` 3-button, `--safe-bottom`). Interactive controls MUST pad by `--safe-top` / `--safe-bottom`. Reserve `16–24dp` lateral edge clearance for Predictive Back gestures.

## Color & Tonal Surface Elevation (Crucial for Authentic M3)

- **Tonal Elevation Over Drop Shadows**: Material 3 differentiates hierarchy using 5 tonal surface containers—especially in Dark Mode where shadows vanish:
  1. `--md-sys-color-surface-container-lowest`
  2. `--md-sys-color-surface-container-low`
  3. `--md-sys-color-surface-container` (default cards & sheets)
  4. `--md-sys-color-surface-container-high` (dialogs, search bars)
  5. `--md-sys-color-surface-container-highest` (filled inputs, chips)
- **Role Pairing**: Always pair background roles with their matching `on-*` foreground role (`primary` / `on-primary`, `primary-container` / `on-primary-container`, `surface` / `on-surface`, `surface-variant` / `on-surface-variant`) to guarantee WCAG AA contrast.

## Touch Targets, Typography & Shape Scale

- **Minimum Touch Target**: Keep a **`48 × 48 dp`** minimum hit area. Use the project’s visual spacing for the control group. Check the space between glyphs before adding gaps to already padded buttons.
- **Type Scale (Roboto / M3 Expressive Variable)**:
  - `Display` (`57 / 45 / 36sp`), `Headline` (`32 / 28 / 24sp`), `Title` (`22 / 16 / 14sp`), `Body` (`16 / 14 / 12sp`), `Label` (`14 / 12 / 11sp`). Emphasized M3 Expressive variants pair heavier display weights with crisp regular body copy.
- **Shape Scale**: `Extra Small (4dp)`, `Small (8dp)`, `Medium (12dp)`, `Large (16dp)`, `Extra Large (28dp)`, `Full (9999px)` for pills, FABs, and active nav indicators.
- **Anti-Patterns to Avoid**: Never put an iOS chevron-left + centered title nav bar inside an Android frame; never use drop-shadow-only white cards on dark backgrounds; never drop touch targets below `48dp`.
