# Offline 3D scenes

Use an editable scene board for a still product study. An interactive animation
needs a playable controller and timed evidence. An offline scene snapshot on its
own cannot establish that the motion works.

## Declarative scene

Save through the board API with platform `3d` and a `sceneJson` object:

```json
{
  "schemaVersion": "1.0",
  "id": "study",
  "background": "#1b2130",
  "lightingPreset": "studio-3pt",
  "camera": {"position":[2.8,2,4.6],"target":[0,0.5,0],"fov":38},
  "primitives": [
    {"id":"body","kind":"rounded-box","position":[0,0.5,0],"scale":[1.5,1,1],"color":"#374455","metalness":0.8,"roughness":0.24},
    {"id":"ring","kind":"torus","position":[0,1.14,0],"scale":[0.38,0.38,0.38],"rotation":[90,0,0],"color":"#d97757","metalness":0.4,"roughness":0.3}
  ]
}
```

Use box, rounded-box, sphere, cylinder, torus or plane. Specify rotations in
degrees, material values between 0 and 1 and six-digit hexadecimal colors.
For a close-up, check the smallest bevel at actual output resolution.

## Render and inspect

1. Call `design_render_3d` with the board ID and views such as
   `["hero","front","side","top"]`. With Blender available the automatic
   path invokes the local runner. Check returned files before claiming an
   export. Keep GLB geometry uncompressed for portable inspection.
2. Without Blender the local WebGL2 path draws up to 24 procedural primitives
   with a depth trace, approximate studio illumination, shadows and one
   secondary reflection. Use `engine: "three"` for the separate offline
   Three.js renderer with room lighting. To inspect a GLB file use
   `modelPath: "assets/3d/study.glb"` with that engine. Require a self-contained
   GLB 2.0 mesh under the active design, at most 16 MiB, with embedded resources.
   The procedural WebGL2 preview does not load GLB meshes or solve refraction, caustics or multiple
   bounces. Report missing evidence for unsupported effects.
3. When Chromium cannot draw the scene, only HTML is available. Never use
   that status as evidence of a rendered frame. Check the chosen views for
   clipping, support, local reflections, and changes when one light or object
   moves. For physical reference renders use the actual Blender output when
   available. Record the backend and any limitations.

Read the board's saved path from the manifest. Non-ASCII IDs and IDs that
collide after cleaning can have hashed filenames. Use the returned `renders`
and `glbPath` fields for outputs. If `starterScene` is present, the tool
created a new example scene. Save the intended scene through
`design_upsert_board` before judging it.
