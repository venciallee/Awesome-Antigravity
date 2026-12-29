# Layout Grids, Modular Type Scales & CJK/Latin Typography Craft

Concise engineering reference for building high-craft responsive layouts, mixed Chinese/English typography, enterprise & editorial data tables, and clutter-free components inside AGY Design. Machine-readable catalogs live at `templates/ue-spec/layout-archetypes-12.json`, `templates/ue-spec/typography-scales-cjk.css`, and `templates/ue-spec/tables-3-archetypes.css`.

---

## 1. Spatial Rhythm & 12 Production Layout Archetypes

Choose spacing by relationship within each axis. A caption belongs closer to its image than to the next item. Vertical chapter pauses may exceed horizontal page margins. Keep spacing tokens and the configured proximity checks. At narrow widths preserve groups and adjust outer space or order before compressing controls.

Treat the proportions, negative space estimates and type scales below as starting points. Respect the project's active guardrails and accessibility limits. Use the [render checks](../../design-studio/references/ui-craft.md) to decide between viable compositions.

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

Use the project scale or choose a 4px-grid-snapped modular scale (`data-type-scale` in `templates/ue-spec/typography-scales-cjk.css`):
- **Dense Pro / Dev (`pro-1125`, `1.125`, base `14px`)**: Display `25/32`, H1 `22/28`, H2 `20/28`, H3 `16/24`, Body `14/20` (CJK `24px`), Sub `12/16`, Micro `11/16`.
- **Balanced Mobile / SaaS (`balanced-1200`, `1.200`, base `16px`)**: Hero `40/44`, H1 `34/40`, H2 `28/36`, H3 `22/28`, Lead `18/26`, Body `16/24` (CJK `28px`), Meta `13/18`, XS `12/16` (`11px` mobile floor).
- **Editorial / Landing (`editorial-1250`, `1.250`, base `16–17px`)**: Display `60/64` Serif `400–500`, H1 `48/52`, H2 `36/44`, H3 `28/36`, Quote `24/32`, Body `16–17/26` (CJK `28–30px`), Meta `13/20`, Eyebrow `12/16` (`+0.08em`).
- **Keynote / Deck (`deck-1333`, `1.333`, base `18px`)**: KPI `72–76/76`, Cover `56/62`, Title `40–42/48`, Sub `32/40`, Card H `24/32`, Body `18–20/28` (CJK `32px`), Caption `14/20` (hard slide floor).

### CJK + Latin Mixed Typography (`中英混排`) Rules
1. **Mixed-script order**. Respect the project’s mixed-script policy. Under the default Latin-first policy place `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI"` before `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei"` so digits and Latin words use crisp Latin metrics.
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

Inspect the silhouette to locate the strongest group, then read the heading, evidence, action and context at use size. A quiet heading can lead through placement and contrast. A large heading can fail if it displaces the evidence. For `TYPE-COLLAPSE-01`, check the resolved font token and the rendered hierarchy. Fix genuine collapse. Report an unresolved probe conflict with the render, never hide it or shrink body text to change the ratio.

The component examples below illustrate possible treatments.

1. **KPI Card**: Remove decorative gradient icon circles; make the `32–40px tabular-nums` figure Level 1, put the label quietly above (`13px muted`), cap at **1 tonal delta pill**, keep `padding >= 20px`.
2. **Mobile List Item**: Kill **card-in-card border soup**; use 1 inset grouped surface with `0.5–1px` text-aligned inset hairlines (`left: 60–68px`), `min-height: 52–56px`, max **3 data points** and `<=1` badge per row.
3. **SaaS Data Table**: Left-align text/IDs; **right-align 100% of numeric columns + headers** with `tabular-nums`; use `1px` horizontal hairlines instead of zebra stripes; replace saturated pill walls with **`7px` semantic status dots + neutral text** (`36/44/56px` row density).
4. **Form & Settings**: Single column (`max-width: 520–560px`) or `220px` left label + right field group; top-aligned labels with `6px` label/hint gap, `20px` field gap, `36px` section gap; mark rare `(optional)` fields instead of red asterisk walls; isolate destructive actions in a bottom Danger Zone.
5. **Empty State & Hero**: Empty states (`max-width: 360px`, `44px` bordered icon well) adapt to Zero Data / Zero Search Results (echo query + clear filters) / Error (plain cause + retry) with **1 CTA**; For a hero, pair an intelligible promise with evidence and a clear next step.

