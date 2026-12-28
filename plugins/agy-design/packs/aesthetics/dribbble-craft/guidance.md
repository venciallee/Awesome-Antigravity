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

## 10 Advanced Top-1% Craft Levers (Beyond Core Layouts)

1. **Cross-Column `subgrid` Alignment:** Apply `grid-row: span 4; grid-template-rows: subgrid;` on multi-column cards so eyebrows, titles, bodies, and footer CTAs lock onto shared horizontal tracks across uneven copy lengths.
2. **Swiss Asymmetric Hanging Rails:** Break 50/50 monotony with `minmax(180px, 240px) minmax(0, 1fr)` sticky left index rails (`01 / Architecture`), `2:3`, `5:7`, or golden `1:1.618` splits.
3. **Controlled Focal Breakouts:** When `85%+` of the page locks to strict guide rails, allow 1 right-bleed product stage (`width: 118%`, `overflow-x: clip`, right fade mask) or cropped bottom-peek device frame (`72%` visible).
4. **6-Beat Alternating Density Choreography:** Alternate long-page rhythm (`Taut 52px Nav → Airy 48% Hero → Dense 25% Metric Strip → Hanging Rail Stage → Inverted Tonal Break → Quiet Single-CTA Close`) instead of consecutive equal card grids.
5. **`cap`-Height Icon Lockup & `text-box-trim`:** Size inline icons to `1.15cap` (`1em` fallback) with `translateY(-0.5px)` and apply `text-box-trim: trim-both; text-box-edge: cap alphabetic;` on pills for true optical centering.
6. **Zero-Shift Weight Hover (`GRAD` / `attr(data-label)`):** Animate variable-font `'GRAD'` (`0 → 120`) or stack a `0px`-height `visibility: hidden; font-weight: 600` pseudo-element via `display: inline-grid` so bolding tabs never shifts neighbors.
7. **4-Tier OKLCH Shadowless Surface Ladder:** Step dark surfaces `+4.2–4.5%` OKLCH Lightness per tier (`canvas → surface → elevated → floating`) with `box-shadow: 0 0 0 1px` hairline rings + `inset 0 1px 0 rgba(255,255,255,0.08–0.14)` top specular lips (and hue-tinted light-mode shadows on primary CTAs).
8. **`2–4` Shared Alignment Axes:** Collapse scattered X-coordinates onto `2–4` imaginary vertical guide rails so `60%` of decorative box borders can be deleted while increasing perceived order.
9. **`0.5s → 2s → 5s` Contrast Budget:** Allocate salience chronologically: `0.5s` (~15% area: 1 hero + 1 CTA, `16–18:1`), `2s` (~50%: subheads/metrics, `8–12:1`), `5s` (~35%: timestamps/shortcuts/hairlines, `5.2–6.5:1`).
10. **Touch-Safe Progressive Chrome:** Keep secondary row utilities at `opacity: 0; pointer-events: none` (preserving reserved width for zero jitter), reveal on `:hover` / `:focus-within`, and pin visible under `@media (hover: none), (pointer: coarse)` with `>= 44×44px` hit areas.

## 8-vs-8 Steal vs. Reject Anti-Dribbblisation Filter

| ✅ Steal (Top-1% Craft) | ❌ Reject (Dribbblisation Trap) |
| :--- | :--- |
| Clean `60–80%` focal framing + `1px` hairline ring | Tilted 3D floating mockups with unreadable tiny UI |
| 4-tier OKLCH neutral ladder + `1px` top specular lip | Stacked double `backdrop-filter` glass + neon glow soup |
| 60-30-10 restraint + single purposeful accent | Ultra-low-contrast pale gray text (`< 4.5:1` WCAG fail) |
| `±1px` optical nudges, `cap` icons, concentric radii | Fixed pixel heights (`height: 160px; overflow: hidden`) |
| `subgrid` alignment + `2–4` shared vertical guide rails | 1-word happy-path dummy data (`"Alex"`, `"Lorem ipsum"`) |
| `-0.04em` display × `+0.08em` eyebrow × `tabular-nums` | `9–11px` micro-labels and fragile `100–200` hairline weights |
| Zero-shift `GRAD` hover, fast springs, `:focus-visible` | Dead-end static cards missing empty/loading/error states |
| Touch-safe progressive chrome + authentic safe areas | Hover-only critical actions or `< 44pt` touch targets |

## 80 -> 95 Craft Elevation (ADA 2026 & Mobbin Benchmarks)

- **Borderless-First, Radical Subtraction & Typographic Drama:** Anchor consumer and hero screens with a single **35–50% Hero Focal Anchor**, bold display scale contrast (`56–104px` tight-tracking hero metrics/titles vs. crisp `12–13px` secondary captions), and `>= 35–45%` open negative space on consumer/ADA screens. Reject "Card-Soup" stacks of identical `1px` gray rounded cards — use open unboxed typography and quiet horizontal dividers instead.
- **Lighting, Depth & Luminous Materiality:** Replace flat dead `#0B0D10` + `1px` wire boxes and muddy dark programmer palettes (muddy olive/amber-brown gradients + clashing cyan bars, or dim gray `< 85%` lightness `h1` titles) with layered physical elevation (ambient + directional key shadow + `1px` inner specular rim highlight, subtle atmospheric radial light or micro-grain paper texture) and cohesive domain materiality.
- **Bespoke Micro-Iconography & Semantic Status Glyphs:** Eliminate text-only nav chrome, raw monochrome status cells, and iconless inspector rows; pair stroke-matched `14–20px` inline SVGs (SF-style symbols, partial-circle workflow glyphs) with calm tinted dot indicators (`>= 4.5:1` ink) while avoiding badge/pill walls.
- **Tactile Feel, Living Micro-Motion & Calibrated Data Viz:** Upgrade flat toy polylines and lifeless buttons into calibrated domain instruments (axes, tick rulers, focal markers) with real spring-physics curves (`cubic-bezier(0.22, 1, 0.36, 1)`), press feedback (`transform: scale(0.97)` + rim glow), and staggered entrance reveals — honoring `prefers-reduced-motion: reduce` and banning fake copy claims about unbuilt animations.
- **Living Pre-Data Previews & Dual-Channel Step Guidance:** Turn empty, calibrating, and locked states into living spatial previews (`Origin` shaded translucent chart previews + range tabs + progress rings; `Ultrahuman` ambient tonal cues + domain icons), pair semantic colors with numerals/icons/audio cues, and use inline collapsible checklists (`N of M steps left`) over modal walls.
- **2025–2026 Web Marketing Title Bar IA & Anti-Duplication:** On web marketing landing pages, enforce the 3-zone Stripe/Linear header: Brand-only left (ban API version pills glued beside the logo), `3–5` clean single-line nav links middle (ban floating colored active underline on landing home nav), and quiet `Sign in` + 1 solid Primary CTA right (ban fake marketing SLA green dots and duplicate `Docs` buttons). Never repeat the exact same KPI, version, SLA, or compliance string `2–3×` across header, hero, stat strip, and footer.
- **2026 Value-First Paywall Composition:** Show concrete visual proof of Pro value directly above the trial CTA — **ban** `~160px` empty pre-CTA voids caused by collapsing all benefits behind a disclosure row. Keep `Restore Purchase` / `恢复购买` as quiet borderless text (never a heavy shadowed pill rivaling the close button), maintain consistent border/elevation treatment across plan tiles, and keep trial timelines on a calm 60-30-10 single-accent scale (never 3-hue rainbow icons).
