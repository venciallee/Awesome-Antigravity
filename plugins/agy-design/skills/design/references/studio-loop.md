# Product UI in a working canvas

## Decide what the person needs to see

Call `design_get_manifest` with `view:"studio"`, `taskKind` (create, extend, edit or recompose), `platform` or `platforms`, and the affected `boardId` when available. Start with the returned direction, study and component conflicts. Open supplied images by exact path. For an unnamed folder of references, use `referenceFolder` once in this view, relative to the project root. Read only relevant sources. Report missing access.

Choose the branch that applies.

- **Extend.** Follow [product extension](./product-extension.md). Inherit the product's language. Let the new decision determine the composition.
- **Create or recompose.** For open composition, use [concept selection](./concept-selection.md) before saving the final board. Compare two lightweight `exploration:true` renders of the same content. Reserve the requested output ID for delivery. Skip studies for settled layouts, mechanical edits, explicit single-pass work, excluded studies or conflicting host budgets.
- **Edit.** Inspect the affected screen and `recentChecks`. Follow [revision review](./revision-review.md). Branch approved work and protect manual edits. Keep unchanged states and interactions intact.

If a visual decision is still open, use one `design_list_packs` call for the matching `scene`, `taskKind` and relevant `packIds`. Choose reading for sustained text, collection for browsing or comparing, otherwise the platform or a named project scene. For Chinese open briefs or extensions include `quality:"scene"` for a built-in scene and apply one relevant question. Add only needed `practices` (up to three) from frontend, brief, web, accessibility, glass or parallax. Reuse loaded material. Open a platform guide only for an unresolved question.

Before arranging controls, decide what the person needs to distinguish at a glance and what changes after the next action. Give that evidence the strongest position. Trace the task to its last verb. If choosing an option only prepares the next action, show how to complete it and return. Use scale, grouping, type and imagery to make the relationship visible. If the same fact appears in several places, keep each occurrence only when it serves a distinct purpose. Check the hardest real content beside its action before repeating a pattern.

## Build the chosen view

Use `design_upsert_board` with html, css and optional logicJs. Use `boardRoot` and `onAction(name, (event, element) => { ... })` in a classic script. Use stable `data-ue-id` on controls and results. Share `data-design-role` across equivalent elements. Keep `data-state` accurate in markup and logic, reserve `data-variant` for intentional treatments, and mark shared values with `data-entity` and `data-fact`. Apply layout styles only to visible panels and keep resets low in specificity. No eval, remote scripts, live services, credentials or localStorage. A handler's changed action takes effect on the next click. Preserve real content and working controls.

- Share the controller and semantic roles across platforms. For multiple destinations, themes or mutually exclusive actions use [state family](./state-family.md). Use [inputs](./input-review.md) for typing, filtering and collection interactions.
- For responsive iOS and Android screens use a plain `data-mobile-layout="reflow"` root, fluid width, `min-width:0`, a vertical scroll region, rem type and unitless leading. Let rows wrap as their own content needs. On opening, pair each repeated action with a readable item name. Group icons visually while keeping platform touch targets independent. For a changing result, ensure the previous and new choice remain identifiable through two successive taps at large text.
- Choose platform by actual use. Online specifications belong on web boards. Reflow grids and captions at narrow widths. Keep long technical examples readable with local scrolling. Fixed artwork can use fit mode. Avoid device wrappers and whole-page scaling for responsive content.

## Inspect and revise

Run `design_probe` on explicit delivery board IDs. For interactions use `evidenceProfile:"prototype"` or the requested stronger profile. Check results in the same sequence that exposes them. Use `interactionChecks` for visible changes, `journeys` across boards, `roundTrip` for detail and return. For phone flows set `narrowReplay:true` on the first check of each board. Use `saveDraft:true` before revisions. The probe schema gives check formats. Use the matching guidance returned with a failed check.

Open the rendered screen at use size, then the changed and returned states. Check both 320 px captures at normal and double text on mobile. Follow the eye from the main evidence to the action. Inspect the actual graphic, longest line and focused control. A matching caption, a toast or a passing probe alone cannot certify the visual result.

For a visual audit use [captured board inspection](./design-review.md#inspect-a-captured-board). When supported and authorized, give design-verifier the brief, references and runId for independent review of new screens, flows or visual revisions before sharing the rationale. Otherwise report author review only. Keep what works. Recompose a weak hierarchy, revisit a weak premise, or leave the draft unchanged. Repeat the original plan with `baselineRunId` and `repeatBaseline:true`. Report regressions and missing evidence. Respect the original checks and delivery scope. Refresh with `design_open_canvas` and point to the working canvas. Keep raw fragments and internal evidence paths out of the handoff.
