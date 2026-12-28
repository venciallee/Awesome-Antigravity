---
name: design
description: >-
  Open the AGY Design interactive canvas in the side pane immediately and draft
  or iterate on UI/UX artboards alongside chat. Use /design banana for
  image-first concept comparison, selection and editable reconstruction.
---

# `/design` — Instant Side-Pane Canvas Entrypoint

Use this skill whenever the user invokes `/design` (with or without a prompt).

## 1. Mandatory First Tool Call (Zero Chit-Chat)

- **ALWAYS call `design_open_canvas` as your VERY FIRST tool call** — even if the user sent `/design` with no extra text — so Antigravity immediately opens the Design Studio canvas in the right `aux_pane`.
- Do not ask clarifying questions or write prose before calling `design_open_canvas`.

## 2. Branch on User Brief

**Banana Design takes precedence over the ordinary brief below.** After opening the canvas, route an exact first argument `banana` (case-insensitive, including Studio's `/design banana` messages) and explicit follow-ups on Banana concepts to [Banana Design](./references/banana-design.md). Keep the active project binding. Compare images and wait for a choice before building editable UI. A bare `/design banana` asks for a brief. Ordinary `/design`, including descriptions that merely mention bananas, keeps the normal workflow.

- **No brief provided (`/design` alone)**:
  - Reply in **1 short sentence** inviting the user to pick a starter artboard (`Desktop`, `Phone`, `Slide 16:9`, or `Doc`) on the right canvas or describe what they want designed here in chat.
- **Brief provided (`/design <request>`)**:
  0. **Active Project Binding**:
     - If the user attached a `Project:` context pill or has an active project bound from Design Studio (returned in `design_open_canvas`), reuse that project's `workspaceRoot` for all board, token, and export calls instead of inventing ad-hoc scratch paths.
     - When the user asks to start a brand-new named project, call `design_create_project` first so it is created, registered, and bound cleanly.
  1. **Scenario → Style DNA Routing (Prevent One-Style-Fits-All)**: Match aesthetic pack, palette mood, typography scale, and density to the user's actual domain and intent rather than defaulting to one dark/gray template:
     - **Pro Tools / Developer API / Payment Infra / Cloud Console / Keyboard Workbench** → `minimal-workbench` or `swiss-technical`, crisp geometric sans, monochrome high-contrast primary actions, `0.5px` hairlines, `pro-1125` or `balanced-1200` scale. **NEVER** mount `editorial-paper` warm-beige serif styling onto Developer APIs, Payment Infra, or Cloud/Compute consoles.
     - **Writing / Knowledge / Notes / Personal Companion / Monographs** → `editorial-paper` or `warm-async-workspace`, warm paper `#FAF9F5`, chromeless open lists, `editorial-1250` scale (strictly limited to reading/writing/docs — never Dev APIs, Ops Paywalls, or Game UI).
     - **Wellness / Fitness / Outdoor / Travel / Mindful Lifestyle** → `organic-lifestyle`, soft linen/pine surfaces, atmospheric `<ag-image-slot>` hero, `18–24px` organic radii, `>= 36%` breathing space.
     - **Boutique Commerce / Brand Flagship / Black-Gold Membership / Hardware Showcase** → `luxury-commerce`, gallery alabaster/obsidian stage, pure monochrome or brushed champagne specular craft, `>= 2.5×` display drama, zero promo clutter or prompt-leakage tabs.
     - **Learning / Social / Music / Creator / Referral & Campaign Ops** → `expressive-consumer` (or `dribbble-craft`), bold domain-rooted hero color moments, disciplined 2026 Neo-Brutalism (1 focal offset shadow, `>= 25%` breathing room, zero 2018 coupon-wall stacking), value-first paywalls (zero empty pre-CTA voids), tactile `>= 44pt` pills, dual-channel icon+label clarity.
     - **Finance / Trading / Telemetry / Dense Data Ops** → `swiss-technical`, crisp grid lines, right-aligned `tabular-nums` + `white-space: nowrap`, `>= 12px` floor, disciplined two-tone semantic telemetry.
     - **Game UI / RPG / Battle Pass / Cozy Sim / Tactical HUD** → `game-ui` (4 art directions: Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, Sci-Fi Tactical HUD; **NEVER** mount `editorial-paper` or generic utility chrome onto Game UI; ALWAYS route game characters, RPG items & cozy sprites through `image-generator` into `.design/assets/`, never crude wireframe SVGs or `>= 3×` duplicated item sprites).
     - **Reference-Driven**: When the user shares a screenshot or brand reference, extract its surface temperature, contrast ladder, radii, and type rhythm directly into `customSpec` instead of forcing a stock pack.
     - **Multi-Direction Exploration When Style Is Open**: When the user describes a product scenario without naming an aesthetic direction, offer or draft **2–3 genuinely divergent hero exploration boards** (e.g., contrasting materiality, color temperature, and layout rhythm — promoted via `design_promote_exploration` once chosen) before locking `ue-spec.json` and authoring the full flow.
  2. Ground tokens quickly: call `design_index_system` if the workspace has source code and `.design/tokens.css` does not yet exist, or `design_init_spec_from_template` when starting a net-new project without `.design/ue-spec.json`.
     - **Clean, Refined Color Guidance**: Aim for quiet, timeless color hierarchy rather than rigid color bans — let nuanced neutral surfaces (warm paper/alabaster in light mode; matte obsidian/graphite in dark mode) + `0.5px` hairlines carry ~95% of the canvas. For minimalist, pro, or Linear/Apple-inspired products, prefer **high-contrast monochrome primary actions** (crisp white on dark obsidian or deep charcoal on light paper) or a single restrained, domain-authentic accent (`<= 5%` surface area) instead of defaulting reflexively to loud saturated indigo/purple buttons. Reserve semantic hues strictly for small status indicators and real alerts.
  3. **Craft-First Scope (3–4 Flagship Screens Before Extra Docs)**: On a first `/design <request>` pass, spend your budget crafting **3–4 jewel-box, deeply detailed interactive product screens** instead of diluting quality across 7–8 boards. Present the compact P9 Design RFC (North Star, Non-Goals, 2–3 directions + tradeoff) concisely in chat, and only author separate `01-design-rfc` or `06-lifecycle-states` documentation boards when the user asks for specs/RFC/lifecycle systems or after the core screens are visually approved.
  4. **5-Dimension High-Craft Bar (Never Ship Flat Wireframe Divs)**:
     - **质感 (Materiality & Lighting)**: Give elevated surfaces subtle depth — top `0.5px` specular rim (`inset 0 0.5px 0 rgba(255,255,255,...)`), subtle vertical surface sheen in dark mode, warm contact shadows in light mode (`.ag-surface-specular`), and recessed tracks (`inset 0 1px 2px ...`) on toggles/segmented controls.
     - **颜色 (Tonal Nuance)**: Let stepped neutrals + hairline separators carry ~95% of pixels; use nuanced warm/cool neutral ladders and at most 1 quiet domain-grounded accent (`<= 5%` area) with optical contrast rather than flat raw hex blocks.
     - **字体间距 (Optical Type Drama & CJK Balance)**: Enforce unmistakable display-to-body contrast (`30–34px` bold/serif Large Title with tight `-0.02em` tracking vs `15–16px` body vs `12–13px` tabular metadata); never let `h1` collapse near body size, and avoid 3-column mobile tables that wrap single CJK widow characters (`文`/`板`/`令`).
     - **动画 (Spring Physics, Honest Copy & Living Presence)**: Bind tactile press feedback (`:active { transform: scale(0.96–0.97); }`), spring transitions (`cubic-bezier(0.22, 1, 0.36, 1)` / `--spring-snappy`), staggered `.ag-stagger-in` entry, and subtle `.ag-live-pulse` presence cues (with `prefers-reduced-motion` fallback). Keep motion copy strictly honest — **never** promise entrance animations or `360°` spin (`入场动画`, `360° 旋览`, `live animation`) unless real `@keyframes`, `<video>`, `<ag-motion-stage>`, or `<ag-three-stage>` is built.
     - **触感与细节 (Native Tactile Controls & Bespoke Focal Marks)**: Use native-proportioned controls (`.ag-ios-switch`, `.ag-ios-segmented`, `.ag-tactile-btn`, `.ag-ios-tabbar-pill`, `.ag-ios-composer-pill`) — never oversized chunky switches, clunky 100%-width flat brick buttons, or crude 2-line SVG smiley placeholders (craft layered ambient gradient orbs, fine concentric marks, or real data micro-visuals instead).
     - **2025–2026 IA、防重复与零泄露硬门禁**:
       - *Web Marketing Title Bar*: Left = Brand ONLY (no version pills beside logo); Mid = `3–5` clean links (no floating colored active underline on home nav); Right = quiet `Sign in` + 1 solid Primary CTA (no fake SLA green dots or duplicate Docs buttons).
       - *Focal Integrity & Zero Duplication*: Cap above-the-fold competing CTAs `<= 2`, never let a huge black code slab overpower a thin H1, never echo the same KPI/version/SLA/promo copy `2–3×` or plot identical 7-day data twice, keep hero totals arithmetically consistent with visible rows, and set `white-space: nowrap` on every short KPI numeral/delta (`TYPE-KPI-WRAP-01`).
       - *Zero Meta/Prompt Leakage & Native Chrome*: Never print internal jargon (`状态编码:`, `Style-Agnostic Scaffold`), viewport dimensions (`1440×900`), prompt-leak tabs (`材质`), or `>= 3×` duplicated item sprites (`COPY-META-LEAK-01`, `ASSET-DUP-01`); always preserve `<ag-miniprogram-frame>` `87×32px` Capsule and `>= 16px` side / `>= 28–34px` bottom margins on floating mobile docks (`IOS-DOCK-MARGIN-01`).
  5. Follow the **4-Layer Modular Generated-Code Standard**:
     - **Layer 1 (Tokens)**: bind styles to `var(--*)` from `.design/tokens.css` + `ue-spec.json`.
     - **Layer 2 (Components)**: extract repeated pure UI chrome into `.design/components/<name>.html` + `<name>.css` via `design_upsert_component` / `<ag-part>`.
     - **Layer 3 (Pure Views)**: author `.design/boards/<id>.html` (`<= 500` lines) + optional `boards/<id>.css` via `design_upsert_board` with **zero inline `<script>` and zero `onclick=`/`oninput=`/`onchange=`/`onsubmit=` handlers** — wire interactions declaratively via `data-action="..."` and `data-ue-id="..."`.
     - **Layer 4 (Separated Logic & Flows)**: place interactive state/event controllers in `.design/logic/<id>.js` (`design_upsert_board({ ..., logicJs })`) and **always persist screen transitions in `.design/flows/*.edges.json`** for multi-screen flows.
  6. **Verify, Re-Probe & Handoff**:
     - Run `design_probe` before finishing to clear all `P0` and `P1` defects (`OVL-BOTTOM-BAR-01`, `TYPE-COLLAPSE-01`, `TYPE-KPI-WRAP-01`, `IOS-DOCK-MARGIN-01`, `HIER-SPACE-01`, `ARCH-UI-LOGIC-01`, `TASTE-CARDSOUP-01`, `TASTE-COLOR-MUD-01`, `ASSET-GAME-01`, `ASSET-DUP-01`, `FLOW-MOTION-01`, `COPY-META-LEAK-01`), and delegate visual craft review to `design-verifier` (fast-path per-deliverable taste gate inspecting 2x Retina `shots/<id>.png`, **never** full offline eval suites).
     - **Mandatory Fallback When `design-verifier` Is Unavailable**: inspect EVERY individual 2x Retina screen PNG under `.design/.eval/shots/<id>.png` at `MediaResolution: "high"` yourself (never rely only on the contact sheet) and **NEVER rationalize away visible flaws** (clipped buttons, overlapping composers, card-soup, muddy dark palettes, dark-IDE theme inversion, tiny collapsed titles, clunky switches, or widow-wrapped CJK tables) — fix them before handing off.
     - **Mandatory Final Re-Probe & Live Canvas Refresh**: After ANY edit from `design-verifier` or fallback review, ALWAYS run a final `design_probe` re-check, ALWAYS re-call `design_open_canvas` at handoff so the final artboards refresh in `aux_pane`, and link **`.design/previews/<id>.html`** (and 2x **`.design/.eval/shots/<id>.png`**) in chat — **NEVER** link bare `.design/boards/<id>.html` fragments.

## 3. P9 Design RFC & Divergent Strategy Gate (Complex Greenfield Briefs)

- **Fast-Path Skip**: Skip this gate for bare `/design`, single-component tweaks, copy/token edits, or surgical `design_patch_board` fixes so fast paths stay instant.
- **Compact Design RFC (Chat-First by Default)**: For complex net-new products or multi-screen flows, frame a concise **Design RFC** (in chat by default, or as a `data-doc-type="design-rfc"` board when the user explicitly requests written strategy docs) declaring:
  - **North Star Metric** (`data-rfc-section="north-star"`): the primary user or business outcome to optimize.
  - **Explicit Non-Goals** (`data-rfc-section="non-goals"`): what is deliberately out of scope to preserve craft focus.
  - **2–3 Divergent Directions** (`data-rfc-option="A|B|C"`): genuinely distinct interaction and flow paradigms (e.g., Linear keyboard-first speed rail vs. Notion calm progressive canvas vs. Airbnb dual-viewport trust funnel) paired with an explicit **Tradeoff Matrix** (primary win vs. accepted cost) so the user decides strategy before pixel execution.
- **5-State Lifecycle & Flow Continuity Default**:
  - Core product flows must cover all 5 states (`data-flow-contract="5-state"` when authoring a lifecycle board): `Ideal` (`data-state="ideal"`), `Actionable Empty` (`data-state="empty"`, plain-language explanation + primary CTA), `Calibrating` (`data-state="calibrating"`, explicit warm-up/unlock prerequisite), `Loading Skeleton` (`data-state="loading"`, layout-preserving), and `Recoverable Error` (`data-state="error"`, plain-language cause + retry CTA).
  - Preserve user context on high-frequency flows using inline actions, Side Peek drawers, or non-blocking undo toasts rather than jarring full-page resets.
- **Fast-Path Taste Verification**: Delegate visual craft, originality, and flow-dignity checks to `design-verifier` on changed/new boards only (per-deliverable taste gate; never run full offline eval suites inside a live design session).
