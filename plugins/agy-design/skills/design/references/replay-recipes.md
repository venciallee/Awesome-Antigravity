# Replay only the relevant states

## Verify the outcome

Run `design_probe` on explicit delivery boards. Up to 32 click checks fit in a plan after mirroring across paired themes. Split larger plans into complete workflows without dropping steps. Report each batch. Verify conditional destinations from the action that exposes them.

- If the brief explicitly requires controls before scrolling, put their stable IDs in `requireOnEntry` on the first check for that board. Inspect the opening frame separately from the click. Do not impose this on a reading sequence.
- For actions within a board, set `interactionChecks` on the affected object. For example, `expect:[{ueId:"quantity",text:"2",change:"updates",exact:true},{ueId:"basket",text:"Added",change:"appears"},{ueId:"other",text:"Reserved",change:"unchanged"}]`.
- For a temporary detail surface, add `roundTrip:{panel:"details",close:"dismiss"}` to its opening check. Expect distinctive content inside the panel. Check the return to the same trigger and reading position.
- For navigation use `journeys:[{start:"list",steps:[{click:"open",to:"detail",expect:[{ueId:"name",text:"Volume 2"}]},{click:"back",to:"list",expect:[{ueId:"filter",text:"Unread"}]}]}]`.
- For a one-time decision, mark all equivalent entry points with the same object-specific `data-intent`. Use that `singleUseIntent` in the click check along with the receipt. Check all surfaces and unrelated objects separately.
- If a choice changes a drawing, chart or map, inspect the picture after switching and returning. In SVG use an explicit state attribute to control which layer shows. Verify the actual marks. A notification can prove feedback. A claimed save needs a non-default choice to survive reopening in the promised destination. Disclose in-session mock behavior.

Keep IDs and semantic controls, including automatically checked controls. Report deliberate removals as scope changes. Preserve expected content and thresholds. Do not change a failed action into decoration or count missing evidence as success.

## Inspect reading and layout

Inspect the actual state, including failed steps and the scrolled target. Compare the same business state and viewport across drafts. With `ACTION-READING-ORDER`, open both step images and check keyboard order, labels and action placement. Avoid position-dependent instructions that become wrong after reflow. With `ROW-STATE-CHANGE` look for displaced actions and isolated words or punctuation. Allow needed growth. If a balanced wrap study exists, choose the most natural phrase breaks. Make full identifiers accessible.

If reading across a row requires scrolling, check the far edge. For a scrolled value use `reveal:true` with `alongside:[{ueId:"row-key",text:"B4"}]` when the identity must stay visible. Keep immediate assertions separate. For a result outside the viewport, check whether the previous selection was already out of sight before the tap. Try two consecutive changes. Compare the space the result needs with the actual reading area inside nested scrollers.

For `ROW-ENTRY-CONTEXT`, compare both `widthStudy.entry` images before scrolling. Can you tell which item the exposed action belongs to? Check the initial scroll anchor and wrapping with long and short labels. Keep distinct hit areas and type sizes. Reload both widths after editing. A synchronized height change alone can be intentional. Inspect any `widthStudy.fit` trial separately.

For overlapping rows or a clipped expansion, try `reflowStudy:true` with a saved narrow replay. Compare both screenshots before adopting any CSS. The probe's trial does not edit the board. Make the smallest useful change to the editable layer and rerun all sizes.

For style drift, compare both element IDs and the reported properties at the cited frame. Keep the role shared and correct the common definition. Inspect low-specificity resets such as `:where(button)` and the actual label insets. Keep unavailable actions hidden throughout the flow.