---

## 4. Ten Machine-Checkable Craft Guardrails (`ue-spec.json` & `design_probe`)

All 10 rules map directly to `layoutAndTypographyGuardrails` in `.design/ue-spec.json` and `design_probe`:
1. `HIER-NEST-01` (P0): Nested bordered card depth `<= 1` (no card-in-card).
2. `HIER-HERO-01` (P1) checks competing focal groups. A containing stage and its headline count together.
3. `HIER-CTA-01` (P1) compares prominent actions in the same state. Check that repeated links preserve the name, destination and outcome.
4. `HIER-SCALE-01` (P1): `<= 6` distinct `font-size` tiers and `<= 3` font families per screen.
5. `HIER-BADGE-01` (P1): `<= 2` badges per card, `<= 1` badge and `<= 4` text data points per mobile list row.
6. `HIER-PROX-01` (P1) compares outer and inner gaps on the same occupied axis. Inspect wrapped groups at their actual width.
7. `HIER-SPACE-01` asks for a visual review when a figure fills the viewport. Check the space inside the image and the density of controls separately. Severe crowding of controls can still trigger P1.
8. `HIER-TABLE-01` & `HIER-DENSE-01` (P1): 100% numeric table cells right-aligned + `tabular-nums`; `grid-auto-flow: dense` forbidden.
9. `TYPE-CJK-01/02` (P1): Latin font precedes CJK font; CJK body `line-height >= 1.55`, small CJK (`<=14px`) `font-weight < 700`, no `word-break: break-all`.
10. `TYPE-CLAMP-01` (P0): Zero text clipping or overlap at `1.35×` root font scale (`rem` + unitless `line-height` + `min-height`).

---

## 5. Optional composition techniques

Select a technique for a specific reading or interaction problem. Keep it only if the comparison improves the task or intended feeling.

1. **Swiss Asymmetric Hanging Rails**: Use `minmax(180px, 240px) minmax(0, 1fr)` sticky section index rails (`top: 64px`) or `2:3` / `5:7` / `1:1.618` directional splits instead of monotonous 50/50 stacks.
2. **Cross-Column `subgrid` Lock**: Set `grid-row: span 4; grid-template-rows: subgrid;` on multi-column cards so eyebrows, titles, bodies, and footer CTAs align horizontally across columns with zero fixed heights.
3. **Controlled Focal Breakouts**: When `85%+` of the page locks to strict vertical axes, let one hero stage right-bleed (`width: 118%` + `overflow-x: clip` + soft edge mask) or bottom-crop a mobile frame at `72%` for larger UI legibility.
4. **Reading rhythm**. Map each section to the next question. Alternate dense and quiet areas where the task changes. Keep repetitive tasks aligned for scanning.
5. **3-Tempo Editorial × Technical Tension**: Pair compressed display type (`-0.035em ~ -0.045em`, `1.04–1.10`) with wide micro-eyebrows (`12px`, `+0.07em ~ +0.09em`, `600`) and tabular mono indices (`01 / 04`, `⌘K`).
6. **`cap`-Height Icon Lockup & `text-box-trim`**: Size inline icons to `1.15cap` (`1em` fallback) with `translateY(-0.5px)` and use `text-box-trim: trim-both; text-box-edge: cap alphabetic;` on pills to prevent vertical drift.
7. **Zero-Shift Weight Hover**: Animate variable-font `'GRAD'` (`0 → 120`) or reserve bold width via `display: inline-grid` + hidden `0px`-height `::after { content: attr(data-label); font-weight: 600; }` so tabs never jitter on hover.
8. **Shadowless 4-Tier OKLCH Surface Ladder + Top Lip**: Step dark surfaces `+4.2–4.5% L` with `0 0 0 1px rgba(255,255,255,0.07–0.12)` rings + `inset 0 1px 0 rgba(255,255,255,0.08–0.14)` specular highlights; tint light-mode CTA ambient shadows with the CTA's own hue (`18–24%` alpha).
9. **Grouping**. Hide decorative borders to check alignment, proximity and reading order. Restore boundaries that identify controls or separate similar groups.
10. **Touch-Safe Progressive Chrome**: Keep secondary row controls `opacity: 0; pointer-events: none` (preserving width) until `:hover`/`:focus-within`, and pin `opacity: 1; pointer-events: auto` under `@media (hover: none), (pointer: coarse)`.

