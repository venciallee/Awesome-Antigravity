# Creating and editing boards

Use the local `agy-design` MCP server. Keep each project's work in its own `<workspaceRoot>/.design/`. Reuse the root from the selected project or canvas on every call. Use `design_create_project` for a new named project and switch to its returned root.

For a product UI request already in the studio loop or an artwork already in the campaign workflow, return to that workflow. Read further only for a specific missing board operation.

## Before editing

- Read `design_get_manifest` before board source. Match the requested page, board and element. For an `approved` board or `ERR_BOARD_FROZEN`, call `design_branch_board` and edit the draft only. Patch the requested `data-ue-id` with `design_patch_board`. Preserve unrelated work.
- Call `design_list_packs` and keep required platform constraints. For an open visual brief, follow [visual selection](./visual-selection.md) **before** committing to a visual system. Set explicit `activePacks` in `.design/canvas.json` and follow their `guidance.md` and `rules.json`. Keep existing choices for a small edit.
- For complex new multi-screen products, follow the [Design RFC step](../SKILL.md#complex-new-products) once before drawing screens. Before new high-fidelity UI, check `ue-spec.json` and `DESIGN.md` under `.design/`. Index existing app code with `design_index_system`. If both spec and code tokens are absent, [agree on a project spec](../../design-system-sync/SKILL.md) and call `design_init_spec_from_template` with `customSpec`.

For new visual work and explicit craft reviews, apply [art direction](./taste.md) and the matching platform workflow. For games use [interactive world direction](./game-direction.md).

## Build locally

Use one `boards/<id>.html` (at most 500 lines) or `boards/<id>.scene.json` per board. Use the built-in `<ag-*>` frames and stages for device chrome, slides and playback. Keep assets in `assets/` and Tweaks in `tweaks.json` (`@layer tweaks`). No remote backends, external CDNs, `eval()` or `localStorage` in boards.

For UI, use `var(--*)` from `tokens.css`, extract shared markup with `design_upsert_component` and `<ag-part>`, and keep views declarative. Use `data-action` and stable `data-ue-id` hooks. Pass CSS and controller code separately via `design_upsert_board` (`css` and `logicJs`). No inline scripts or event handlers. Use distinct views of one board for short shared-state flows. For separate destinations use data-flow-to and a stable trigger ID, then check manifest edges. Do not guess the storage format.

For new UI or a craft review, read [visual direction](./ui-direction.md) when choosing a style or sourcing game assets. Use `game-ui` for games. Keep private data, source code, local paths and unrequested images out of online tools. Declare `data-surface-mode` as `light` or `dark`. For core flows that need the full lifecycle, cover ideal, actionable empty, calibrating, loading skeleton and recoverable error states (`data-flow-contract="5-state"`, one `data-state` per state using `ideal`, `empty`, `calibrating`, `loading` or `error`). Explain prerequisites, preserve layout while loading, and offer retry on errors. Preserve context with inline actions, side panels or undo. Only describe motion that works.

For web and reading layouts, use flexible widths, semantic headers and grids that stack with `@container ag-board`. Use `data-doc-type="design-rfc"` on the root of a written RFC. For a fixed print layout use `<ag-doc-page>` or mark the outer poster with `data-doc-type="poster"`. Keep each device or slide at its intended dimensions. The standalone preview fits the stage to the available window.

### First playable save

For a timed game or CG brief, use the [deadline workflow](#finish-within-a-timed-run). Preserve the requested art direction, working initial render, essential poses, outcome and restart. Prefer a single time source and shared geometry.

- For a new HTML board call `design_upsert_board` with `workspaceRoot`, **`id`**, `label`, `platform`, `w`, `h`, `html`, `css` and `logicJs`. Use the active root exactly. Use `boardIds` for the probe and `boardId` inside each check. Confirm the returned preview path and board identity. A rejected request is unsaved. Correct the rejected field before adding more content.
- Keep the scene and required controls together at use size. Put optional tools outside the stage. For a fixed camera reserve the same frame across state changes. Keep the main action visible when text wraps. Draw the initial frame immediately. Reset simulation, queued input and pending callbacks together.
- Probe the saved board promptly. For a silent visual change without a text result, use a timed `changed` check on the visible stage. Use text assertions only for visible outcomes. Inspect the captured subject. If a probe argument is invalid, repair the check and rerun against the same board. For a confirmed defect make the smallest authorized source change. Preserve the last working preview and avoid full rewrites for incidental polish.
- After the required checks, stop and report the playable entry, controls and remaining limitations. If time or tools run out, distinguish the last saved version from any unverified change. Never count a tool status as proof of a usable deliverable.

### Wire and check interactions

Board logic executes as a classic script with `boardRoot` and `onAction` already in scope. Register actions and perform the initial render at the top level, or explicitly call a named initializer once. Exporting a function alone does not mount the view. Inspect the live first render before comparing alternatives.

The click callback is `onAction('choose', (event, target) => { /* read target.dataset */ })`. The first argument is the click event. Use the second argument for the matched control, including when a nested icon receives the click. Set the actual checked/selected state and update visible output. Give every actionable control an effect, a real flow edge or an honest disabled state.

For interactive work pass ordered `interactionChecks` on every acceptance run of `design_probe`. Use existing data-ue-id values and visible outcomes from the brief. For example, to verify a size change followed by checkout, pass

```json
{"boardIds":["order"],"interactionChecks":[
  {"boardId":"order","click":"large","expect":[{"ueId":"total","text":"¥32"}]},
  {"boardId":"order","click":"add","expect":[{"ueId":"receipt","text":"Large"},{"ueId":"receipt","text":"¥32"}]}
]}
```

For motion or tactile feedback, follow the [input and recovery checks](./ui-craft.md#motion-and-touch-in-a-working-preview) on the working preview. Capture the held target before release. Check a cancelled path separately from activation. For movement, sample both sides of a mid-action reversal and the settled return. Independently trace or count the [visible marks](./ui-craft.md#make-the-picture-answerable-to-the-facts) against the source records. A click assertion proves only its stated result.

Automatic clicks start from fresh previews. Explicit steps on the same board share state. Include the selected option and downstream total or receipt. Fix ACTION-* failures and verify that the interaction results cover each requested step. Missing browser evidence or zero tested clicks cannot establish that an interactive board works. Use the standalone preview to verify unsupported gestures or cross-board flows separately.

### Controls and visual assets

- On each board, test every visible action in its current state. Change a non-default selection, cross a board boundary, reload and undo. Verify the affected item IDs, amount, labels and keyboard focus. Invalidate old copy, error and completion states when inputs change. Test the longest translated option with actual hit regions.
- For generated art, plan a pose sheet and separate movable parts before generation. Inspect seams, wrist orientation, occluded surfaces and contact shadows at the most extended pose. Verify the hand closes around the object and opens on release. Reject baked-in duplicates of moving parts.

- Register top-level `onAction(name, (event, element) => { ... })` handlers in the logic layer. An exported initializer needs a call. Check interactionWarnings and test each transition. Rebuilding a table must keep keyboard focus on the selected object. Test hidden states, modal keys, late responses, duplicate submission and a real undo.
- Generate original art through the host image generator when the brief requires it. Save distinct files for scenery, props and moving parts. Check asset references at runtime, including after changing state. If generation is unavailable, report the blocked asset. Never silently substitute stick figures or a static screenshot.
- Use the project tokens before laying out content. Reserve system bars and keyboard insets. A full-screen background and the controls above it have different layout requirements. Put development toggles, simulated errors and joint markers outside the player view. Compare the normal, interrupted and recovery paths in the same build.

## Verify changed boards

Use design_get_manifest with boardId for layerHashes and designContext. If a source edit conflicts, reread the layer and hashes before retrying. Never use app-only tools to update authored code. Check design_probe scope, not just the counts. Use journeys for cross-board transitions where available. Unknown proof stays unverified. Pair a chosen direction with its preserved cue, a permitted adaptation and its task scope. Treat controls, loading simulations and annotations as editor tools unless they are the product. Respect a full review when requested.

## Verification steps

Check the four Layer 3 `viewports` results per HTML board, including noninteractive documents. Inspect failure screenshots relative to the report directory. Fix VIEWPORT-* findings in the source and rerun. Report missing browser evidence as unverified.

1. Run `design_probe` on changed IDs. Fix P0/P1 issues and any `P9-RFC-01`, `FLOW-*`, `TASTE-*`, `ASSET-GAME-01` or `ARCH-UI-LOGIC-01` findings.
2. For new boards, multi-screen flows or visual polish, ask `design-verifier` to review the individual 2× PNGs. For a formal review require the registered agent. A missing or excluded reviewer means INCOMPLETE. Document any supplemental inspection separately. For ordinary visual feedback without a required independent review, inspect each yourself at high resolution. Skip offline suites during live design sessions. Report missing visual evidence. After any edit by you or the verifier, run `design_probe` again.
3. When a concept was selected, run the [implementation comparison](./visual-selection.md#check-the-implementation) before presenting the result.
4. Refresh with `design_open_canvas` and direct the user to the **AGY Design Canvas** (`Design Canvas` in the side pane, or click `[↗]` on the `design_open_canvas` tool call if the pane is collapsed). Keep `.design/previews/<id>.html` and `.design/.eval/` paths internal for your own probes/verification — do not link them to the user as the primary preview unless the user explicitly asks for standalone HTML files or screenshots. Never link raw board fragments.
5. Before any export or external sharing, follow [export preflight](../../design-export-handoff/SKILL.md), including `design_privacy_scan`.

## Games and animation

For new or revised character acting, use the relevant [performance checks](./character-performance.md) on the affected beats. Keep targeted edits within the requested scope.

Deliver the playable or moving core early. Reserve time for preview validation before extra variations. Use a component-scoped data-role or data-action for repeated parts. A short literal data-ue-id selector is valid only for a unique child. Use the explicit instance-qualified ID when repeated.

For a timed sequence, supply design_probe with playbackChecks on layer 3 in addition to ordinary interactionChecks. Each step optionally sends one keyDown, keyUp or click, then advances animation frames by advanceMs. Use expect for exact visible text and changed for a visible region's data-ue-id. Inspect the saved frames. The clock advances requestAnimationFrame and performance.now only. Check timers, media, physics and real-time pacing separately in the unmodified preview.

For timed actions use the flat `playbackChecks` list below. Replace the example IDs with existing `data-ue-id` values. Each step takes at most one input. `changed` is one visible element ID string. A timed `expect` is one object with exact visible text. Only `interactionChecks` uses an array of expectations.

```json
{"boardIds":["gate"],"layers":[1,3],"playbackChecks":[
  {"boardId":"gate","click":"raise","advanceMs":120,"changed":"gate-scene"},
  {"boardId":"gate","advanceMs":600,"expect":{"ueId":"gate-state","text":"Open"}}
]}
```

Combine a wait with an input, a visible change or a text check. A wait alone is invalid. Use at most 64 steps and 30,000 ms total. If validation fails, isolate one valid step, then restore the sequence. Report a remaining blocker instead of guessing argument shapes. Keep the full acceptance criteria intact.

- Check before contact, at contact, on release, on a miss and after repeated input. Apply visible contact and score together. Restore controls at landing and verify early, buffered and late input separately.
- Verify a real loss, reset and win with normal controls. Drive any demo from a successful recorded input sequence on the same simulation and seed. Assert the terminal state and retry count independently. Replay must never directly set the outcome.
- Check startup, meaningful frame changes, the actual end and replay. Fix any exceptions, canvas sizing problems and foreground occlusion. A moving progress bar does not prove that the scene moves.
- For a lighting-only edit on an existing named scene light, use design_patch_board with lightingPatch and expectedContentHash. Compare the camera, objects, material settings, available controls and trajectory at identical angles. For custom HTML change only the light values, preserving the original presets and controls.

### Finish within a timed run

Under a deadline, plan backwards from a working preview, one verification pass and a short final answer. Keep the full requested action and visual character. Drop unrequested dashboards, demo selectors, telemetry, lengthy code comments and alternate levels. A single well-composed stage with essential controls usually needs less repair. Keep controls reachable at the actual viewport.

1. Start with the playable state, transitions and drawing functions. Use compact data for poses and geometry. Write the complete board early in one call. Use the exact workspace root and required `id`. Verify the preview exists before any optional refinement.
2. Test the most consequential action first with the real controls. Group independent checks on that version. Reuse the returned report and screenshot. On invalid arguments, fix the request only. On a confirmed defect, preserve working layers, repair the cause and rerun the affected path and required checks. Avoid resending unchanged art or regenerating the entire board to tune cosmetics.
3. Reserve enough time to finish. Use elapsed time and the cost of the last write and probe when available. If another rewrite and verification cannot both fit, stop editing, return the saved preview and name outstanding defects. If a repair repeats the same failure, report the blocker instead of looping. Never waive a failed check or claim success because a file exists. Once required checks pass, finish immediately with the entry, controls and limitations.

### Host-supervised runs

Make the first response a small, complete playable pass. Include the entire requested sequence, controls, recognizable visual style, outcome and restart. Use reusable shapes, one simulation and short identifiers for repeated drawing. Avoid long comments, unused checks, repeated markup, decorative controls and framework scaffolding. Give the host this pass immediately. Reserve the next call for one localized correction against the saved version. Keep the working version if the edit cannot be matched. Never send a loading screen as a checkpoint.

A Node host can use [runTimedBoard](../../../runtime/dist/game/timed.js) with a total budget and a verification reserve. When the host requests a structured draft, return only the requested fields. Call the provided checkpoint with complete HTML, CSS and controller strings as soon as the playable pass exists. It writes the editable board and standalone preview before returning. Return the same draft for verification. A host may request one guarded refinement after the report. Check the original verbs and failure paths before incidental polish. Treat an aborted or unverified result as incomplete. Keep CSS and logic separate. Target a compact, original playable scene with real controls and a visible outcome. For a revision send unique literal replacements in one layer against the returned hash. Keep unchanged parts byte-for-byte. For lighting-only work expose one named lighting value used by rendering, separate from UI, materials, rig and camera.

Before a shared change, preview `design_upsert_component` with `previewOnly: true`. Check the consumers and send the returned `baseHash` as `expectedHash` on save. If only one instance should change, use `design_detach_component` on its board. Recheck edited views and affected neighbors.

For a normal tool-driven edit, use `design_get_manifest` with `boardId` for current `layerHashes`. Use `design_upsert_board` with only `workspaceRoot`, `id` and `sourceEdit`. Supply `layer` (html, css or logicJs), `expectedHash` for that layer and 1–32 `replacements`, each with `find` and `replace`. All matches are literal and refer to the same starting text. On a conflict reread the current layer before retrying.
