---
name: design-studio
description: >-
  Orchestrate multi-board UI/UX design sessions in Antigravity Design: clarify
  ambiguous briefs, select active Design Packs, explore parallel visual options,
  open and iterate on the live MCP App canvas, and coordinate verification.
  Use at the start of any open-ended design request, multi-option exploration,
  or canvas workflow. Do NOT use solely for token extraction (use
  design-system-sync) or file export (use design-export-handoff).
---

# Design Studio Orchestration

Use this skill to bootstrap and run any end-to-end design session inside `<workspace>/.design/`.

## Core Session Flow

1. **Discover Context & Packs**:
   - Call `design_get_manifest` to inspect existing boards, flows, and `activePacks`.
   - Call `design_list_packs` to pick the target platform pack (`apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`) plus at most one aesthetic pack (`aesthetics/editorial-paper`, `aesthetics/swiss-technical`, `aesthetics/dribbble-craft`).
   - If the workspace has app source code and `.design/DESIGN.md` is missing or stale, invoke `design_index_system` first before designing hi-fi screens.
2. **Clarify Ambiguous Requests (One Focused Round)**:
   - Skip questioning for explicit briefs or small follow-up edits.
   - For ambiguous new work, ask 3–6 concrete questions covering: target platform/viewport, brand/codebase context, variation count & exploration axes (layout, visual tone, interaction, copy), and target export format.
3. **Scaffold Early & Open Canvas**:
   - Create initial board(s) via `design_upsert_board` using the appropriate `<ag-*>` starter frame and stable `data-ue-id` attributes.
   - Call `design_open_canvas` immediately so the user sees the live side-pane canvas while you iterate.
4. **Surgical Iteration**:
   - Keep each board file `.design/boards/<id>.html` `<= 500` lines.
   - When the user clicks/comments on an element (`<mentioned-element board="..." ue-id="..."/>`), edit only that board using `design_patch_board`.
   - Use `design_copy_board` when exploring a structural v2 alternative instead of overwriting v1.
5. **Verify Before Handoff**:
   - Run `design_probe` on modified boards. Resolve every `P0` defect before presenting results.
   - For multi-screen flows or aesthetic polish, delegate visual review to `design-verifier`.
   - Keep final summaries concise: key design decisions, active packs/tokens used, and next options.

## On-Demand Reference Playbooks

Load only the reference needed for the current step:
- Multi-option exploration & variation matrices: [options-matrix.md](./references/options-matrix.md)
- Grounded design/domain research via web search: [web-research.md](./references/web-research.md)
- Extracting briefs, specs, and visual assets from PDFs: [read-pdf.md](./references/read-pdf.md)
