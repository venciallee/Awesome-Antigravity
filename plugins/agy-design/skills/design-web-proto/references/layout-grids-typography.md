# Layout Grids, Modular Type Scales & CJK/Latin Typography Craft

Concise engineering reference for building high-craft responsive layouts, mixed Chinese/English typography, and clutter-free components inside AGY Design. Machine-readable catalogs live at `templates/ue-spec/layout-archetypes-12.json` and `templates/ue-spec/typography-scales-cjk.css`.

---

## 1. Spatial Rhythm & 12 Production Layout Archetypes

Enforce the **Gestalt Proximity Inequality** across every screen:
`intra-group gap < card padding <= inter-section gap < page margin` (4px/8px grid progression).
Always key responsive layouts off **`container-type: inline-size` + `@container`** (`<640px` 4-col · `640–1023px` 8-col · `>=1024px` 12-col), use `100dvh`/`100cqh` instead of raw `100vh`, enforce concentric nested radii `r_inner = max(r_floor, r_outer - pad)`, and **never use `grid-auto-flow: dense`** (breaks keyboard Tab and screen-reader order).

| # | Archetype | Surface | Grid / Proportions | Margin / Gutter | Negative Space | Key Breakpoint & Rule |
| :-: | :--- | :--- | :--- | :---: | :---: | :--- |
| 1 | Single-Hero + Inset Grouped List | Mobile | 1-col stack + `auto 1fr auto` rows (`>=48px`) | `16–20px` / `24px` sec | `35–40%` | `>=640px` center `680px`; `0.5px` text-aligned inset rules |
| 2 | Feed + Floating Glass Capsule & Search | Mobile (iOS 26) | `1fr` scroll + floating `56px` capsule dock | `16px` / `16px` feed | `30–38%` | Bottom pad `safe + 92px`; single-plane glass only |
| 3 | Hero Metric + 2-Col Glance + 80% Peek | Mobile Telemetry | Hero + `2-col` + `80%` horizontal snap shelf | `16px` / `12px` | `30–36%` | `>=640px` `4-col` + `42%` shelf; full-bleed horizontal breakout |
| 4 | Sheet Detent Stack (`scale(0.94)`) | Mobile Modal | `50%` medium / `100%-safe-10px` large | `16px` / `38px` radius | `32–40%` | `>=640px` `540px` centered modal; dark Elevated `+1` surface |
| 5 | Bento 2.0 Asymmetric Grid (no `dense`) | Web / SaaS | `12-col` explicit spans (`7+5`, `4+4+4`) | `32–48px` / `20px` | `25–35%` | `<=960px` 6-col · `<=600px` 1-col; 1 idea per tile |
| 6 | Split-Pane `38/62` AI Chat + Artifact | AI Workspace | `minmax(340px, 38%) 1fr` (`100dvh`, `min-height: 0`) | `20px` / `1px` rule | `30–40%` | `<960px` single-pane tab toggle; `<=64ch` / `38em` prose |
| 7 | 3-Pane Pro Workbench | Desktop Pro | `240px \| 1fr \| 280px` + `44px` bar | `12px` / `1px` rule | `18–25%` | `<1200px` overlay inspector · `<900px` slide drawers |
| 8 | 3-Col Docs Shell | Technical Docs | `240px \| 68ch \| 200px` sticky rails | `24px` / `40px` | `40–48%` | `<1200px` hide TOC · `<840px` 1-col; `scroll-padding-top: 72px` |
| 9 | Editorial `5fr/7fr` Split + Chapters | Landing / Web | `5fr` copy (`<=48ch`) + `7fr` visual stage | `20–48px` / `80–140px` V | `40–50%` | `<900px` 1-col (`56px` V-pad); alternating light/dark chapters |
| 10 | Single-Col Focused Form / Checkout | Web / Mobile | `max-width: 520px` (`6/20/36px` gaps) | `16px` / `32px` card | `40–50%` | `<560px` full-width + sticky CTA; `input >= 16px` |
| 11 | High-Density Sticky Data Table | SaaS Console | Sticky toolbar + `thead` + col-1 (`36/44/56px`) | `12×16px` / `1px` | `18–25%` | Isolated scroll wrapper; numeric cols right-aligned + `tabular-nums` |
| 12 | `1280×720` Slide Deck (6 Sub-Layouts) | Presentation | `1152×624px` safe box (`12-col / 24px`, `9525 EMU/px`) | `64px` H / `48px` V | `35–45%` | Cover · Big KPI · `45/55` Split · 3-Col Compare · Diagram (`<=9` nodes) · Quote |

