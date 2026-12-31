---
name: design-web-proto
description: >-
  Create AGY Design websites, responsive apps, SaaS dashboards, landing pages, wireframes, storyboards and interactive web prototypes.
---

# Web Frontend, Wireframe & Interactive Prototype Workflow

For a product UI request routed through /design, follow the studio loop once. Stop here unless the loop left a specific web decision open. For direct invocations continue below.

Build crisp, accessible, CSP-safe web interfaces and clickable prototypes inside `<ag-web-shell>` or `<ag-window-frame>`.

Follow the [shared board workflow](../design-studio/references/boards.md) for project selection, safe edits, verification and handoff. If already loaded, continue from the current step.

## Direct the decision

Use [art direction](../design-studio/references/taste.md) for new work. For a new design, redesign or craft review, read the matching page guide before laying out the page:

- **Dashboards, consoles and monitoring workbenches**: [dashboard.md](./references/dashboard.md). Compare an evidence-first view with a decision-first view. Give density a purpose.
- **Landing pages, marketing sites and editorial launches**: [landing-page.md](./references/landing-page.md). Test an unaided first read of audience, promise and next step. For interactive claims, let visitors try the relevant action. For a static brief, show the evidence in the requested still.
- For a landing page featuring a dashboard, use the landing guide for the page and the dashboard checks for the visible data.

On a workbench make the affected object, measured difference, consequence and next action readable in that order. Keep a single source of truth for the list, selection, detail, totals, preview and undo. A filtered-out selection must not remain silently actionable.

For an interactive metaphor, test two inputs that produce meaningfully different outcomes. A diagram that promises to explain a cost should reveal which part changed and how the total follows. If an illustration only signals mood, keep it subordinate to the working example. Preserve that example near the promise on narrow screens.

For interactive flows, replay the applicable steps with a non-default object by keyboard. Change sort, filter to zero, clear, retry a partial failure and undo. Check identifiers, focus and stale async responses. After undo or revocation, recheck already open receipts, copied-status labels, exports and audit details. Retain the historical event while invalidating any current approval. Compare wide and narrow views with the same content. Preserve context, full values and access to code at 200% zoom. Avoid copying a desktop panel stack onto a narrow viewport.

For an open decision use design_list_packs with scene web. Tie an expressive material to the product's subject. Use one composition study for reading order and a separate control study only where needed. For an existing reference follow [reference priority](./references/reference-priority.md). Evaluate task accuracy, visual quality and reference match separately.

For modern CSS or a browser support question, request the `web` practice. For an access review select `accessibility`. Mark the intended initial Tab stops with `data-keyboard-check` and stable data-ue-id values on the focusable elements. Run the full probe and review its keyboard sample. Use at most 16 targets in the first 24 stops. Exercise Enter, Escape, the focus ring and any dynamic controls separately. Use narrowReplay on the first interaction check to repeat the sequence at 320px with normal and double text on a reflowing web board.

## Check the object and its controls

Derive a recognizable interaction or visual structure from the object being changed. Keep its identity when the view reflows. Count or trace the rendered marks against the actual records, including the return state. Avoid separate hard-coded drawings for each answer.

Provide immediate local press feedback on every enabled action. In HTML, explicitly style the native button's `:active` state, distinct from `:hover`, `:focus-visible` and persistent selection. Ensure it still wins while selected. Commit a standard button on native activation. Test dragging off and releasing, keyboard activation and reduced motion. Keep the response visible without requiring movement.

