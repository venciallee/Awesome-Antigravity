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
  2. Bind appropriate platform/aesthetic packs (`design_list_packs`) and author or update the requested artboards via `design_upsert_board` / `design_patch_board` (routing to `design-mobile-ue`, `design-web-proto`, `design-deck-doc`, or `design-motion-3d` references as needed).
  3. Refresh `design_open_canvas` so the live artboards appear immediately in `aux_pane`, and run `design_probe` before finishing to clear any `P0` defects.