---

## 2. Four Modular Type Scales & CJK + Latin Golden CSS

Pick one 4px-grid-snapped modular scale (`data-type-scale` in `templates/ue-spec/typography-scales-cjk.css`):
- **Dense Pro / Dev (`pro-1125`, `1.125`, base `14px`)**: Display `25/32`, H1 `22/28`, H2 `20/28`, H3 `16/24`, Body `14/20` (CJK `24px`), Sub `12/16`, Micro `11/16`.
- **Balanced Mobile / SaaS (`balanced-1200`, `1.200`, base `16px`)**: Hero `40/44`, H1 `34/40`, H2 `28/36`, H3 `22/28`, Lead `18/26`, Body `16/24` (CJK `28px`), Meta `13/18`, XS `12/16` (`11px` mobile floor).
- **Editorial / Landing (`editorial-1250`, `1.250`, base `16–17px`)**: Display `60/64` Serif `400–500`, H1 `48/52`, H2 `36/44`, H3 `28/36`, Quote `24/32`, Body `16–17/26` (CJK `28–30px`), Meta `13/20`, Eyebrow `12/16` (`+0.08em`).
- **Keynote / Deck (`deck-1333`, `1.333`, base `18px`)**: KPI `72–76/76`, Cover `56/62`, Title `40–42/48`, Sub `32/40`, Card H `24/32`, Body `18–20/28` (CJK `32px`), Caption `14/20` (hard slide floor).

### CJK + Latin Mixed Typography (`中英混排`) Rules
1. **Latin Font FIRST, CJK SECOND**: Always place `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI"` before `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei"` so digits and Latin words use crisp Latin metrics.
2. **Optical Compensation**: Because Hanzi fills `85–92%` of the em-box, set `:lang(zh)` body `line-height: 1.65–1.80` (`1.72` target), `letter-spacing: +0.01–0.02em`, display tracking `>= -0.015em`, small-text (`<=14px`) weight ceiling **`500–600`** (never `700–900` clotting), and prose measure **`30–40 汉字/行` (`max-width: 38em`)**.
3. **Punctuation & Line Breaking**: Apply `line-break: strict`, `word-break: normal`, `overflow-wrap: anywhere` (never `word-break: break-all`), `hanging-punctuation: allow-end`, `text-spacing-trim: trim-start`, `text-autospace: normal`, `font-feature-settings: "halt" 1`, `text-wrap: balance` on headings, and `text-wrap: pretty` on paragraphs.
4. **Micro-Typography & `1.35×` Dynamic Type**: Lock KPI currency (`0.52em`, `translateY(-0.28em)`) and units (`0.42em`) on `align-items: baseline` with `tabular-nums lining-nums`; separate metadata with `·` (`U+00B7`, `opacity: 0.45`); avoid fixed `height` on `.clamp-2` (`line-height >= 1.5`, `padding-bottom: 0.08em`); use `rem` + unitless `line-height` + `min-height` + `flex-wrap: wrap` so `1.35×` zoom never clips.