For meaningful animated changes follow [motion and touch](../design-studio/references/ui-craft.md#motion-and-touch-in-a-working-preview). Keep live values with moving geometry and suppress stale completion on reversal.

## 1. Bind Platform & Aesthetic Packs

- Always bind `web@wcag2.2` in `.design/canvas.json` (`activePacks`).
- For new work or craft review, apply [UI craft](../design-studio/references/ui-craft.md) to the render and the action that carries the promise. For an open direction read [web art direction](./references/frontend-aesthetics.md). Use the project system or choose at most one compatible aesthetic pack after comparing compositions.

## 2. Choose the Right Fidelity & Starter

| Task | Starter Component | Primary Reference |
|---|---|---|
| Low-fi layout & flow exploration | `<ag-flow-canvas>` + monochrome wireframe boards | [wireframe-storyboard.md](./references/wireframe-storyboard.md) |
| High-fidelity product / landing UI | `<ag-web-shell viewport="desktop-1440">` or `<ag-window-frame chrome="browser">` | [hi-fi-design.md](./references/hi-fi-design.md) |
| Clickable multi-state web prototype | `<ag-web-shell>` + pure declarative view (`data-action` / `data-ue-id`) + separated `.design/logic/<id>.js` + `.design/tweaks.json` | [interactive-prototype.md](./references/interactive-prototype.md) |
| AI-powered UX prototype (chat/copilot/search) | `<ag-web-shell>` + local deterministic mock fixtures | [ai-api-in-prototypes.md](./references/ai-api-in-prototypes.md) |

## 3. Non-Negotiable Web Guardrails

- **Container Queries Over Raw Viewport Media**: Wrap responsive rules in `@container` (supported by `<ag-web-shell>` and auto-transformed by the 6-stage compiler) so boards reflow faithfully on the infinite canvas.
- **Layout Archetypes & Hierarchy Ceilings**: Use the 12 production archetypes as starting points in `templates/ue-spec/layout-archetypes-12.json` (Bento 2.0, `38/62` AI split, 3-pane workbench, 3-col docs, `5fr/7fr` hero, single-col form, sticky table) and enforce `layoutAndTypographyGuardrails` — **never use `grid-auto-flow: dense`**, keep nested bordered cards `<= 1`, solid primary CTAs `<= 1`, and badges/card `<= 2`. Enforce **`HIER-AXIS-01`** (stacked cards/sections share one outer and inner horizontal padding rail, `<= 3.5px` drift) and **`HIER-HOLLOW-01`** (inspect unexplained gaps for missing content, collapsed previews or displaced actions). Preserve intentional space. Do not invent filler to occupy it.
- **Modular Type, Tables & CJK/Latin Craft**: Use the project scale or start with a 4px-snapped modular scale from `templates/ue-spec/typography-scales-cjk.css` with **Latin-first font stacks**, `:lang(zh)` `1.65–1.80` line-height and `38em` measure, and `1.35×` `rem` zoom resilience. For tables, pick the matching variant in `templates/ue-spec/tables-3-archetypes.css`: `editorial-open` (chromeless 2–3 col booktabs tables flush-left with prose), `saas-operational` (4–8 col sticky hairline tables with opaque `color-mix()` sticky fills, right-aligned `tabular-nums`, `7px` status dots, zero zebra stripes), or `editable-grid`. Use **Middle Truncation**, `└/╰` tree connectors, and **Dashed Quiet Box** empty states in editorial/workbench flows.
- **Zero Raw `100vh`**: Use `100%`, `100cqh`, or `100dvh`/`100svh` so mobile/desktop browser toolbars never clip bottom actions.
- **No Title Splash Screens**: Prototypes land directly on the product UI centered/filled cleanly in the viewport.
- **Accessibility & Contrast**: Enforce WCAG 2.2 AA (`4.5:1` body, `3:1` large text & UI controls), visible `:focus-visible` rings, semantic `<button>`/`<nav>`/`<main>` landmarks, and `>= 16px` mobile form inputs.

## 4. On-Demand References

- Bold art direction outside existing brands: [frontend-aesthetics.md](./references/frontend-aesthetics.md)
- Dashboards, consoles and data-dense workbenches: [dashboard.md](./references/dashboard.md)
- Landing pages, marketing sites and launch heroes: [landing-page.md](./references/landing-page.md)
- High-fidelity codebase-grounded UI: [hi-fi-design.md](./references/hi-fi-design.md)
- Low-fi wireframes & storyboards: [wireframe-storyboard.md](./references/wireframe-storyboard.md)
- Stateful clickable prototypes: [interactive-prototype.md](./references/interactive-prototype.md)
- Local deterministic AI UX simulation: [ai-api-in-prototypes.md](./references/ai-api-in-prototypes.md)
- Responsive grid & WCAG 2.2 checklist: [web-wcag.md](./references/web-wcag.md)
- 12 layout archetypes, Dribbble 10 craft levers, 3 table archetypes, CJK+Latin CSS & guardrails: [layout-grids-typography.md](./references/layout-grids-typography.md)

Run `design_probe` and complete the shared board verification, including P0/P1 repairs.
