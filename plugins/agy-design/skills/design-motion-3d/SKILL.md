---
name: design-motion-3d
description: >-
  Create AGY Design character animation, CG shots, motion graphics, UI animations, explainer videos, 3D product scenes and GLB turntables with Three.js or Blender.
---

# Motion Graphics & 3D Design Workflow

Build deterministic, offline CSP-safe motion pieces and 3D product showcases inside Antigravity's unified `ui://agy-design/canvas.html` studio.

Follow the [shared board workflow](../design-studio/references/boards.md) for project selection, safe edits, verification and handoff. If already loaded, continue from the current step.

Use design_list_packs with scene cg for an acting or camera choice. Use game for a playable action. For Chinese briefs request quality:"scene" at the relevant stage. Test contact through adjacent frames. Assess tension, release and player control in real time. Record physical feedback as unverified until tried on a supported device. Keep a gameplay camera distinct from a cinematic cut. Compare the first move, contact and recovery of the actual subject under the intended lighting with the selected direction.

For an explicit Remotion deliverable load the `remotion` practice. Use [the frame handoff](./references/remotion.md). Keep other motion tasks in the current editor.

## Direct the action

In a wide shot, keep the face, hands and soles clear of the set at the turning point. Keep a patch of ground below the character. On a close-up, let the viewer see what triggered the reaction. Compare the two strongest expressions with labels covered. Use one intention across brows, upper and lower lids, cheeks, mouth, neck and shoulders. Give the audience time to see the change.

Keep the eyes on the established target while the head follows and the expression changes. Preserve the support, grip and handoff poses. For an expressive performance, stage the impulse, the attempt to control it and what remains. Check the silent face with the take name hidden, then recheck the whole body. For a time limit follow the [deadline workflow](../design-studio/references/playable-review.md#finish-within-a-timed-run).

For a control or transition in a working UI, use [motion and touch](../design-studio/references/ui-craft.md#motion-and-touch-in-a-working-preview) with the matching web or mobile workflow. Test actual input and interruption. Reserve timeline stages for timed deliverables.

For stateful demonstrations, drive attached parts and live labels from the same current progress. Inspect an intermediate pose, reverse before arrival and compare both sides of the change. Check the settled pose and clear superseded completion cues. Keep a displayed goal distinct from a measured current value.

For character shots, follow [character performance](../design-studio/references/character-performance.md) when blocking and checking the final render. Let the action set the timing of the face and body. Reserve title and UI timings for graphics.

For action shots, block the full body and its supports in the first saved take. Scrub backward to contact and forward through release. Compare world and screen positions across cuts. For a lighting-only revision, keep the camera, pose tracks, materials, controls and UI styling fixed. Change the light, compare matched frames and check the saved scene diff.

For game work use [interactive world direction](../design-studio/references/game-direction.md). For other motion work compare the intended first read with a silent pass at normal speed. Preserve the subject through cuts and recompose narrow crops around the action. Each transition should show causality, focus or a change of scale. Compare the start, maximum extension, contact and release with the same camera before testing an alternate angle. Inspect the entire sequence for flicker or discontinuities.

## 1. Choose the Right Stage & Format

| Medium | Source File | Starter Component | Playbook |
|---|---|---|---|
| **Timeline Animation / Product Video** | `.design/boards/<id>.html` | `<ag-motion-stage>` + `<ag-sprite start end>` | [animated-video.md](./references/animated-video.md) |
| **Interactive 3D / Blender Showcase** | `.design/boards/<id>.scene.json` (+ optional `.design/assets/3d/<id>.glb`) | `<ag-three-stage scene-src="...">` | [three-blender-3d.md](./references/three-blender-3d.md) |

## 2. Hard Platform & CSP Rules

- **Zero External CDNs & Zero `eval()`**: Three.js is pre-bundled inside `ui://agy-design/canvas.html` (Plane 2 single shared scissored `THREE.WebGLRenderer`). **NEVER** emit `<script src="https://unpkg.com/three...">`, inline `<script type="application/ag-three-scene">`, or Draco/KTX2 WASM decoders.
- **Declarative `.scene.json` + Uncompressed `.glb`**: Express 3D scenes declaratively in `.design/boards/<id>.scene.json` (camera, studio lighting preset, PBR materials, procedural primitives or `.design/assets/3d/<id>.glb` reference, turntable/keyframe tracks).
- **Deterministic Time & Camera Control**:
  - Motion boards must step purely from `t` via `stage.seek(ms)` so headless Chromium can capture exact frames without drift.
  - 3D stages support `setCamera({ position, target, fov })` and `renderFrame()` for multi-angle inspection and deterministic verification.
- **Graceful Engine Detection**: Call `design_doctor` (or `design_render_3d({ boardId, engine: "auto" })`) to check if local Blender CLI is installed; if absent, degrade seamlessly to Pure-Three.js `.scene.json` preview without erroring.

## 3. On-Demand References

- Timeline choreography, pacing & `<ag-motion-stage>`: [animated-video.md](./references/animated-video.md)
- Declarative Three.js `.scene.json` & Blender headless pipeline: [three-blender-3d.md](./references/three-blender-3d.md)

At final size verify the direction of gaze from pupil travel before the head turn and from the silhouette after it. Preserve the grip and support poses in that framing. A body may compress on landing while input is already active. Show enough space for a released hand or claw to open before it leaves the shot.
