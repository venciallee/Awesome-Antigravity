---
name: design-mobile-ue
description: >-
  Design high-fidelity mobile UE screens, multi-screen user flows, and clickable
  native-feeling prototypes for iOS (HIG / Liquid Glass), Android (Material 3
  Expressive), and WeChat/Alipay MiniPrograms inside AGY Design. Use
  when designing phone or tablet screens, mobile tab bars, navigation bars,
  bottom sheets, onboarding/checkout flows, or mobile micro-interactions. Do NOT
  use for desktop web pages (use design-web-proto), slide decks (use
  design-deck-doc), or codebase token extraction (use design-system-sync).
---

# Mobile UE Design Workflow

Build authentic, platform-idiomatic mobile UE screens that feel like real native apps—never shrunken desktop websites placed inside a phone bezel.

## 1. Bind Platform Pack & Starter Frame First

Always call `design_list_packs` and activate the matching platform pack in `.design/canvas.json` (`activePacks`) so live tokens, guidance, and `rules.json` checks govern the session:

| Target Platform | Active Pack ID | Starter Web Component | Canonical Viewport |
|---|---|---|---|
| **iOS (modern / iOS 26)** | `apple-ios@26-liquid-glass` (extends `apple-ios-base`) | `<ag-ios-frame device="iphone-16">` | `393×852` (or `440×956` Pro Max) |
| **iOS (classic / timeless)** | `apple-ios-base` | `<ag-ios-frame device="iphone-16">` | `393×852` |
| **Android (Material 3)** | `android-m3@expressive` | `<ag-android-frame device="pixel-9">` | `412×915` Compact / `840×1180` Expanded |
| **WeChat / Alipay MiniProgram** | `miniprogram@wechat` | `<ag-miniprogram-frame device="ios-390">` | `375×812` or `390×844` (`750rpx` scale) |

Read the active pack's `packs/<id>/guidance.md` for current era rules before authoring boards.

## 2. Multi-Screen Flow Architecture

1. **4-Layer Modular Mobile Architecture (One Screen = One Pure View)**:
   - **Layer 1 (Tokens)**: bind all colors, typography, spacing, radii, and motion to `var(--*)` from `.design/tokens.css` + `ue-spec.json`.
   - **Layer 2 (Reusable Pure Components)**: extract repeated nav bars, tab bars, list cells, and cards into `.design/components/<name>.html` + `<name>.css` via `design_upsert_component` / `<ag-part>`.
   - **Layer 3 (Pure Declarative Screen Views)**: store each screen in `.design/boards/<screen-id>.html` (`<= 500` lines) + optional `boards/<screen-id>.css`, wrapped in its `<ag-*-frame>` starter with `appearance="light|dark"` (mirrored to `[data-surface-mode]`). **Never embed inline `<script>` or `onclick=`/`oninput=`/`onchange=`/`onsubmit=` handlers** inside screen HTML — declare interactive hooks with `data-action="..."` and stable `data-ue-id="..."` (`ARCH-UI-LOGIC-01`).
   - **Layer 4 (Separated Logic & Flows)**: place interactive state/gesture/sheet controllers in `.design/logic/<screen-id>.js` (`design_upsert_board({ ..., logicJs })`) and screen transitions in `.design/flows/*.edges.json`.
