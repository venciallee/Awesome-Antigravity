# Developer Handoff, Figma & Canva Interop Playbook

## 1. Coding-Agent Handoff Bundle (`format: "handoff"`)

Generates `<workspace>/.design/handoff/` so any Antigravity coding agent (or engineer) can implement the approved UE directly into production code with zero guesswork:

```text
.design/handoff/
├── MANIFEST.json         # Board list, activePacks, target frameworks, timestamps
├── SPEC.md               # Concise implementation spec: screens, states, interactions, accessibility notes
├── tokens/
│   ├── tokens.json       # W3C DTCG 2025.10 canonical tokens
│   ├── tokens.css        # CSS custom properties (light + dark)
│   ├── tailwind-theme.css# Tailwind v4 @theme block
│   ├── DesignTokens.swift# SwiftUI Color/Font/Spacing helpers
│   └── DesignTokens.kt   # Jetpack Compose Material 3 Color/Typography/Shape tokens
├── flows.json            # Screen-to-screen navigation graph + conditional branches[]
├── geometry/             # Per-board data-ue-id bounding-box & computed-style maps (*.map.json)
└── screenshots/          # 2x DPR PNG reference captures (when Chromium is available)
```

Before finalizing handoff, run `design_sync_check` so `.design/DESIGN-SYNC.md` clearly highlights any new tokens that need to be added to the repo's existing theme files.

## 2. Free-Tier Figma Interop (`figma-svg` & `figma-ir`)

Antigravity Design avoids paid Figma Enterprise REST write APIs and fragile clipboard reverse-engineering by offering two deterministic local paths:
1. **Instant Layered SVG (`format: "figma-svg"`)**: Resolves all `var(--*)` tokens to concrete colors/dimensions and wraps every semantic element in `<g id="ue-...">`. Drag-and-drop directly onto any Figma canvas.
2. **Native Auto Layout + Variables (`format: "figma-ir"` + `figma-bridge/`)**:
   - Export `.design/handoff/figma-ir.json` capturing Flexbox/Auto Layout direction, gap, padding, alignment, typography, fills, strokes, radii, and DTCG variable bindings.
   - In Figma Desktop, load `plugins/antigravity-design/figma-bridge/manifest.json` via **Plugins -> Development -> Import plugin from manifest**, run **Antigravity Design Bridge**, and select `figma-ir.json` to create native editable Auto Layout `FRAME`, `TEXT`, SVG icon nodes, and Figma Variables.

## 3. Canva Interop (Zero Paid API Required)

Export decks via `format: "pptx-editable"` or documents/fliers via `format: "pdf"`, then upload the resulting `.pptx` or vector `.pdf` directly into Canva (**Upload -> Import file**) where Canva converts native OOXML/PDF shapes and text runs into editable Canva elements.
