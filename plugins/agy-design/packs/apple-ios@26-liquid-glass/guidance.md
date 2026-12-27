# Apple iOS 26 — Liquid Glass Era (`apple-ios@26-liquid-glass`)

Extends `apple-ios-base` with WWDC25's **Hierarchy, Harmony, and Consistency** design system. Set `data-ios-version="26"` on `<ag-ios-frame>`.

## Two-Plane Z-Architecture & Liquid Glass Rules

1. **Strict Two-Plane Split:**
   - **Z-Layer 2 (Floating Functional Controls ONLY):** Navigation bar circular glass pills (`< Back`, actions), floating capsule Tab Bar + detached circular Search island, floating toolbars, and primary floating controls use Liquid Glass (`.ag-glass-pill`).
   - **Z-Layer 0 (Content Layer):** Lists, inset grouped cards, feeds, tables, and reading backgrounds stay on opaque semantic surfaces (`--bg-primary`, `--bg-grouped`, `--bg-grouped-card`). **NEVER apply Liquid Glass to content cards or list rows.**
2. **Zero Glass-on-Glass Stacking:** Strictly **one** active `backdrop-filter` plane per Z-group. Never nest a glass pill inside a glass container, and keep `.ag-scroll-edge-top` / `.ag-scroll-edge-bottom` as **pure soft gradient fades** (no second `backdrop-filter` behind glass chrome).
3. **Material Variants:**
   - **`.regular` (Default):** Standard floating navigation/tab/toolbar chrome over scrolling lists and text.
   - **`.clear` (`data-glass-variant="clear"`):** Small floating controls over **rich visual media ONLY** (photos, video, maps), paired with a `~36%` dark scrim (`--glass-clear-scrim`) whenever underlying media is bright.
   - **`.prominent` (`data-glass-variant="prominent"`):** Limit to **1 accent-tinted primary CTA** per visible toolbar/sheet.
4. **Three-Shape Concentricity:** Match nested radii to outer curvature and inset padding: `r_inner = max(8px, r_outer - padding)` (e.g., `38px` sheet → `12px` pad → `26px` nested panel; `26px` card → `12px` pad → `14px` inset frame). Use **Capsules (`9999px`)** for touch buttons, tab bars, and floating pills.
5. **No Opaque Chrome Slabs & Mandatory Fallbacks:** Keep floating nav/tab dock wrappers transparent (`pointer-events: none` outside pills) so content scrolls visibly beneath them and Scroll Edge fade works cleanly. Always retain `@media (prefers-reduced-transparency: reduce)` opaque fallbacks.

## 80 -> 95 Craft Elevation (ADA 2026 & Mobbin Benchmarks)

- **Bespoke SF-Style Micro-Iconography:** Never ship text-only floating capsule Tab Bars or iconless grouped rows — pair crisp `18–20px` SF-style inline SVG icons with concise labels and semantic status glyphs while preserving `>= 44pt` hit areas.
- **Cohesive Domain Materiality:** Move past generic `#F2F2F7` + plain white card + `#0066CC` defaults when a product's character calls for unified materiality (e.g., full-bleed solid canvases like `grug`, twilight-adaptive tones like `Moonlitt`, or feathered media framing like `Primary`) while keeping single-plane Liquid Glass strictly on Z-Layer 2 chrome.
- **Tactile Domain Controls & Data Viz:** Replace bare static progress bars and unlabeled polylines with domain-native tactile controls (ruler wheels, compass/orbital indicators, focal value markers, and `tabular-nums` readouts).
- **Living Pre-Data Previews & Dual-Channel Clarity:** Elevate empty/calibrating/locked views with translucent cards over shaded spatial previews or subtle ambient tonal cues + domain icons (`Origin` / `Ultrahuman`), and reinforce semantic colors with numerals, icons, or inline audio/action affordances (`Guitar Wiz`).
