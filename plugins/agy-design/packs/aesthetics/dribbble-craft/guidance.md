# Dribbble Craft — High-Polish Studio UI (`dribbble-craft`)

Aesthetic pack encoding top-1% studio visual craft across Mobile, Web/Product, Typography, Branding, Motion, and 3D—while strictly blocking "Dribbblisation" usability anti-patterns. Compose atop any platform pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`); never override platform safe areas or chrome ergonomics.

## Non-Negotiable Visual Craft Rules

1. **3-Level Squint Test & One Hero Moment:** Every screen and card MUST separate cleanly under a `5px` blur into **Level 1** (1 unmistakable focal anchor, `>= 2.2×` scale or dominant `2×2` bento tile), **Level 2** (`<= 1` solid accent primary CTA + scannable titles/values), and **Level 3** (muted metadata `>= 5.2:1` AA contrast). Step secondary actions down to hairline/tinted surfaces; never build flat walls of equal-weight cards or use 4 competing colors for hierarchy.
2. **Spatial Rhythm & Bento 2.0 (No `dense`):** Snap spacing to the `4px`/`8px` grid (`--drb-space-*`). Preserve `22–55%` open negative space (`>=38%` editorial, `>=30%` mobile, `>=24%` SaaS Bento, `>=18%` pro telemetry). Keep `outer_section_gap >= 1.5× intra_group_gap` (`--drb-card-pad: 20px`, `--drb-section-gap: 32px`). Author explicit 12-col spans (`7+5`, `4+4+4`) — **never use `grid-auto-flow: dense`** — and give each tile **one focused job**.
3. **Surface, 1px Inner Bevel & Concentricity:** Separate depth with subtle neutral surface stepping (`--drb-canvas -> --drb-surface-1 -> --drb-surface-2`) and `1px` low-alpha borders (`--drb-border-subtle`) plus a `1px` top-edge specular inner highlight (`--drb-inner-highlight`). Use calibrated dual-layer shadows (`--drb-shadow-sm/md`) only for floating elements and tonal luminance + specular bevels in dark mode—never heavy muddy single black shadows. Enforce concentric nested radii: `r_inner = max(6px, r_outer - pad)`.
4. **60-30-10 Color Restraint:** Hold `60%` calm neutral canvas, `30%` layered surfaces & high-contrast ink, and `10%` single purposeful `--drb-accent`. Use soft tinted fills + high-contrast ink for semantic status pills. Avoid pure `#000000` / `#FFFFFF` halation in dark mode.
5. **Typography Pairing, CJK/Latin & Tabular Metrics:** Pair tightly-tracked bold display headers (`-0.03em`, `text-wrap: balance`) with legible neutral body copy (`15px+`, `line-height: 1.5` Latin / `1.72` CJK, Latin-first font stack) and `>= 12px` semibold eyebrows (`+0.06em` tracking). Apply `font-variant-numeric: tabular-nums` (`.drb-kpi`) to **every** metric, price, percentage, and right-aligned table numeral.
6. **Five Component Craft Upgrades:**
   - **KPI Cards:** Promote the `32–40px tabular-nums` figure to Level 1, put the label above (`13px muted`), drop decorative gradient icon circles, cap at `<= 1` tonal delta pill (`padding >= 20px`).
   - **Mobile List Rows:** Use 1 inset grouped surface with `0.5–1px` text-aligned inset hairlines (`left: 60–68px`), `min-height: 52–56px`, max `3–4` data points and `<= 1` badge per row.
   - **SaaS Data Tables:** Left-align text/IDs; right-align 100% numeric cells + headers with `tabular-nums`; use `1px` hairlines (`36/44/56px` rows) and `7px` semantic status dots instead of zebra stripes or saturated pill walls.
   - **Forms & Settings:** Single column (`520–560px`) with top-aligned labels (`6px` label/hint, `20px` field, `36px` section gaps), `input >= 16px`, and an isolated bottom Danger Zone.
   - **Empty States & Heroes:** Purposeful `<= 360px` empty states (Zero Data / Zero Search Results / Error) with 1 CTA; heroes with `<= 8`-word headline, `<= 52ch` subhead, and 1 solid CTA + 1 quiet secondary action.
7. **Tactile Springs & Clean Staging:** Use fast physics-based springs (`180–320ms`, `--drb-ease-snappy` / `--drb-ease-smooth`) with `prefers-reduced-motion: reduce` support and crisp `:focus-visible` rings. Frame showcases cleanly (`60–80%` viewport prominence, zero floating sticker clutter).

## Hard Anti-Dribbblisation Prohibitions (Never Ship)

- **NO Card-in-Card Border Soup or Badge Clutter:** Keep nested bordered card depth `<= 1`, badges per card `<= 2`, badges per mobile list row `<= 1`, distinct `font-size` tiers `<= 6`, and font families `<= 3`.

- **NO Low-Contrast Gray-on-Gray:** All body/secondary/muted labels MUST clear WCAG 2.2 AA (`>= 4.5:1`; `APCA Lc >= 60`). Never use `#999`/`#BBB` on white or dark charcoal on obsidian.
- **NO Micro-Typography or Hairline Weights:** Hard floor `>= 12px` (`>= 14–15px` body); never use `9–11px` labels or `font-weight < 400` below `24px`.
- **NO Glassmorphism Soup or Neon Gradients:** Never stack `backdrop-filter` on `backdrop-filter`; cap translucent chrome to `<= 2` surfaces per screen; ban multi-stop neon meshes behind body copy.
- **NO Fake Happy-Path Rigidity:** Never use `"Lorem ipsum"`, `"Sample Text"`, or fixed pixel `height` containers that clip text. Ensure `min-width: 0` flex/grid children survive `+35%` localized strings and `1.35×` Dynamic Type without overflow, and maintain `>= 44×44px` touch targets (`>= 32×32px` desktop pointer).
