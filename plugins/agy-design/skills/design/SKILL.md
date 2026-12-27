---
name: design
description: >-
  Open the AGY Design interactive canvas in the side pane immediately and draft
  or iterate on UI/UX artboards alongside chat.
---

# `/design` — Instant Side-Pane Canvas Entrypoint

Use this skill whenever the user invokes `/design` (with or without a prompt).

## 1. Mandatory First Tool Call (Zero Chit-Chat)

- **ALWAYS call `design_open_canvas` as your VERY FIRST tool call** — even if the user sent `/design` with no extra text — so Antigravity immediately opens the Design Studio canvas in the right `aux_pane`.
- Do not ask clarifying questions or write prose before calling `design_open_canvas`.

## 2. Branch on User Brief

- **No brief provided (`/design` alone)**:
  - Reply in **1 short sentence** inviting the user to pick a starter artboard (`Desktop`, `Phone`, `Slide 16:9`, or `Doc`) on the right canvas or describe what they want designed here in chat.
- **Brief provided (`/design <request>`)**:
  1. **Scenario → Style DNA Routing (Prevent One-Style-Fits-All)**: Match aesthetic pack, palette mood, typography scale, and density to the user's actual domain and intent rather than defaulting to one dark/gray template:
     - **Pro Tools / Developer / Agent / Keyboard Workbench** → `minimal-workbench` (or `swiss-technical`), monochrome high-contrast primary actions, `0.5px` hairlines, `pro-1125` or `balanced-1200` scale.
     - **Writing / Knowledge / Notes / Personal Companion** → `editorial-paper` or `warm-async-workspace`, warm paper `#FAF9F5`, chromeless open lists, `editorial-1250` scale.
     - **Wellness / Fitness / Outdoor / Travel / Mindful Lifestyle** → `organic-lifestyle`, soft linen/pine surfaces, atmospheric `<ag-image-slot>` hero, `18–24px` organic radii, `>= 36%` breathing space.
     - **Boutique Commerce / Brand Flagship / Hardware Showcase** → `luxury-commerce`, gallery alabaster/obsidian stage, pure monochrome primary CTAs, `>= 2.5×` display drama, zero promo sticker clutter.
     - **Learning / Social / Music / Creator / Playful Consumer** → `expressive-consumer` (or `dribbble-craft`), bold domain-rooted hero color moments, tactile `>= 44pt` pills, dual-channel icon+label clarity.
     - **Finance / Trading / Telemetry / Dense Data Ops** → `swiss-technical`, crisp grid lines, right-aligned `tabular-nums`, disciplined two-tone semantic telemetry.
     - **Reference-Driven**: When the user shares a screenshot or brand reference, extract its surface temperature, contrast ladder, radii, and type rhythm directly into `customSpec` instead of forcing a stock pack.
     - **Multi-Direction Exploration When Style Is Open**: When the user describes a product scenario without naming an aesthetic direction, offer or draft **2–3 genuinely divergent hero exploration boards** (e.g., contrasting materiality, color temperature, and layout rhythm — promoted via `design_promote_exploration` once chosen) before locking `ue-spec.json` and authoring the full flow.
  2. Ground tokens quickly: call `design_index_system` if the workspace has source code and `.design/tokens.css` does not yet exist, or `design_init_spec_from_template` when starting a net-new project without `.design/ue-spec.json`.
     - **Clean, Refined Color Guidance**: Aim for quiet, timeless color hierarchy rather than rigid color bans — let nuanced neutral surfaces (warm paper/alabaster in light mode; matte obsidian/graphite in dark mode) + `0.5px` hairlines carry ~95% of the canvas. For minimalist, pro, or Linear/Apple-inspired products, prefer **high-contrast monochrome primary actions** (crisp white on dark obsidian or deep charcoal on light paper) or a single restrained, domain-authentic accent (`<= 5%` surface area) instead of defaulting reflexively to loud saturated indigo/purple buttons. Reserve semantic hues strictly for small status indicators and real alerts.
  3. Apply the **P9 Design RFC & Divergent Strategy Gate** below for complex greenfield product briefs (skip for single-component tweaks or surgical fixes).
  4. Follow the **4-Layer Modular Generated-Code Standard**:
     - **Layer 1 (Tokens)**: bind styles to `var(--*)` from `.design/tokens.css` + `ue-spec.json`.
     - **Layer 2 (Components)**: extract repeated pure UI chrome into `.design/components/<name>.html` + `<name>.css` via `design_upsert_component` / `<ag-part>`.
     - **Layer 3 (Pure Views)**: author `.design/boards/<id>.html` (`<= 500` lines) + optional `boards/<id>.css` via `design_upsert_board` with **zero inline `<script>` and zero `onclick=`/`oninput=`/`onchange=`/`onsubmit=` handlers** — wire interactions declaratively via `data-action="..."` and `data-ue-id="..."`.
     - **Layer 4 (Separated Logic & Flows)**: place interactive state/event controllers in `.design/logic/<id>.js` (`design_upsert_board({ ..., logicJs })`) and screen transitions in `.design/flows/*.edges.json`.
  5. Apply the **5-State Lifecycle & Flow Continuity Default** on core product flows, bind appropriate platform/aesthetic packs (`design_list_packs`), and route to `design-mobile-ue`, `design-web-proto`, `design-deck-doc`, or `design-motion-3d` references as needed.
  6. Refresh `design_open_canvas` so the live artboards appear immediately in `aux_pane`, run `design_probe` before finishing to clear any `P0` defects and `ARCH-UI-LOGIC-01` / `P9-RFC-01` / `FLOW-*` violations, and delegate visual craft/taste review on new or multi-screen deliverables to `design-verifier` (fast-path per-deliverable taste gate, **never** full offline eval suites).

