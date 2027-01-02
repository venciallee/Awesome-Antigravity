# Interactive 3D (Three.js + Blender Headless) Playbook

AGY Design unifies **offline Three.js interactive staging** (Plane 2 of `ui://agy-design/canvas.html`) with an **optional headless Blender CLI pipeline** for complex procedural modeling and studio Cycles/EEVEE renders.

## 1. Declarative `.scene.json` Contract (CSP-Safe, Zero `eval`)

Store 3D boards at `.design/boards/<name>.scene.json` and bind them in `.design/canvas.json` (`renderMode: "webgl-3d"`):

```json
{
  "schemaVersion": 1,
  "boardId": "hero-device-3d",
  "background": "#FAF9F5",
  "lighting": "studio",
  "camera": { "position": [3.2, 2.1, 4.0], "target": [0, 0.5, 0], "fov": 38 },
  "controls": { "orbit": true, "turntableRpm": 3 },
  "assetGlb": "assets/3d/hero-device-3d.glb",
  "objects": [
    {
      "id": "chassis",
      "primitive": "rounded-box",
      "size": [1.6, 0.14, 1.0],
      "bevel": 0.04,
      "position": [0, 0.5, 0],
      "material": { "color": "#141413", "metalness": 0.82, "roughness": 0.24 }
    },
    {
      "id": "accent-ring",
      "primitive": "torus",
      "radius": 0.28,
      "tube": 0.035,
      "position": [0, 0.62, 0],
      "rotation": [1.5708, 0, 0],
      "material": { "color": "#D97757", "metalness": 0.35, "roughness": 0.32 }
    }
  ]
}
```

## 2. Two-Tier Engine Strategy (`design_render_3d`)

1. **Blender Installed (`engine: "auto"` -> `"blender"`)**:
   - Invokes `blender --background --factory-startup --python-exit-code 1 scripts/blender_runner.py` on `.design/boards/<name>.scene.json`.
   - Builds clean beveled procedural geometry, PBR shaders, studio 3-point lighting, exports an **uncompressed `.glb`** (`export_draco_mesh_compression_enable=False` so Three.js loads it without WASM decoders) to `.design/assets/3d/<name>.glb`, and renders multi-angle AgX studio PNGs to `.design/assets/3d/` next to the model as `<name>-<view>.png`.
2. **Blender Absent (`engine: "auto"` -> `"three"`)**:
   - Gracefully degrades with zero errors: Plane 2 renders the declarative `objects[]` primitives directly in the shared scissored `THREE.WebGLRenderer` with procedural `RoomEnvironment` IBL and optional Chromium snapshot capture.

Here `<name>` is the board's own file name from `boards/<name>.scene.json` — the id itself when it has only letters, digits, `-` and `_`, and a cleaned id with a hash otherwise (`v1.2` -> `v1-2-0e4f5bce`). Take output paths from the `renders` and `glbPath` fields that `design_render_3d` returns instead of building them from the id.

For an id without a saved scene, `design_render_3d` creates a starter scene, returns its path as `starterScene`, and says so in its answer: save the board with `design_upsert_board` first.

## 3. 3D Visual Craft Rules

- **Framing & Margins**: Keep the primary subject occupying `55%–72%` of the stage viewport (`camera.fov` between `30°–45°` to avoid wide-angle distortion).
- **Grounded Lighting**: Always pair key light + soft fill + rim highlight (or `"studio"` preset) plus subtle shadow catcher/contact grounding so objects never look like flat floating plastic.
- **Uncompressed `.glb` Limit**: Keep `.glb` meshes lightweight (`<= 2–4 MiB`, `< 50k` triangles) so chunked app-only RPC loading into the canvas stays snappy.
- **Verify Multi-Angle**: Inspect front, three-quarter, and top angles via `design_probe` / `design_render_3d` to catch inverted normals, clipped camera frustums, or zero-contrast silhouettes.
