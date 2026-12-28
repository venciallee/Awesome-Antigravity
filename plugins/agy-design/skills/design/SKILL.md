---
name: design
description: >-
  Open the AGY Design canvas immediately for /design, with or without a brief.
  Use /design banana for image concepts and editable reconstruction.
---

# Open the design canvas

Call `design_open_canvas` **first**, even for bare `/design`. Do not ask questions, write prose, read references or call other tools before opening it.

For bare `/design` only, invite the user in one sentence to pick a starter on the canvas or describe their design. Stop there.

For an exact first argument `banana` (case-insensitive, including Studio messages) or an explicit follow-up on a concept, follow [Banana Design](./references/banana-design.md) before ordinary design work. Keep the active project. A bare `/design banana` asks for a brief. For UI exploration present static concepts and wait for a choice before building editable UI. For an explicitly requested art-only comparison, keep the existing interaction and follow the asset comparison workflow. A mention of bananas elsewhere stays in ordinary design mode.

For a brief, pass the selected project's `workspaceRoot` from the project pill or canvas to subsequent calls. For a new named project, call `design_create_project` and use its returned root.

- For a targeted board change, follow [board editing and verification](../design-studio/references/boards.md). Skip style exploration and the Design RFC.
- For new work, follow [Design Studio](../design-studio/SKILL.md). Frame a compact Design RFC with alternatives and tradeoffs for complex new multi-screen products.
- For [design system sync](../design-system-sync/SKILL.md), [import](../import-from-claude-design/SKILL.md) or [export and handoff](../design-export-handoff/SKILL.md) alone, go straight to the requested workflow. Run `design_privacy_scan` before export or external sharing.
