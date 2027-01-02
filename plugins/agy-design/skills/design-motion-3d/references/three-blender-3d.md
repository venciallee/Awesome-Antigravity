# Interactive 3D (Three.js + Blender Headless) Playbook

AGY Design unifies **offline interactive 3D staging** (Plane 2 of `ui://agy-design/canvas.html`) with an **optional headless Blender CLI pipeline** for complex procedural modeling and studio Cycles/EEVEE renders.

## 1. Declarative `.scene.json` Contract (CSP-Safe, Zero `eval`)

Store 3D boards at `.design/boards/<name>.scene.json` and bind them in `.design/canvas.json` (`renderMode: "webgl-3d"`):

```json
{
  "background": "#FAF9F5",
  "transparentBackground": true,
  "lightingPreset": "studio-3pt",
  "camera": { "position": [3.2, 2.1, 4.0], "target": [0, 0.5, 0], "fov": 38 },
  "autoRotate": true,
  "glbPath": "assets/3d/hero-device-3d.glb",
  "primitives": [
    { "id": "chassis", "kind": "rounded-box", "position": [0, 0.5, 0], "rotation": [0, 0, 0], "scale": [1.6, 0.14, 1.0], "color": "#141413", "metalness": 0.82, "roughness": 0.24 },
    { "id": "accent-ring", "kind": "torus", "position": [0, 0.62, 0], "rotation": [1.5708, 0, 0], "scale": [0.56, 0.56, 0.56], "tube": 0.035, "color": "#D97757", "metalness": 0.35, "roughness": 0.32 }
  ]
}
```

### Scene fields

| Field | Meaning | Unit / Format | Default |
|---|---|---|---|
| `background` | Stage backdrop color | 6-digit hex | omitted |
| `transparentBackground` | Transparent backdrop for `design_render_3d` pictures | boolean | unset (always set it) |
| `lightingPreset` | Lighting style name (e.g. `studio-3pt`, `cool-studio`) | string | omitted |
| `camera` | `{ position, target, fov }` camera framing | `[x, y, z]` scene units; `fov` in degrees | omitted |
| `autoRotate` | Turns the selected board on the canvas | boolean | on unless `false` |
| `glbPath` | Optional `.glb` model path, relative to `.design/` | relative path | omitted |
| `primitives` | List of 3D shapes in the scene | array | `[]` |

### Primitive fields

Axes follow Three.js (`y` is up).

| Field | Meaning | Unit / Format | Default |
|---|---|---|---|
| `id` | Unique part identifier | string | `part-1`, `part-2`, ... |
| `kind` | Shape: `box`, `rounded-box`, `sphere`, `cylinder`, `torus`, or `plane` | string (required) | `box` if unreadable |
| `position` | Part center `[x, y, z]` | scene units | `[0, 0, 0]` |
| `rotation` | Euler angles `[x, y, z]`, turned about `x`, then `y`, then `z` (`Rz·Ry·Rx`) | radians | `[0, 0, 0]` |
| `scale` | Full size along `x`, `y`, `z` (a `sphere` with `[1, 1, 1]` has diameter 1; a `cylinder` stands along `y`) | scene units | `[1, 1, 1]` |
| `color` | Surface base color | 6-digit hex | `#D97757` |
| `metalness` | Metallic factor | `0` to `1` | `0.15` |
| `roughness` | Surface roughness | `0` to `1` | `0.35` |
| `tube` | Tube radius (`torus` only) | scene units | `0.16` × the `x` scale |

- **Torus**: With zero rotation, a `torus` stands upright facing `+z` (its ring lies in the `x`–`y` plane). `scale` is the major diameter measured through the center of the tube, and `tube` is the tube radius in scene units (for example, `scale: [2, 2, 2]` with `tube: 0.25` measures `2.5 × 2.5 × 0.5`). Rotate `[1.5708, 0, 0]` to lay it flat.
- **Plane**: A `plane` is a thin sheet whose shortest side is at most `0.01` (when sides tie, `y` is the thin axis so it lies flat on the ground). Every reader draws it as a box of that size.

### What each renderer uses

- **Camera**: `camera.target` and `camera.fov` set the view on the canvas, and `fov` also sets the view for Blender pictures. `camera.position` is kept in the file, but no renderer uses it yet — choose render angles with `views` on `design_render_3d`.
- **Auto-rotate**: `autoRotate` turns the selected board on the canvas (on unless set to `false`).
- **Lighting**: `lightingPreset` is a name. `design_render_3d` always uses the same three-point studio light, and the offline preview tints the scene when the name contains `cool` or `cold`.
- **Transparency**: `transparentBackground` only affects pictures from `design_render_3d`. Always set it explicitly because the two engines differ when it is missing.
- **GLB model**: `glbPath` is relative to `.design/`. The canvas does not draw the `.glb` model; the offline HTML export includes it.
- **Simplified drawing**: The canvas draws `rounded-box` with sharp edges. Pictures rendered without Blender are a quick sketch that ignores rotation.

Scenes saved with other field names still load and are not rewritten; write new scenes in this format. A `rotation` with a value above `6.3` in magnitude is read as degrees, so keep radians within one turn. When `design_upsert_board` finds a shape or color it cannot read, it answers with a `SCENE_FORMAT` diagnostic.

## 2. Two-Tier Engine Strategy (`design_render_3d`)

1. **Blender Installed (`engine: "auto"` -> `"blender"`)**:
   - Reads `.design/boards/<name>.scene.json`, invokes `blender --background --factory-startup --python-exit-code 1 scripts/blender_runner.py` on a temporary copy in the format above, and leaves the saved file unchanged.
   - Builds clean beveled procedural geometry, PBR shaders, studio 3-point lighting, exports an **uncompressed `.glb`** (`export_draco_mesh_compression_enable=False` so Three.js loads it without WASM decoders) to `.design/assets/3d/<name>.glb`, and renders multi-angle AgX studio PNGs to `.design/assets/3d/` next to the model as `<name>-<view>.png`.
2. **Blender Absent (`engine: "auto"` -> `"three"`)**:
   - Gracefully degrades with zero errors: the canvas draws the `primitives` itself, and `design_render_3d` makes quick pictures with Chrome when it is installed.

Here `<name>` is the board's own file name from `boards/<name>.scene.json` — the id itself when it has only letters, digits, `-` and `_`, and a cleaned id with a hash otherwise (`v1.2` -> `v1-2-0e4f5bce`). Take output paths from the `renders` and `glbPath` fields that `design_render_3d` returns instead of building them from the id.

For an id without a saved scene, `design_render_3d` creates a starter scene, returns its path as `starterScene`, and says so in its answer: save the board with `design_upsert_board` first.

## 3. 3D Visual Craft Rules

- **Framing & Margins**: Keep the primary subject occupying `55%–72%` of the stage viewport (`camera.fov` between `30°–45°` to avoid wide-angle distortion).
- **Grounded Lighting**: Always pair key light + soft fill + rim highlight (or `"studio-3pt"` preset) plus subtle shadow catcher/contact grounding so parts never look like flat floating plastic.
- **Uncompressed `.glb` Limit**: Keep `.glb` meshes lightweight (`<= 2–4 MiB`, `< 50k` triangles) so chunked app-only RPC loading into the canvas stays snappy.
- **Verify Multi-Angle**: Inspect front, three-quarter, and top angles via `design_probe` / `design_render_3d` to catch inverted normals, clipped camera frustums, or zero-contrast silhouettes.
