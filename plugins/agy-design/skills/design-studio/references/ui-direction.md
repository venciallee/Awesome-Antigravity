# UI direction and craft

## Before picking a visual system

Follow [visual selection](./visual-selection.md) for the open decision only. Compose the actual content before putting it into containers. Ask which visual relationship the user needs to see, such as a position relative to a boundary or two values measured on one scale. Decide what should recede when the subject becomes active. Let a deliberate change in composition clarify the next task while preserving the identity of the object.

Use visual references for hierarchy, crop, typography and spatial rhythm. Generate or source real assets at the fidelity needed to judge the design. Record the intended focal point, safe crop, identity and allowed substitutions. If one view shows a detail of an object, trace it back to the same object in the wider view. A required image must load in the actual preview. A missing factual asset deserves an explicit placeholder and a disclosed limitation.

Choose platform constraints first. An aesthetic pack is optional. Select one only when it supports the chosen idea. For Game UI use the game-ui pack. A project can define its own visual system.

For game characters, items and sprites, use `image-generator` and save assets to `.design/assets/`. Respect host approvals. Send only a generic visual brief. Keep private data, code, local paths and unrequested screenshots out of online tools. Use local artwork or `<ag-image-slot>` for missing illustrations. Avoid hand-drawn complex SVG scenes and repeated placeholder sprites.

## Check the result

Apply [UI craft](./ui-craft.md) to the chosen direction and its highest-risk state.

- Use project tokens. Separate brand, content and status color roles. Confirm contrast and a second cue for meaning carried by color.
- Distinguish display, body and metadata at use size. Inspect actual CJK wrapping. Choose surface detail only where it clarifies an object, relationship or action.
- Identify one main decision per view. If navigation repeats the same destination, keep its wording and outcome consistent and give the local action priority. Require real destinations. Remove invented KPIs, duplicated filler, prompt text and viewport labels. Check totals against rows.
- Check the proposed signature with the name covered. Compare the visible marks to the source facts at rest and in the changed state.
- Implement a visible held response before release. Test cancellation, commitment and rapid reversal separately. Verify reduced motion and report only observed behavior.
