# Designing and reviewing a UI

Use these nine questions inside the existing direction choice and render review. For a small edit check the affected relationships and their neighbors. Preserve the requested fidelity, platform requirements, accessibility, approved direction and project tokens. Keep the rationale outside the product. No extra boards, score or approval step.

## Decide what should lead

Name the first thing someone must see, what they should feel and the next decision. Identify what needs to stay in sight through that decision. For an open brief, use the [existing alternatives](./visual-selection.md) to test different ways to lead the eye. Hold content, state, viewport and actions fixed. A headline can carry the idea, an isolated group can invite a closer read, or the working object can show the answer directly.

When given a reference, [study the relationship](./web-research.md#study-a-visual-reference) before choosing a treatment. A measured value describes that render. Test the principle with this project's content.

## Give the subject a recognizable action

Before styling, identify the object, the fact that changes, and one relationship that must survive the change. Sketch how the object behaves. Let one property of that behavior organize the composition or interaction. A length that reveals capacity, a boundary that moves with scope or a change in reading rhythm can carry identity. A familiar control should still behave as expected.

Try a substitution. Cover the branding and replace the subject with an unrelated one. If only labels would change, revise the organizing idea. Then remove the most decorative detail. Keep it only if recognition, orientation or the intended feeling suffers. Preserve the signature when the subject is small, selected or returning. Keep the critical evidence in reach.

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

## Make the picture answerable to the facts

For each informative visual, say what one mark represents and what may change. Derive the visible marks, units, scale, summary and accessible text from the same scoped records. Generate repeated marks from the quantity. If a mark represents a group, explain the key and any remainder. Separate illustrative texture from counted marks. Never invent measurements to make a composition work.

Check the render independently. Hide the summary and reconstruct the count, direction, order or proportion from the picture. Compare with the source facts, including the least convenient state. Check missing and excluded items separately from zero. Inspect what actually remains visible after filtering, even in dimmed layers, labels and alternate descriptions. Repeat after the return and at narrow width. A matching text value cannot certify the graphic.

## Motion and touch in a working preview

**Acknowledge contact immediately.** Implement distinct feedback on the enabled target while held, including when it is already selected. Keep its hit area stable. Let go outside or cancel to clear transient feedback without changing the selection. On activation keep the outcome visible after the temporary cue ends. Distinguish focus, hover, contact, pending work and confirmation. Use native control behavior where possible. Preserve visible feedback with a keyboard, on touch and with reduced motion. Never infer device vibration from a render.

**Keep intent and reality distinct.** For an immediate change update all dependent views together. When motion explains the task, separate requested destination, current progress and committed outcome. A selection may acknowledge intent at once. Show the destination as a target until reached. Derive geometry, attachments, visible quantities and current labels from one sampled state. Keep the same object through the transition. Reserve completion claims for the actual result, including any required external acknowledgment.

**Reverse from the visible state.** On interruption sample the current pose before retargeting. Invalidate obsolete callbacks, timers and responses, including their completion labels. Keep one owner of progress. Test reversal early and late, repeated input and recovery after settling. Reduced motion should go directly to a coherent result or a truthful pending state.

**Inspect the transition.** Observe rest, hold, cancellation, first change, a middle frame, reversal and the settled return. Compare a point just before and after reversal for jumps, duplicate objects, detached parts and stale claims. Verify the final pose against the original using the same inputs and viewport. Use [ordered checks and the real preview](./boards.md) for the actions each supports. Report unobserved behavior explicitly.

## Examples for different decisions

A seating editor can use the aisle pattern to organize a capacity diagram. Count the usable positions from the rendered rows after closing one aisle. The remaining space must still communicate which seats are adjacent. On a small screen preserve row labels and the affected seats together.

For a trimming tool, the handle acknowledges contact. The selection edge follows the handle and its length readout. Cancel restores the original range. The saved duration changes only after confirmation. For either example, compare at use size with the same input and remove any cue that competes with the result.

## Give the verdict

Use the existing review format. Report the most consequential visible relationship, what it helps or costs, and one change to test. Compare the same input and adjacent state again. Separate observed behavior, interpretation and missing proof. Leave unrelated dimensions out of the reply. Keep all required probes, vetoes and evidence gates in force.
