# UI from a working canvas

Use the current project root on every call. Keep tool notes outside the product. Read only the applicable section of this workflow. Use the linked [mobile](../../design-mobile-ue/SKILL.md) or [web](../../design-web-proto/SKILL.md) guide for unresolved platform decisions. Never send project material to external services without authorization.

## Open direction

When the visual concept is open, pick the most consequential screen. Explore two different ways of reading it unless the brief or budget says otherwise. Use the same content and assets. For each, decide what the eye sees first, what takes up space and how the user reaches the action. A different palette on the same arrangement is one idea. Spend detail on the uncertainty. Use original artwork or authorized material when it carries the idea.

For independent candidates when the host supports them, give each author the same brief and no view of the other solution. If unavailable, use same-session alternatives and report them as such. For each call `design_upsert_board` with a different ID, `exploration: true`, real copy and a complete, renderable composition. Call `design_probe` with their explicit boardIds. **Open both rendered images**. Correct a broken preview before comparing. If both fail, change the visual premise. Compare the product at use size, not the authors' rationales.

Call `design_set_direction` with candidateRunId, expectedRevision from directionRevision, references containing the selected ID, reason comparing the actual pictures, cue, preserve, variations and any comparable roles. Authoring mode defaults to same-session. A model choice stays provisional. Use chosen and userSelected only for explicit user choices. Honor a requested selection checkpoint. Otherwise promote the winner with `design_promote_exploration` using the direction ID as explorationSlug and the selected boardId. Keep the other exploration out of normal exports.

## Build or extend

Prefer the nearest adopted screen in the correct theme and platform. Inspect its saved image or probe it by ID. Reuse available components, assets, semantic variables, information hierarchy and the user's actual terminology. Fetch individual source files only if their interfaces leave uncertainty. Use `design_upsert_component` and `<ag-part src="name" data-ue-id="instance"></ag-part>` for real repeated product UI. Reuse more than branding where navigation, object summaries, controls or content repeat. Let the new task determine the layout.

Use `design_upsert_board` with html, css and optional logicJs. Give comparable controls data-design-role, mark legitimate variants with data-variant and data-state, and identify matching data using data-entity plus data-fact. Bind the actual project's theme at the outer surface. Keep the product free of editor controls, invented claims, fake links and device chrome. A percentage height alone can collapse around absolutely positioned content. Check intrinsic sizing and reflow.

For independent destinations use a real button with stable data-ue-id and data-flow-to naming the destination. Give the return action a target too. Use a shared controller for transient multi-step state within one board. Do not pretend separate documents automatically share a store. If the request requires cross-document persistence, implement and verify it or say it is unverified.

## Edit only the requested scope

Start with the affected instance, layer hash and neighboring states. Prefer instance parameters or detach a single occurrence. Preview shared component changes with previewOnly and supply the returned baseHash as expectedHash. Branch approved work. Preserve manual changes. A copy edit does not require a fresh creative study.

## Verify, look, then decide

Run `design_probe` with explicit output boardIds. For interactive work use evidenceProfile prototype or the requested stronger profile. Check actual results. For a two-board example use `journeys: [{start:"list",steps:[{click:"open",to:"detail",expect:[{ueId:"name",text:"Volume 2"}]},{click:"back",to:"list",expect:[{ueId:"filter",text:"Unread"}]}]}]`. Use interactionChecks for actions inside a screen. Use saveDraft to keep local source copies of editable boards for a structural revision.

Open the referenced screenshots for all affected states. Assess the first read, layout, hierarchy, imagery, task and return before inspecting more source. Follow the independent verifier workflow when available. State when only an author review was possible. Keep what works. Repair faulty implementation in the original layer. For a hierarchy problem rewrite the layout or DOM. For a weak premise return to exploration. Do not pile up CSS overrides or force an edit when no improvement is justified.

After editing, replay the original saved plan with design_probe using baselineRunId, repeatBaseline: true and no other scope or check arguments. If canReplay is false, repeat the same explicit checks with baselineRunId. Check additional pages separately. Do not run a shorter auto-only probe as a replacement for a previous user journey. Inspect both versions. A regression, incomparable evidence or a worse visual result cannot justify replacing the original. Recover saved source to a fresh ID with design_branch_board and fromRunId when useful. Shared definitions and other boards' links remain live. Never replace approved work or claim that recovery is an approval. Stop after two automatic revision rounds. Give the user the working result and remaining limitations. Never treat a probe as a vote.