```css
:root {
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI",
               "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif;
  --font-serif: Georgia, "New York", "Iowan Old Style", "Songti SC", "Noto Serif CJK SC", serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, "PingFang SC", monospace;
}
body {
  font-family: var(--font-sans); line-break: strict; word-break: normal; overflow-wrap: anywhere;
  hanging-punctuation: allow-end; text-spacing-trim: trim-start; text-autospace: normal;
}
:lang(zh) { line-height: 1.72; letter-spacing: 0.015em; font-feature-settings: "halt" 1; }
:lang(zh) p { max-width: 38em; text-wrap: pretty; }
:lang(zh) :is(h1, h2, h3) { line-height: 1.28; letter-spacing: -0.01em; font-weight: 600; text-wrap: balance; }
.num, [data-metric] { font-variant-numeric: tabular-nums lining-nums; }
```

---

## 3. Five Component Craft Upgrades (Before → After)

Pass the **3-Level Squint Test** (`filter: blur(5px)`): every screen and card separates into **Level 1** (1 focal anchor, `>=2.0–3.2×` scale), **Level 2** (1 solid accent CTA + scannable titles/values), and **Level 3** (muted metadata, `>=5.2:1` AA contrast) without rainbow colors or muddy drop shadows.

1. **KPI Card**: Remove decorative gradient icon circles; make the `32–40px tabular-nums` figure Level 1, put the label quietly above (`13px muted`), cap at **1 tonal delta pill**, keep `padding >= 20px`.
2. **Mobile List Item**: Kill **card-in-card border soup**; use 1 inset grouped surface with `0.5–1px` text-aligned inset hairlines (`left: 60–68px`), `min-height: 52–56px`, max **3 data points** and `<=1` badge per row.
3. **SaaS Data Table**: Left-align text/IDs; **right-align 100% of numeric columns + headers** with `tabular-nums`; use `1px` horizontal hairlines instead of zebra stripes; replace saturated pill walls with **`7px` semantic status dots + neutral text** (`36/44/56px` row density).
4. **Form & Settings**: Single column (`max-width: 520–560px`) or `220px` left label + right field group; top-aligned labels with `6px` label/hint gap, `20px` field gap, `36px` section gap; mark rare `(optional)` fields instead of red asterisk walls; isolate destructive actions in a bottom Danger Zone.
5. **Empty State & Hero**: Empty states (`max-width: 360px`, `44px` bordered icon well) adapt to Zero Data / Zero Search Results (echo query + clear filters) / Error (plain cause + retry) with **1 CTA**; Heroes pair a `<=8`-word balanced headline + `<=52ch` subhead + **1 solid CTA + 1 ghost/hairline action** + `40–50%` open space.

---

## 4. Ten Machine-Checkable Craft Guardrails (`ue-spec.json` & `design_probe`)

All 10 rules map directly to `layoutAndTypographyGuardrails` in `.design/ue-spec.json` and `design_probe`:
1. `HIER-NEST-01` (P0): Nested bordered card depth `<= 1` (no card-in-card).
2. `HIER-HERO-01` (P1): Exactly `1` dominant focal hero per viewport.
3. `HIER-CTA-01` (P1): `<= 1` high-emphasis solid accent CTA per viewport.
4. `HIER-SCALE-01` (P1): `<= 6` distinct `font-size` tiers and `<= 3` font families per screen.
5. `HIER-BADGE-01` (P1): `<= 2` badges per card, `<= 1` badge and `<= 4` text data points per mobile list row.
6. `HIER-PROX-01` (P1): `outer_section_gap >= 1.5 × intra_group_gap`.
7. `HIER-SPACE-01` (P2): Negative-space floors — Editorial `>=38%`, Mobile `>=30%`, SaaS Bento `>=24%`, Pro Telemetry `>=18%`.
8. `HIER-TABLE-01` & `HIER-DENSE-01` (P1): 100% numeric table cells right-aligned + `tabular-nums`; `grid-auto-flow: dense` forbidden.
9. `TYPE-CJK-01/02` (P1): Latin font precedes CJK font; CJK body `line-height >= 1.55`, small CJK (`<=14px`) `font-weight < 700`, no `word-break: break-all`.
10. `TYPE-CLAMP-01` (P0): Zero text clipping or overlap at `1.35×` root font scale (`rem` + unitless `line-height` + `min-height`).
