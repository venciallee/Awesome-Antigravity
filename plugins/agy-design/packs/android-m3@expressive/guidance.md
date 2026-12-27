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

## Borderless-First, Radical Subtraction & Atmospheric Craft (80 -> 95)

- **Hero Anchor & Typographic Drama:** Anchor each mobile screen with a single **35–50% Hero Focal Anchor** using bold display scale (`56–104px` tight-tracking hero metrics like pace, temperature, or balance vs. crisp `12–13px` secondary captions) and preserve `>= 35–45%` open breathing room.
- **Borderless Open Hierarchy & Mid-Screen Density Balance:** Prefer unboxed expressive typography, subtle HCT tonal surface washes, and inset hairlines over stacking `>= 6` identical `1px` gray rounded cards ("Bento-Boxitis"). Subtract any secondary metric group beyond 5 competing widgets per screen while avoiding unmotivated `~90px` mid-canvas blank chasms or echoed adjacent split stats (e.g., repeating identical `4'44"` splits 32px apart).
- **True M3 Expressive Materiality, Lighting & Safe Margins:** Render authentic Android M3 Expressive DNA — HCT tonal surface stepping, expressive shape morphing, system bar framing, calibrated labeled axis ticks (zero soft/muddy unfocused thumb glows), and `>= 16px` left/right + `>= 28–34px` bottom safe margins on floating docks (`IOS-DOCK-MARGIN-01`). Strictly ban flat dead `#0B0D10` + `1px` gray wire boxes, muddy olive/amber-brown dark gradients + clashing cyan chart bars, and dim gray `h1` titles (`< 85%` lightness on dark surfaces).
- **Tactile Feel & Living Micro-Motion:** Use spring-physics CSS curves (`cubic-bezier(0.22, 1, 0.36, 1)`), tangible press compression (`transform: scale(0.97)` + rim glow), hold-progress ring affordances on long-press actions (`■ 长按结束`), and staggered reveals when earned — always honoring `prefers-reduced-motion: reduce` and never promising unbuilt animations in copy.
