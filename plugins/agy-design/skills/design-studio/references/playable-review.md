# Playable boards and motion

## First playable save

For a timed game or CG brief, use the [deadline workflow](#finish-within-a-timed-run). Preserve the requested art direction, working initial render, essential poses, outcome and restart. Prefer a single time source and shared geometry.

- For a new HTML board call `design_upsert_board` with `workspaceRoot`, **`id`**, `label`, `platform`, `w`, `h`, `html`, `css` and `logicJs`. Use the active root exactly. Use `boardIds` for the probe and `boardId` inside each check. Confirm the returned preview path and board identity. A rejected request is unsaved. Correct the rejected field before adding more content.
- Keep the scene and required controls together at use size. Put optional tools outside the stage. For a fixed camera reserve the same frame across state changes. Keep the main action visible when text wraps. Draw the initial frame immediately. Reset simulation, queued input and pending callbacks together.
- Probe the saved board promptly. For a silent visual change without a text result, use a timed `changed` check on the visible stage. Use text assertions only for visible outcomes. Inspect the captured subject. If a probe argument is invalid, repair the check and rerun against the same board. For a confirmed defect make the smallest authorized source change. Preserve the last working preview and avoid full rewrites for incidental polish.
- After the required checks, stop and report the playable entry, controls and remaining limitations. If time or tools run out, distinguish the last saved version from any unverified change. Never count a tool status as proof of a usable deliverable.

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
