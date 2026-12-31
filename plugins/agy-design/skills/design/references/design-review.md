# Review the design in use

Use this for a broad design review or a comparison with another system. For a local change, inspect the affected decision and its neighbors. Existing product conventions and explicit requirements still apply.

## Look up one question

For Chinese-language reviews use design_list_packs with scene, taskKind:"review" and quality:"scene". For an unfamiliar topic use quality:"index" for chapter names, then a chapter such as quality:"21" for titles, then quality:["21.05","11.04"] for tension and physical contact. Request up to three entries. Use a question to compare alternatives or replay a risky moment. Each proof field suggests evidence to gather. A returned entry cannot verify any property. Leave unobserved effects open.

## First impression and sustained use

Keep the first complete draft before feedback. Inspect it without the author's explanation. At normal viewing size, name the first thing you notice and what you expect to happen next. Then read the whole piece with real content. Trace the first moment you pause, misread, lose your place or have to hunt. Record a strength worth keeping as well as a weakness.

Decide what feeling belongs to the audience and situation. A quiet technical decision, an invitation and a game in motion can call for very different kinds of beauty. Choose the most consequential visual relationships for this work.

- **Composition and visual rhythm.** Inspect silhouette, balance, optical alignment, foreground and background, focal order, negative space and the rhythm of repetition and variation. Look at the edges and the transition between groups.
- **Typography and language.** Read a long example aloud. Check wrapping, weight, tracking, line length and transitions between scripts, numbers, names and metadata. Preserve user wording and the meaningful part of a name. Allow a larger surface if it improves comprehension.
- **Color, light and material.** Check value contrast, temperature, area, reflection, surface depth, legibility and the meaning of each accent. Ask what the material suggests can be touched. Test actual backgrounds and both themes when supported.
- **Art direction.** Examine the relationship between imagery, type, icons, texture, subject, crop and point of view. Identify one recognizable detail that comes from the subject and one generic device that could be removed.
- **Movement.** When motion matters, observe anticipation, timing, continuity, interruption and settling. Check what the user can do while the system is working. A static frame cannot establish motion quality.

Use a reference to understand the decisions that create its effect. Different proportions can preserve or improve that effect. Keep viewports comparable for a fair test. If the brief explicitly requires exact dimensions, check those separately.

## Inspect a captured board

For a requested visual inspection, open the saved screenshot first. Record the dominant element and the reading obstacle before consulting diagnostics. With the same run and board, use `design_get_manifest` with `view:"review", look:true, runId, boardId` when those project images may be shown in this conversation. Verify the work loaded. The four views show one initial state. Compare the thumbnail, grayscale and blur with the full-size image. A busy contrast region or a shift in text density suggests where to inspect. Neither implies a defect. Check the actual action and scrolled states separately.

When a concern appears after an action, compare the actual state. With the same authorization, select up to four exact `file` values from the review inventory in `captureFiles` with `look:true`. For a saved revision, use `baselineRunId` and one or two `after.file` values from the paired inventory. Check each before/after pair at its original size. A passing initial frame says nothing about a later sheet, narrow view or return.

For an approved reference compare the same task, viewport, text scale, theme and state. Identify a specific strength and a tradeoff. Distinguish a project reference from expert evidence. With no match, state that gap. Keep the blind review independent of this diagnostic pass. Compare model and human decisions by dimension after votes are locked.

## What supports a conclusion

Use these questions as starting points. Extend them for the medium, audience, content and constraints. Keep evidence of real operation separate from the visual judgment.

| Question | Evidence to inspect |
|---|---|
| Does the first draft feel intentional? | First saved render and a blind first look. Identify the focal relationship, emotional tone, and where the design falls back on a template. |
| Is the idea specific to the subject? | Cover the branding. Could an unrelated business use the same organization unchanged? Compare genuinely different directions where the concept was open. Reward a useful familiar pattern when invention would obstruct the task. |
| Is the craft convincing? | Inspect the visual relationships above at actual size, in a demanding content state and at an alternate size. Point to a visible consequence. |
| Does the product support the right decision? | Follow a representative person, object, constraint, alternatives and consequence. Verify hierarchy with plausible data and a difficult exception. |
| Does interaction stay understandable? | Replay input, feedback, intermediate states, cancellation, failure, recovery and return where applicable. Check focus, accessibility and reduced motion. Keep the reader oriented. |
| Can the user direct a precise change? | Compare a targeted edit with the approved version. Inspect intended changes, protected content, shared consumers and reversibility. A possible editor feature does not prove a successful edit. |
| Is it coherent across contexts? | Follow the same object and role across states, screens, platforms and themes. Check wording, meaning, treatment and behavior. Explain intentional platform differences. |
| Is it deliverable? | Reopen the actual package, run the intended interaction, audit assets and check the receiving implementation. Distinguish browser preview, handoff, integrated product and device evidence. |
| What did it cost to reach usefulness? | From comparable run logs report time to first usable version, user corrections, automatic revisions and failed starts separately. Define usable in terms of the task before comparing. If history is incomplete leave it unknown. |

## Report the result

Lead with what the audience can see or do. For each material concern name the state, the consequence and the evidence. Identify the smallest change that would test the diagnosis and what must survive it. Record missing evidence explicitly. Avoid a single average that lets technical success compensate for weak design. Do not present a polished revision as a first draft or generalize a single result to other briefs.