### Compare possible treatments and failure modes

| # | Possible treatment | Reject (Dribbblisation Trap) |
| :-: | :--- | :--- |
| 1 | `60–80%` clean focal staging + `1px` ring | Tilted 3D floating mockups with tiny unreadable UI |
| 2 | Tinted OKLCH surface ladder + `1px` top specular lip | Neon glow meshes & stacked double `backdrop-filter` glass |
| 3 | Role-based accents and high-contrast text | Low-contrast pale gray copy (`#A3A3A3` on `#FFF`, `<4.5:1`) |
| 4 | `±1px` optical nudges, `cap` icons, concentric radii | Pixel-locked fixed `height` clipping `+35%` copy / `1.35×` zoom |
| 5 | `subgrid` alignment + `2–4` shared guide rails | 1-word happy-path dummy labels hiding real wrapping |
| 6 | Tight display × wide eyebrow × `tabular-nums` mono | `9–11px` micro-text or hairline `100–200` weights |
| 7 | Tactile zero-shift hover, springs, `:focus-visible` | Dead-end static cards lacking hover/empty/loading/error states |
| 8 | Progressive row chrome pinned on touch devices | Hover-only critical actions or `<44pt` safe-area collisions |

---

## 6. Three-Archetype Data Table Spectrum (`templates/ue-spec/tables-3-archetypes.css`)

Choose the table variant matching the surface and data density (`data-table-variant`):

| Variant | Best Fit & Col Budget | Visual Grammar & Interaction Rules |
| :--- | :--- | :--- |
| **`editorial-open`** *(Claude booktabs / chat & doc summary)* | **2–3 cols** inside chat prose, docs, or status recaps | **Chromeless**: NO outer bordered card, NO `<th>` background fill, NO vertical borders, NO zebra striping, NO bottom border on the last row. Flush-left with surrounding prose (`padding-inline-start: 0`), `0.5px`/`1px` hairline row dividers, `16–24px` column gutter, `text-align: left` + `vertical-align: top` natural wrapping, `12–16px` vertical row padding, bold-only header (`font-weight: 600`). Exempt from enterprise sticky/numeric-right probes. |
| **`saas-operational`** *(Stripe / Linear / Carbon)* | **4–8 cols** desktop (`4–6` laptop, `<=3` mobile via 2-line primary cell) | **Strict Alignment Law**: `<th> === <td>`; text/nominal IDs/status left, quantitative metrics/fixed dates right + `tabular-nums lining-nums` (`24px` opposing buffer, left-side sort chevron on numeric `<th>`); true minus `−` (`U+2212`), `0.85em` muted units, 3-tier Null (`—` `opacity: 0.55`) / Zero (muted) / Active Value; horizontal `1px` hairlines ONLY (no zebra striping); `7px` status dots + shared-Y sparklines; 3 densities (`compact 36px` / `default 44px` / `comfortable 60px` 2-line only); 4-layer sticky Z-index (`Toolbar/Bulk 40 > Corner 30 > Head/Foot 20 > Sticky Col 10 > Body 0`), mandatory `border-collapse: separate` + 100% opaque `color-mix()` sticky hover/selected fills + zero-JS `local/scroll` & `animation-timeline: scroll()` shadows; `<640px` 3 modes (Mode A Sticky-Col `<=42cqw`, Mode B Card Stack, Mode C HIG Master-Detail List). |
| **`editable-grid`** *(Airtable / spreadsheet)* | **8+ cols** batch inline editing | Compact `32–36px` rows, subtle vertical cell borders permitted for edit boundaries, `2px` active cell focus ring, `Enter`/`Tab`/`Esc` loop, floating validation popover below cell (zero row-height jump). |

