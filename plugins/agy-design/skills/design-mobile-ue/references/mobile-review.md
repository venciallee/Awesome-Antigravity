# Mobile interaction review

Read only the part needed to answer the open question.

## First glance and return

Look at the screen at its real size. Cover the app name and helper text. Can the person identify the subject and next decision from the composition? Compare a different choice, an interruption and the return. The picture, highlighted object, label, count and consequence should all describe the same state. Count what is actually drawn and trace direction from the viewer’s perspective.

For repeat visits, lead with the smallest complete decision. Keep identifying details and the effect of a choice within reach. Check the longest real label in each requested language. Reclaim unused insets and duplicated descriptions before changing type or touch areas. A large empty region may give the subject room or may mean something important is missing. Use the task to decide.

## Touch and motion

Inspect press, release, cancellation and commitment. Keep the target stable as labels or keyboard placement change. In an HTML prototype give even selected buttons a visible `:active` state. Keep feedback perceptible around the finger and distinguish the committed state after release. Test long presses at several progress points, early release, a slide outside the target and a retry. Verify actual movement and the final result separately.

Use a minimum 44 × 44 pt target for iOS, 48 × 48 dp for Android and 44 × 44 px for MiniPrograms. The visible face can be smaller. Test center and edge taps. Provide alternatives to gestures, respect reduced motion and preserve meaning without color or vibration. Report browser evidence separately from physical touch, haptics and device screen readers.

## Navigation and space

Keep local state and sheet controllers in `logicJs`. Use a shared controller for one task. For independent pages use a semantic trigger with stable `data-ue-id` and `data-flow-to`. Check the edge in `design_get_manifest`, the destination, the affected object and return. Include the conditional route. Make every visible back affordance work.

Match the actual platform navigation and product conventions. Respect safe insets, keyboard and device exclusions. Keep the MiniProgram capsule clear. For a floating bar, measure how much of the scroller it covers. Reserve the occupied space plus a comfortable gap, counting each inset once. Scroll to the final actionable line and operate it. Test errors with the bar still present. Verify the first and last useful lines around a sheet at enlarged type.

Keep primary actions distinct within each decision. Check nested content for independent decisions. Align repeated rows on common optical edges. Prefer type, tone and spacing to extra shells. Keep deliberate exceptions that clarify state.

## Reading

Inspect both the viewport and the content bounds. Reflow the actual board if fixed preview chrome crops it. Check ordinary, intermediate and largest supported type sizes. Read mixed-script text in context and protect punctuation, units and difficult identifiers. Avoid a universal line height across titles, controls and paragraphs. Respect the project’s type scale.

When a table no longer reads comfortably, compare a local scroller with a pinned key, a narrower comparison or a separate detail surface. Preserve access to all values and keep row identity visible at the far edge. Check selection, status, result and recovery with touch alone. A successful toggle does not prove the new value was readable.
