---
name: design-studio
description: >-
  Orchestrate multi-board UI/UX design sessions in AGY Design: clarify
  ambiguous briefs, select active Design Packs, explore parallel visual options,
  open and iterate on the live MCP App canvas, and coordinate verification.
  Use at the start of any open-ended design request, multi-option exploration,
  or canvas workflow. Do NOT use solely for token extraction (use
  design-system-sync) or file export (use design-export-handoff).
---

# Design Studio Orchestration

Use this skill to bootstrap and run any end-to-end design session inside `<workspace>/.design/`.

## Core Session Flow

For Studio's **Banana Design** request (`/design banana`) or a follow-up selecting, revising or combining its concepts, follow [Banana Design](../design/references/banana-design.md) after opening the canvas. Pause after comparison and resume normal editable authoring on selection.

1. **Discover Context & Packs**:
   - Call `design_get_manifest` to inspect existing boards, flows, and `activePacks`.
   - Call `design_list_packs` to pick the target platform pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`) plus at most one aesthetic pack (`aesthetics/editorial-paper`, `aesthetics/swiss-technical`, `aesthetics/dribbble-craft`, `game-ui`). For Game UI, bind `game-ui` (never `editorial-paper` or utility chrome) and route characters, RPG items & cozy sprites through `image-generator` into `.design/assets/`.
   - If the workspace has app source code and `.design/DESIGN.md` is missing or stale, invoke `design_index_system` first before designing hi-fi screens.
2. **Clarify & P9 Design RFC Gate (Complex Greenfield Briefs)**:
   - Skip questioning and the RFC gate for explicit briefs, single-component tweaks, or small follow-up edits.
   - For ambiguous new work, ask 3–6 concrete questions covering: target platform/viewport, brand/codebase context, variation count & exploration axes (layout, visual tone, interaction, copy), and target export format.
   - For complex greenfield multi-screen products, frame a compact **Design RFC** (`data-doc-type="design-rfc"` board or brief alignment block) before full hi-fi execution: declare the **North Star Metric** (`data-rfc-section="north-star"`), **Explicit Non-Goals** (`data-rfc-section="non-goals"`), and **2–3 Divergent Directions** (`data-rfc-option="A|B|C"`) with genuinely distinct interaction/flow paradigms (e.g., Linear keyboard-first speed rail vs. Notion calm progressive canvas vs. Airbnb dual-viewport trust funnel) plus an explicit **Tradeoff Matrix** (primary win vs. accepted cost) so the user aligns on strategy first.
3. **Scaffold Early, Open Canvas & 5-State Flow Continuity**:
   - Create initial board(s) via `design_upsert_board` using the appropriate `<ag-*>` starter frame, explicit `data-surface-mode="light|dark"`, and stable `data-ue-id` attributes. Persist `.design/flows/*.edges.json` whenever designing multi-screen flows.
   - Call `design_open_canvas` immediately so the user sees the live side-pane canvas while you iterate.
   - On core product flows, default to the **5-State Lifecycle** (`Ideal`, `Actionable Empty`, `Calibrating`, `Loading Skeleton`, `Recoverable Error`; `data-flow-contract="5-state"`) and preserve context with Side Peek drawers or non-blocking undo toasts rather than jarring full-page resets. Maintain **honest motion copy** (never promise entrance animations or `360°` spin unless real motion/3D/video is implemented).
4. **Surgical Iteration**:
   - Keep each board file `.design/boards/<id>.html` `<= 500` lines.
   - When the user clicks/comments on an element (`<mentioned-element board="..." ue-id="..."/>`), edit only that board using `design_patch_board`.
   - Use `design_copy_board` when exploring a structural v2 alternative instead of overwriting v1.
5. **Verify & Handoff**:
   - Run `design_probe` on modified boards. Resolve every `P0` defect plus `P9-RFC-01`, `FLOW-*`, `TASTE-*`, `ASSET-GAME-01`, and `ARCH-UI-LOGIC-01` violations before presenting results.
   - For newly created boards, multi-screen flows, Game UI, or aesthetic polish, delegate visual craft/taste review to `design-verifier` (fast-path per-deliverable taste gate inspecting 2x Retina `shots/<id>.png`, **never** full offline eval suites).
   - **Mandatory Final Re-Probe & Live Refresh**: After ANY edit from `design-verifier`, run a final `design_probe` re-check, ALWAYS re-call `design_open_canvas` at handoff, and link `.design/previews/<id>.html` (and 2x `.design/.eval/shots/<id>.png`) in chat — **NEVER** link bare `.design/boards/<id>.html` fragments.
   - Keep final summaries concise: key design decisions, active packs/tokens used, and next options.

## On-Demand Reference Playbooks

Load only the reference needed for the current step:
- Multi-option exploration & variation matrices: [options-matrix.md](./references/options-matrix.md)
- Grounded design/domain research via web search: [web-research.md](./references/web-research.md)
- Extracting briefs, specs, and visual assets from PDFs: [read-pdf.md](./references/read-pdf.md)
