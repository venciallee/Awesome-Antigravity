# Dribbble Craft — High-Polish Studio UI (`dribbble-craft`)

Aesthetic pack encoding top-1% studio visual craft across Mobile, Web/Product, Typography, Branding, Motion, and 3D—while strictly blocking "Dribbblisation" usability anti-patterns. Compose atop any platform pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`); never override platform safe areas or chrome ergonomics.

## Non-Negotiable Visual Craft Rules

1. **One Hero Moment Per Screen:** Commit each screen to **1 unmistakable focal point** (`>= 2.2×` display-to-body scale contrast or dominant bento anchor) and **at most 1 solid accent primary CTA** per viewport. Step secondary actions down to hairline/tinted surfaces; never build flat walls of equal-weight cards.
2. **Spatial Rhythm & Bento 2.0:** Snap spacing to the `4px`/`8px` grid (`--drb-space-*`). Preserve `22–55%` open negative space. Keep section/bento separation `>= 1.5×` internal card padding (`--drb-card-pad: 20px`, `--drb-section-gap: 32px`). Give each bento tile (`2×2`, `2×1`, `1×1`) **one focused job**—never a mini-webpage stuffed in a box.
3. **Surface, 1px Inner Bevel & Concentricity:** Separate depth with subtle neutral surface stepping (`--drb-canvas -> --drb-surface-1 -> --drb-surface-2`) and `1px` low-alpha borders (`--drb-border-subtle`) plus a `1px` top-edge specular inner highlight (`--drb-inner-highlight`). Use calibrated dual-layer shadows (`--drb-shadow-sm/md`) in light mode and tonal luminance + specular bevels in dark mode—never heavy muddy single black shadows. Enforce concentric nested radii: `r_inner = max(6px, r_outer - pad)`.
4. **60-30-10 Color Restraint:** Hold `60%` calm neutral canvas, `30%` layered surfaces & high-contrast ink, and `10%` single purposeful `--drb-accent`. Use soft tinted fills + high-contrast ink for semantic status pills. Avoid pure `#000000` / `#FFFFFF` halation in dark mode.
5. **Typography Pairing & Tabular Metrics:** Pair tightly-tracked bold display headers (`-0.03em`, `text-wrap: balance`) with legible neutral body copy (`15px+`, `line-height: 1.5`, `52–72ch` measure) and `>= 12px` semibold eyebrows (`+0.06em` tracking). Apply `font-variant-numeric: tabular-nums` (`.drb-kpi`) to **every** metric, price, percentage, and table numeral.
6. **Tactile Springs & Clean Staging:** Use fast physics-based springs (`180–320ms`, `--drb-ease-snappy` / `--drb-ease-smooth`) with `prefers-reduced-motion: reduce` support and crisp `:focus-visible` rings. Frame showcases cleanly (`60–80%` viewport prominence, zero floating sticker clutter).

## Hard Anti-Dribbblisation Prohibitions (Never Ship)

- **NO Low-Contrast Gray-on-Gray:** All body/secondary/muted labels MUST clear WCAG 2.2 AA (`>= 4.5:1`; `APCA Lc >= 60`). Never use `#999`/`#BBB` on white or dark charcoal on obsidian.
- **NO Micro-Typography or Hairline Weights:** Hard floor `>= 12px` (`>= 14–15px` body); never use `9–11px` labels or `font-weight < 400` below `24px`.
- **NO Glassmorphism Soup or Neon Gradients:** Never stack `backdrop-filter` on `backdrop-filter`; cap translucent chrome to `<= 2` surfaces per screen; ban multi-stop neon meshes behind body copy.
- **NO Fake Happy-Path Rigidity:** Never use `"Lorem ipsum"`, `"Sample Text"`, or fixed pixel `height` containers that clip text. Ensure `min-width: 0` flex/grid children survive `+35%` localized strings and `1.35×` Dynamic Type without overflow, and maintain `>= 44×44px` touch targets (`>= 32×32px` desktop pointer).
