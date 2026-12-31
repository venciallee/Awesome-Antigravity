# Scene verification

Keep the board ID, authored dimensions, camera, control IDs and test seed
stable for a repair. Fit the art inside the existing composition. For game
or motion boards with responsive controls, put `data-mobile-layout="reflow"`
on the outer HTML container. Size the canvas independently of the controls.
Inspect the 390px view after fitting, including touch targets and character
framing. A scaled 44px button can become unreadable. Check static graphics
inside the canvas visually. DOM geometry cannot verify hit regions there.

Use the native browser for exploration when present. Replay the decisive
journey locally. Include the actual concept and the finished board in
`design_probe` with layers [1,3] and saveDraft:true. Use existing IDs:

```json
{"boardIds":["concept","studio"],"saveDraft":true,"layers":[1,3],
 "playbackChecks":[
  {"boardId":"studio","click":"left","advanceMs":80,"changed":"stage",
   "region":{"x":0.54,"y":0.2,"width":0.36,"height":0.56},
   "scene":{"conceptBoardId":"concept","threshold":228}},
  {"boardId":"studio","click":"flag","advanceMs":80,"changed":"stage",
   "region":{"x":0.54,"y":0.2,"width":0.36,"height":0.56},
   "scene":{"threshold":228}}
 ]}
```

Choose a tight subject region, excluding overlays. Count fully opaque pixels
whose three channels meet the threshold. Use minBright or maxBright only for
a known test target and a fixed output resolution. A change is not a proof
of realistic reflection. In one trial hold the camera and exposure fixed,
move the reflected object only, then block one direct source in another
trial. Check a control region. For curved edges vary geometry and sampling
separately. Label missing controls and unavailable passes unverified.

Open the actual reference, time-stamped frame, and crop returned by the
probe. Compare silhouette, readable focal detail, material, light direction,
cast shadows, contact and occlusion. Independently judge each at normal
speed. Stop if the work is a static proxy, the main action is missing or
the brief requires a material the result fails to convey. Require an
independent review for formal delivery. A scene pair is evidence only.

Call design_probe again with baselineRunId and repeatBaseline:true only.
Report unexpected differences and incomparable sizes. For input repeat
neutral, early, held, released, late and immediate reversal from reset.
Within a recovery sequence never reset between a miss and the next hit.
Check release on pointer-up as well as key-up. Keep observed successes
separate from claims about how easy or enjoyable it is.
