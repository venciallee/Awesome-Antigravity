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
  1. Ground tokens quickly: call `design_index_system` if the workspace has source code and `.design/tokens.css` does not yet exist, or `design_init_spec_from_template` when starting a net-new project without `.design/ue-spec.json`.
  2. Follow the **4-Layer Modular Generated-Code Standard**:
     - **Layer 1 (Tokens)**: bind styles to `var(--*)` from `.design/tokens.css` + `ue-spec.json`.
     - **Layer 2 (Components)**: extract repeated pure UI chrome into `.design/components/<name>.html` + `<name>.css` via `design_upsert_component` / `<ag-part>`.
     - **Layer 3 (Pure Views)**: author `.design/boards/<id>.html` (`<= 500` lines) + optional `boards/<id>.css` via `design_upsert_board` with **zero inline `<script>` and zero `onclick=`/`oninput=`/`onchange=`/`onsubmit=` handlers** — wire interactions declaratively via `data-action="..."` and `data-ue-id="..."`.
     - **Layer 4 (Separated Logic & Flows)**: place interactive state/event controllers in `.design/logic/<id>.js` (`design_upsert_board({ ..., logicJs })`) and screen transitions in `.design/flows/*.edges.json`.
  3. Bind appropriate platform/aesthetic packs (`design_list_packs`) and route to `design-mobile-ue`, `design-web-proto`, `design-deck-doc`, or `design-motion-3d` references as needed.
  4. Refresh `design_open_canvas` so the live artboards appear immediately in `aux_pane`, and run `design_probe` before finishing to clear any `P0` defects and `ARCH-UI-LOGIC-01` violations.
