---
name: design-studio
description: >-
  Direct original design studies, creative exploration, craft reviews, games, CG and non-UI deliverables. The design command handles ordinary product UI changes and extensions.
---

# Design Studio

If invoked through `/design`, call `design_open_canvas` first unless the command already opened it. For `/design banana` or an explicit follow-up on concepts, follow [Banana Design](../design/references/banana-design.md) before standard authoring. With bare `/design`, invite the user to choose a starter and stop.

- When the product UI studio loop is already selected, return to it immediately. The remaining sections are for other workflows.
- For a comment, selected element or small fix, follow [board editing and verification](./references/boards.md) only. Use the board and `ue-id` from the selection. Preserve the style and scope. Use `design_copy_board` for a draft alternative.
- For new designs, follow the [board workflow](./references/boards.md) from project selection through final verification. Ask only about missing decisions that affect the result, such as platform, target viewport, content or output format.
- For export or sharing, follow [export preflight](../design-export-handoff/SKILL.md) including `design_privacy_scan`.

## Choose the design decision once

Use the smallest workflow that resolves the request. Apply the shared safety and delivery checks throughout. Keep design notes out of the product.

| Task | Start with | Carry forward |
| --- | --- | --- |
| Local edit | The selected instance, current layer hash and dependent views | Limit changes to this instance unless a broader change was requested. Check affected states and leave unrelated variants alone. |
| Extend or reproduce | The nearest approved view, actual components and original assets | Preserve the hierarchy, terminology, type and relationships. Keep exact valid project values, even off a generic grid. Distinguish verified implementation from approximations. |
| New direction | The audience, moment of use and what has to be recognizable | Resolve the open question in visual selection. Carry the chosen cue through an action, its changed state and return. |
| Import | Identify the full project, partial delivery or static reference | Check the mapping, missing assets, links and unsupported behavior before promising editability. |

Read existing evidence first. When a choice would materially change the result, ask once if someone can answer. In an unattended run, choose a reversible direction and mark it provisional. Use the project's stored decisions if available. Never assume human approval. Read only the references needed by the chosen path. Skip unrelated planning and exploration on a scoped request.

## Choose the deliverable

For a host-supervised draft follow the host output contract and [runtime handoff](./references/playable-review.md#host-supervised-runs). For playable challenges, [prove the route and physical boundaries](./references/game-direction.md#prove-a-playable-route-before-polishing) before optional polish. For a time limit reserve a verification and delivery window using the [deadline workflow](./references/playable-review.md#finish-within-a-timed-run).

For a game or cinematic brief use design_list_packs with scene game or cg and taskKind. Keep the existing world, character and gameplay guides as the implementation references. For games and CG, privately map each verb, count, order, style, device and prohibition in the brief to a visible event or playable input. Check those exact conditions again at delivery. Give the subject and its necessary controls the frame. Omit unrequested scoreboards, explanatory overlays, side quests and demo modes. Keep a required second style, variant or replay independently usable. During a guessing task never disclose a solution through the selected state, layout or accent of a control. Put trial configuration outside the decision view.

For games and CG, follow the [first playable save](./references/playable-review.md#first-playable-save) before adding optional layers. Build the full physical action before facial polish. Keep the player view free of debugging panels, lesson text and labels that reveal the outcome.

Read only the matching skill. Keep the same project and run the shared board steps once per task.

- [Phone, tablet or MiniProgram](../design-mobile-ue/SKILL.md)
- [Website, desktop UI, wireframe or interactive prototype](../design-web-proto/SKILL.md)
- [Slides, print, email or maps](../design-deck-doc/SKILL.md)
- [CG, motion and 3D](../design-motion-3d/SKILL.md)

For original UI or game work, use [art direction and review](./references/taste.md) during the RFC and final review. For character acting in games or CG, follow [character performance](./references/character-performance.md) before posing and during review. For games also follow [interactive world direction](./references/game-direction.md).

For a UI study, new UI or UI craft review, use [the nine UI craft questions](./references/ui-craft.md) when choosing and checking the result. For a reference study alone, follow [visual research](./references/web-research.md#study-a-visual-reference) and return findings without creating boards.

For UI, use [visual direction and craft](./references/ui-direction.md) when choosing a style or refining the result. Preserve a supplied reference or established system. For Game UI, select `game-ui` and follow the asset instructions there.

## Complex new products

Before high-fidelity work, give a short Design RFC in chat. Include the North Star metric, explicit non-goals and 2–3 divergent interaction models with a tradeoff matrix showing the benefit and cost of each. Keep the RFC in chat — **do not** create a text-only RFC board (or put one in the `01-` slot) unless the user explicitly asks for a written RFC board; only when requested, use `data-doc-type="design-rfc"`, `data-rfc-section="north-star"`, `data-rfc-section="non-goals"` and one `data-rfc-option` per direction (`A`, `B` or `C`).

Start with 3–4 core screens unless the brief specifies a different scope (and when comparing divergent directions visually, state clearly which option is drawn or draw the compared options side by side). Call `design_open_canvas` early before authoring and refresh after edits. Add separate strategy or lifecycle boards only on request or after the screens are approved.

## Other references

- [Compare alternatives](./references/options-matrix.md)
- [Research public sources](./references/web-research.md)
- [Extract a brief or assets from a PDF](./references/read-pdf.md)
