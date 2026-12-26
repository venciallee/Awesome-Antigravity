---
name: design-motion-3d
description: >-
  Design timeline-based motion graphics, product explainer animations, and
  interactive 3D object/scene showcases (Three.js Plane 2 + headless Blender
  CLI pipeline) inside Antigravity Design. Use when creating animated videos,
  UI motion studies, kinetic typography, procedural 3D hardware/product models,
  or `.glb` turntable showcases. Do NOT use for static UI screens (use
  design-mobile-ue or design-web-proto) or slide decks (use design-deck-doc).
---

# Motion Graphics & 3D Design Workflow

Build deterministic, offline CSP-safe motion pieces and 3D product showcases inside Antigravity's unified `ui://design/canvas.html` studio.

## 1. Choose the Right Stage & Format

| Medium | Source File | Starter Component | Playbook |
|---|---|---|---|
| **Timeline Animation / Product Video** | `.design/boards/<id>.html` | `<ag-motion-stage>` + `<ag-sprite start end>` | [animated-video.md](./references/animated-video.md) |
| **Interactive 3D / Blender Showcase** | `.design/boards/<id>.scene.json` (+ optional `.design/assets/3d/<id>.glb`) | `<ag-three-stage scene-src="...">` | [three-blender-3d.md](./references/three-blender-3d.md) |

## 2. Hard Platform & CSP Rules

- **Zero External CDNs & Zero `eval()`**: Three.js is pre-bundled inside `ui://design/canvas.html` (Plane 2 single shared scissored `THREE.WebGLRenderer`). **NEVER** emit `<script src="https://unpkg.com/three...">`, inline `<script type="application/ag-three-scene">`, or Draco/KTX2 WASM decoders.
- **Declarative `.scene.json` + Uncompressed `.glb`**: Express 3D scenes declaratively in `.design/boards/<id>.scene.json` (camera, studio lighting preset, PBR materials, procedural primitives or `.design/assets/3d/<id>.glb` reference, turntable/keyframe tracks).
- **Deterministic Time & Camera Control**:
  - Motion boards must step purely from `t` via `stage.seek(ms)` so headless Chromium can capture exact frames without drift.
  - 3D stages support `setCamera({ position, target, fov })` and `renderFrame()` for multi-angle inspection and deterministic verification.
- **Graceful Engine Detection**: Call `design_doctor` (or `design_render_3d({ boardId, engine: "auto" })`) to check if local Blender CLI is installed; if absent, degrade seamlessly to Pure-Three.js `.scene.json` preview without erroring.

## 3. On-Demand References

- Timeline choreography, pacing & `<ag-motion-stage>`: [animated-video.md](./references/animated-video.md)
- Declarative Three.js `.scene.json` & Blender headless pipeline: [three-blender-3d.md](./references/three-blender-3d.md)