**Machine-Checkable Table Guardrails (`tableGuardrails` in `ue-spec.json` & `design_probe`)**:
- `TABLE-01` (`TABLE-ALIGN-01`, P1): `<th>` alignment matches `<td>`; `>=70%` numeric columns right-aligned.
- `TABLE-02` (`TABLE-TABULAR-01`, P1): Operational numeric/date/ID columns & counters use `tabular-nums`.
- `TABLE-03` (`TABLE-ZEBRA-01`, P2): Forbid combining zebra striping with vertical cell borders on non-spreadsheet tables.
- `TABLE-04` (`TABLE-STICKY-01`, P0): Sticky `th`/`td` require opaque background (`alpha === 1`), `border-collapse: separate`, and strict Z-order (`corner > thead > stickyCol > 0`).
- `TABLE-05` (`TABLE-TOUCH-01`, P0): Touch/narrow targets `>=44px` (`48px` Android) and zero `opacity: 0` hover-only row actions.
- `TABLE-06` (`TABLE-SCROLL-01`, P0): Horizontal overflow isolated inside `.tbl-scroll` (never page body); mobile sticky col `<=45%` width.
- `TABLE-07` (`TABLE-DENSITY-01`, P2): Row height matches declared density tier (`30–38` / `42–50` / `54–68px`) with zero single-line clipping.
- `TABLE-08` (`TABLE-EMPTY-01`, P1): Empty `<tbody>` renders `[data-role="table-empty"]` with explicit CTA (`Reset`/`Clear` when filtered).
- `TABLE-OPEN-01` (P1): `data-table-variant="editorial-open"` enforces transparent `<th>` background, zero vertical borders, zero bordered card wrapper, `vertical-align: top`, and no bottom border on the last row.

---

## 7. Multi-Surface Editorial & Workspace Patterns (3 Aesthetic Packs)

1. **Mobile Stationery × Liquid Glass (`aesthetics/editorial-paper`)**: Warm-paper canvas (`#FAF9F5`) + warm-stone sidebar (`#F0EFEA`); strictly separate **Inset Grouped `#FFFFFF` cards** (text-aligned inset hairlines for quick-switch lists) from **Chromeless open lists** (zero borders/dividers for creation & task flows); use **Middle Truncation** for long filenames (`Quarterly-Report…2026.pdf`), rounded tree connectors (`└` / `╰`) hanging live micro-thumbnail doc cards, **Dashed-Border Quiet Box** (`1px dashed`, transparent fill) empty states, and `editorial-open` borderless tables.
2. **Zero-Decoration Native Editorial Workbench (`aesthetics/minimal-workbench`)**: 95/5 5-level neutral gray ladder (`#FFFFFF` canvas → `#F7F7F7` artifact card → `#F2F2F2` user bubble → `#ECEAEB` sidebar → `#D4D2D3` active rail item + dark equivalents), `49px` top bar + `19.8%` fixed left rail + adaptive right pane (`17.8% ↔ 28.5%`), locked reading measure `~750px` (`38–42` CJK chars) with centered `~860px` bottom input capsule, unboxed AI prose, collapsed `#595959` single-line tool traces, and `editorial-open` tables.
3. **Warm Async Channel Workspace (`aesthetics/warm-async-workspace`)**: Fixed `17.4%` slim channel rail driving 3 layout morphs — Channel Chat (`17.4 | 51.7 | 30.9`), Master-Detail Task Inbox (`17.4 | 26.6 | 56.0`), and Creation Gallery (`17.4 | 82.5` with `#FDF5E0` cream hero + 4-col thumbnail grid) — paired with `#F3F3F3` sequential short bubbles, stacked-paper artifact cards, contextual pastel accent tinting (`#F2D0DE` / `#DBC8D2` / `#F9D8C9` + dark equivalents), terracotta wavy dividers, and vertical step timelines.
