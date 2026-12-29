# Designing and reviewing a UI

Use these nine questions inside the existing direction choice and render review. For a small edit check the affected relationships and their neighbors. Preserve the requested fidelity, platform requirements, accessibility, approved direction and project tokens. Keep the rationale outside the product. No extra boards, score or approval step.

## Decide what should lead

Name the first thing someone must see, what they should feel and the next decision. Identify what needs to stay in sight through that decision. For an open brief, use the [existing alternatives](./visual-selection.md) to test different ways to lead the eye. Hold content, state, viewport and actions fixed. A headline can carry the idea, an isolated group can invite a closer read, or the working object can show the answer directly.

When given a reference, [study the relationship](./web-research.md#study-a-visual-reference) before choosing a treatment. A measured value describes that render. Test the principle with this project's content.

## Make choices and test them

| Dimension | Design choice | Check on the render |
|---|---|---|
| Color | Assign roles to the surface, content, action, category and status. Decide where the strongest contrast belongs. Let rich content carry color or give a sparse surface a deliberate accent. | Swap the lightest and darkest content. Check contrast under the actual text and focus ring. With hue removed, can a person still tell selection from warning? |
| Typography | Set the reading order with placement, line breaks, measure, weight, tracking and scale. A single family can carry several roles. Keep semantic headings. | Read the longest localized string with fallback fonts and enlarged type. Inspect glyph edges, baselines, punctuation and units. Correct the text locally without shifting the shared layout or hit area. |
| Layout | Distribute visual weight using area, position, detail and motion. Group the control with its result. Change composition when the task shifts, for example from browsing to comparing. | Trace first read → evidence → action at each width. Check focus order, the next scroll and the most expanded state. Move related information together before shrinking it. |
| Spacing | Set gaps by relationship on each axis. Use closeness for a label and its value, separation between peers and a distinct pause at a change of subject. | Hide separators. Check which label belongs to which object, including wrapped rows. Compare repeated edges. Preserve meaningful pauses when compressing outer margins. |
| Motion | Decide what change needs explanation, which element leads and when the result must become usable. An immediate update may be clearest. | Watch the complete action and its reversal at normal speed. Compare normal and reduced motion. Verify that the final state survives interruption. |
| Tactility | Make the target recognizable at rest. Give input a local response and distinguish a pending operation from confirmation. Shape, contrast, position or material can do this. | Check acquisition, press, cancel, release and completion with the supported inputs. A pressed appearance alone cannot prove an action succeeded. |
| Consistency | Keep the same role, name, behavior and timing for the same intent. Allow changes in placement or density when the task changes. | Follow a non-default item through selection, detail, confirmation and return. Compare the ID, values, status, focus and applicable scope across screens and widths. |
| Identity | Derive a distinctive cue from a property of the subject or a meaningful action. Carry it into a second state while keeping familiar controls recognizable. | Cover the name and logo. What still identifies this experience? Remove the cue. If nothing about recognition, meaning or use changes, reconsider it. |
| Aesthetics | Balance mass, contrast, repetition and variation for the intended feeling. Choose what stays quiet around the subject. | Inspect the silhouette, then read at actual size. Find where the eye stalls or two elements compete. Compare one change with the original and name the strength it must preserve. |

## Motion and touch in a working preview

For a consequential interaction, trace **input → acknowledgment → change → settled result**. Separate time to first feedback, duration, delay between elements and time to settle. Choose acceleration and return behavior for the intended feel. Keep the trigger reachable. Avoid making the user wait through decorative motion. A hover preview can explain a destination if focus and touch retain the essential information and a direct route.

Give related actions a recognizable rhythm. Compare a direct update with a staged one on the same input. A staged explanation can help a first visit and slow repeated edits. Keep the first response prompt in both. Let secondary elements follow only when their order explains a dependency. Compare entry and exit separately.

Try a quick repeat, cancel or reversal while the transition is in progress. Check for moving targets, stale content, accidental commits and lost focus. Check dismissal and the return position of contextual controls. Reduced motion must preserve orientation, state and result. Use [ordered checks and the real preview](./boards.md) for the actions each supports. A still can show a material cue. Verify timing in playback, a pressed state during input and hardware haptics on a supporting device. Identify anything unobserved.

## Examples for different decisions

A print shop lets someone compare two paper stocks. In one direction, lead with a large proof and place the stock choice beside it. In another, align both prices with their delivery dates and use a smaller proof. A buyer judging the finish needs visible texture. A buyer meeting a deadline needs comparable dates. Keep both facts available in both directions.

Switch to the slower stock, then back before the preview settles. The selected name, proof, delivery date and order summary must agree. On a phone, place the changed proof near the control. If focus moves off screen or a late image replaces the current choice, repair that before refining the finish.

Compare two existing studies when useful. In [the exhibition](../../../evals/visual/library/folio.png), repeated curves and italic lettering suggest movement while the action sits in a quiet column. Test a longer title against the art. In [the schedule](../../../evals/visual/library/dispatch.png), the open interval has a shared time axis and explicit hours. Check that the same room and duration reach the booking action. Neither image establishes interaction behavior.

For a live schedule, keep the time axis stable on selection. Distinguish a proposed move from a confirmed change and restore the original slot on cancel. If narrow tracks obscure conflicts, compare a list of overlapping times. An entrance that delays each edit fails here even if it suited the print preview.

## Give the verdict

Use the existing review format. Report the most consequential visible relationship, what it helps or costs, and one change to test. Compare the same input and adjacent state again. Separate observed behavior, interpretation and missing proof. Leave unrelated dimensions out of the reply. Keep all required probes, vetoes and evidence gates in force.