2. **Complete State Coverage**: For core flows (onboarding, search, detail, checkout), model realistic happy-path plus key edge states (`empty`, `loading`, `error`, `sheet/modal`) either as sibling boards or interactive toggles.
3. **Flow Wiring**: Annotate interactive hotspots with `data-flow-to="<target-board-id>"`, `data-flow-trigger="tap|swipe|submit"`, and declare corresponding `FlowEdge` objects (with `branches[]` for conditional paths like authenticated vs guest) in `.design/canvas.json`.
4. **Hard Mobile Guardrails**:
   - Respect `--safe-top` / `--safe-bottom` (`--ag-safe-*`) and exclusion rects (`getExclusionRects()`).
   - Enforce `>= 44×44pt` touch targets on iOS/MiniProgram and `>= 48×48dp` on Android.
   - Start from Mobile Archetypes #1–#4 in `templates/ue-spec/layout-archetypes-12.json` (Inset Grouped, Floating Glass Dock, Hero + 2-Col Glance + 80% Peek Shelf, Sheet Detent `scale(0.94)`) and obey `layoutAndTypographyGuardrails` (nested bordered cards `<= 1`, `<= 1` badge and `<= 4` data points per list row, `30–40%` negative space). For stationery/editorial mobile flows (`aesthetics/editorial-paper`), separate Inset Grouped `#FFFFFF` switch lists from chromeless open task lists, use **Middle Truncation** on long filenames, `└/╰` tree connectors for nested doc thumbnails, **Dashed Quiet Box** empty states, and `editorial-open` borderless tables (`templates/ue-spec/tables-3-archetypes.css`).
   - **Optical Rail Alignment (`HIER-AXIS-01`) & Full-Viewport Density (`HIER-HOLLOW-01`)**: Keep one consistent horizontal card padding token (e.g. `16px`) across all vertically stacked cards and list rows so inner text and trailing values share a single vertical optical rail (`<= 3.5px` drift). Never leave `400px+` dead blank white voids on the lower half of a mobile screen — populate screens with authentic domain modules (summary metrics, quick actions, live status/chart, grouped activity).
   - **Authentic Native Navigation Bars (Never Fake `"Back"` Pills)**: On iOS detail screens, use an authentic `< ParentTitle` chevron back button (or circular Liquid Glass chevron button in iOS 26) flush to the navigation rail; on Android M3 detail screens, use a `48×48dp` `←` leading icon TopAppBar with aligned title/actions. Never render generic grey rounded pill buttons labeled `"Back"`.
   - **Linear / Apple Mobile Restraint Laws (`CRAFT-CTA-SPAM-01` & `OVL-BOTTOM-BAR-01`)**:
     - **Clean, Elevated Color Restraint**: Let refined neutral surface steps (matte obsidian/graphite in dark mode; warm paper/alabaster in light mode) + `0.5px` hairlines carry ~95% of the screen. For minimalist or Linear/Apple-inspired apps, guide primary actions toward crisp monochrome contrast (white-on-obsidian / charcoal-on-paper) or one calm, domain-grounded accent (`<= 5%` area) rather than reflexive saturated indigo/purple fills.
     - **At Most 1 Solid Accent CTA Per Screen**: Never repeat heavy solid buttons inside every list card (no OA-approval button walls). Inside inbox/feed lists, use chromeless `0.5px` hairline rows, crisp status glyphs, quiet inline text actions, or tap-to-detail / swipe gestures.
     - **Zero Box-in-Box Nesting**: Never stack 4–5 concentric rounded shells (`header → status banner card → segmented pill → bordered card → icon square + dual buttons`) inside a `393px` phone width. Keep `<= 2` surface elevation tiers per screen and let negative space + typography create hierarchy.
     - **Floating Bottom Chrome Clearance (`OVL-BOTTOM-BAR-01`)**: Always add `padding-bottom >= dockHeight + safeBottom + 24px` to the scroll container AND verify above-the-fold layout so neither floating Liquid Glass tab bars NOR floating chat composers ever clip or graze underlying cards or buttons.
     - **Tactile Micro-Craft & Materiality (Never Flat Wireframe Divs)**:
       - Use authentic iOS proportions and pack primitives (`.ag-ios-switch` `51×31px` with realistic elevated knob shadow & `44pt` hit area, `.ag-ios-segmented` recessed track, `.ag-tactile-btn` `48px` with specular top rim & active `scale(0.97)` spring press, `.ag-surface-specular` subtle top rim + contact shadow, `.ag-stagger-in` / `.ag-live-pulse` micro-motion).
       - Craft **layered focal visuals** (soft radial ambient orbs, fine concentric monograms, crisp data rings/sparklines, or `<ag-image-slot>`) instead of crude 2-path SVG smiley placeholders.
       - Keep **clear typographic scale drama** (`30–34px` Large Title with `-0.02em` tracking vs `15–16px` body vs `12–13px` tabular meta) and **never pack 3-column Chinese tables into a `393px` screen** if cells wrap single orphan characters — use 2-column comparison rows or compact key-value pairs instead.
     - **Authentic Mobile Idioms & Unified Language**: Never place desktop keyboard symbols (`⌘`) in iOS top navbars; keep copy cleanly unified in the user's language (never mix Chinese titles with raw English micro-labels like `3 ITEMS`, `CHIEF OF STAFF`, or fake Jira issue IDs unless explicitly requested). Normalize obvious user IME typos by context (e.g. `感激感` → `高级感`).
   - Apply Latin-first CJK typography (`templates/ue-spec/typography-scales-cjk.css`, `balanced-1200` scale, `:lang(zh)` `1.72` leading, `<= 600` small-text weight, `1.35×` Dynamic Type `min-height` resilience). For mobile data tables (`<640px`), degrade cleanly to sticky-first-col scroll (`<=42cqw`), structured cards, or HIG master-detail lists—never hover-only actions.
   - Never use desktop top navbars, hover-only tooltips, `< 12px` micro-copy, or full-bleed web footers.

## 3. On-Demand Platform References

Load only the platform playbook matching the user's target:
- iOS Human Interface Guidelines geometry & navigation: [ios-hig.md](./references/ios-hig.md)
- Apple Design Philosophy, Liquid Glass & Concentricity craft: [apple-hig-craft.md](./references/apple-hig-craft.md)
- Android Material Design 3 & M3 Expressive: [android-m3.md](./references/android-m3.md)
- WeChat / Alipay MiniProgram Capsule & `rpx` rules: [miniprogram.md](./references/miniprogram.md)
- Layout grids, Dribbble craft levers, 3-archetype tables, CJK+Latin typography & guardrails: [layout-grids-typography.md](../design-web-proto/references/layout-grids-typography.md)

Always run `design_probe` with the active platform pack before handing off.
