# Inspect the rendered scene

Record the actual renderer, internal buffer dimensions, canvas pixels, display
dimensions and target device scale. Inspect the focal contour at presentation
size and at native resolution. Keep in-focus detail separate from deliberate
defocus, motion blur and pixel art. Look for shimmering in adjacent frames.

Use a diagnostic copy. Freeze camera, exposure, tone mapping, frame, seed and all
unrelated parameters. Change one thing at a time and retain matching views.

| Question | Change | Inspect |
|---|---|---|
| Soft edge or coarse geometry? | Increase internal sampling only. Separately change tessellation. | Silhouette steps, seams, normals and contact edges. Enlarging the displayed bitmap adds no detail. Retest frame time in real playback. |
| Scene reflection or painted patch? | Move a nearby object without blocking the lamp. | The reflected object should move relative to the highlight. Check a region away from that reflection as a control. |
| Direct light or environment? | Move a blocker across the light. Separately disable only the direct specular contribution. | Compare lit, occluded and relit views. Allow partial coverage of an area light. Indirect reflection need not vanish. |
| Metal, rough clay or glaze? | Vary roughness on identical geometry under the same light. | Highlight width, reflection clarity, grazing response and material recognition. Inspect the contact shadow and reflected surroundings. |
| Transparent material? | Use a reference grid, equal-index control and known flat interface first. | Check the direction of bending against Snell's law. A thick vessel needs both interfaces, curvature and the medium inside. Never claim refraction from an opaque object. |

Use available render passes to isolate a contribution. Mark unavailable passes
and mismatched viewpoints. Do not infer a physically based renderer from an
engine label. A change in pixel values is evidence of response, not proof of a
correct light path or a better-looking scene.

Sources: [image reconstruction](https://www.pbr-book.org/4ed/Sampling_and_Reconstruction/Image_Reconstruction),
[reflection and transmission](https://www.pbr-book.org/4ed/Reflection_Models/Specular_Reflection_and_Transmission).
