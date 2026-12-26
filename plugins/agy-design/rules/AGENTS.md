# AGY Design Rules

All AGY Design work is 100% local-first inside `<workspace>/.design/` via the `agy-design` MCP server. Zero remote backends, zero external CDNs, zero `localStorage`.

## Mandatory Workflow Invariants

1. **Context, Token Indexing & Collaborative Custom UE Spec Gate**: Before hi-fi UI, check `.design/ue-spec.json` and `.design/DESIGN.md`. If workspace source code exists, call `design_index_system` first (never guess from memory). If neither `.design/ue-spec.json` nor codebase tokens exist, co-author THIS project's own UE spec with the user (`templates/ue-spec/UE-SPEC-TEMPLATE.md` — custom-first via `custom-blank` + `customSpec`, or optional platform scaffold) and call `design_init_spec_from_template` to lock `.design/ue-spec.json`, `tokens.css`, `DESIGN.md`, and `00-ue-spec-sheet.html` so design and code stay 100% consistent.
2. **Design Pack Grounding**: Call `design_list_packs` when starting a session and bind explicit `activePacks` in `.design/canvas.json` (e.g., `apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`, plus optional aesthetic pack such as `aesthetics/editorial-paper`, `aesthetics/swiss-technical`, or `aesthetics/dribbble-craft`). Follow the active pack's `guidance.md` and `rules.json` over stale training defaults.
3. **Single-Board Discipline, Lifecycle Freeze & `<ag-part>` Reuse**: Keep one artboard per file (`.design/boards/<id>.html` <= 500 lines or `<id>.scene.json`). Read `design_get_manifest` before reading board source; patch by stable `data-ue-id` (`design_patch_board`). **Never overwrite `approved` boards** (`ERR_BOARD_FROZEN` -> fork via `design_branch_board`). Extract shared nav/header/card chrome repeated across 3+ boards into `.design/components/` `<ag-part>` (and shared SVGs into `<ag-icon>`).
4. **Starter Web Components Over Hand-Drawn Chrome**: Never hand-draw phone bezels, Dynamic Islands, WeChat capsules, slide scalers, or timeline scrubbers. Always use built-in zero-CDN `<ag-*>` custom elements (`<ag-ios-frame>`, `<ag-android-frame>`, `<ag-miniprogram-frame>`, `<ag-web-shell>`, `<ag-window-frame>`, `<ag-flow-canvas>`, `<ag-deck-stage>`, `<ag-doc-page>`, `<ag-image-slot>`, `<ag-motion-stage>`, `<ag-three-stage>`, `<ag-tweaks-panel>`).
5. **Canonical Slide & Print Geometry**: Slide decks default to `1280×720` (`9525 EMU/px` exact 13.33"×7.5" PPTX parity; body >= 18–24px, captions >= 14px). Print documents default to Letter/A4 with >= 12pt body floor.
6. **CSP, Privacy & Persistence Hygiene**: Never emit external CDN `<script>`/`<link>`, `eval()`, or `localStorage`. Store Tweaks in `.design/tweaks.json` (`@layer tweaks`) and local assets in `.design/assets/`. Run `design_privacy_scan` before external sharing or export (`review-bundle`, PPTX, PDF, standalone HTML, Figma).
7. **Live Canvas, `/design` & Automated Verification**: When `/design` is invoked (even empty), call `design_open_canvas` as the very first tool call to open the right `aux_pane` canvas immediately. Call `design_open_canvas` early in any design task, run `design_probe` (and `design-verifier` for multi-board polish) before finishing, and fix all P0 defects.

## Hard Anti-AI-Slop Invariants

- Bind colors, spacing, radii, and type to `var(--*)` from `.design/tokens.css` and active pack presets; extend sparse palettes harmoniously in `oklch()`.
- Never default to unprompted purple/cyan gradients, neon dark themes, rounded cards with colored `border-left` accent stripes, nested cards-inside-cards, or unsolicited KPI "data slop".
- Never use Unicode emoji as UI icons unless the brand explicitly does; never hand-code complex multi-path SVG illustrations of scenes/people (use `<ag-image-slot>` placeholders or copied local assets).
- Never use `Lorem ipsum` or filler sections to pad whitespace; solve empty space with typography, hierarchy, and composition.
- Respect platform idiomaticity: no desktop navbars or `< 44pt`/`48dp` targets on mobile; never place controls inside the MiniProgram top-right Capsule exclusion zone (`87×32px`); never stack glass-on-glass `backdrop-filter` layers on iOS.