## 3. P9 Design RFC & Divergent Strategy Gate (Complex Greenfield Briefs)

- **Fast-Path Skip**: Skip this gate for bare `/design`, single-component tweaks, copy/token edits, or surgical `design_patch_board` fixes so fast paths stay instant.
- **Compact Design RFC (Before Full Hi-Fi Multi-Screen Execution)**: For complex net-new products or multi-screen flows, frame a concise **Design RFC** (as a `data-doc-type="design-rfc"` board or brief alignment block) declaring:
  - **North Star Metric** (`data-rfc-section="north-star"`): the primary user or business outcome to optimize.
  - **Explicit Non-Goals** (`data-rfc-section="non-goals"`): what is deliberately out of scope to preserve craft focus.
  - **2–3 Divergent Directions** (`data-rfc-option="A|B|C"`): genuinely distinct interaction and flow paradigms (e.g., Linear keyboard-first speed rail vs. Notion calm progressive canvas vs. Airbnb dual-viewport trust funnel) paired with an explicit **Tradeoff Matrix** (primary win vs. accepted cost) so the user decides strategy before pixel execution.
- **5-State Lifecycle & Flow Continuity Default**:
  - Core product flows must cover all 5 states (`data-flow-contract="5-state"` when authoring a lifecycle board): `Ideal` (`data-state="ideal"`), `Actionable Empty` (`data-state="empty"`, plain-language explanation + primary CTA), `Calibrating` (`data-state="calibrating"`, explicit warm-up/unlock prerequisite), `Loading Skeleton` (`data-state="loading"`, layout-preserving), and `Recoverable Error` (`data-state="error"`, plain-language cause + retry CTA).
  - Preserve user context on high-frequency flows using inline actions, Side Peek drawers, or non-blocking undo toasts rather than jarring full-page resets.
- **Fast-Path Taste Verification**: Delegate visual craft, originality, and flow-dignity checks to `design-verifier` on changed/new boards only (per-deliverable taste gate; never run full offline eval suites inside a live design session).
