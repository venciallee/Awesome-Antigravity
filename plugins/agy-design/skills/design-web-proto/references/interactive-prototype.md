# Interactive Prototype Playbook

Use this playbook when the user needs a working, clickable HTML/CSS/JS prototype with real state transitions, form validation, filters, modals, drawers, or multi-step flows inside Antigravity's offline MCP App canvas.

## 1. CSP-Safe Local Interactivity Rules

Because Antigravity MCP Apps enforce `default-src 'none'` and discard browser storage on reload:
- **Zero External CDNs**: Write clean vanilla ES6+ JavaScript (or lightweight compiled component helpers) directly inside the board—never `<script src="https://unpkg.com/...">` or `@babel/standalone`.
- **Zero `localStorage` / `sessionStorage` / `eval()`**: Keep transient UI state (selected tab, filter query, open drawer, cart items) in module/closure memory (`const state = {...}`), and expose persistent design parameters (theme, density, feature flags, active scenario preset) via `.design/tweaks.json`.
- **Never Call `scrollIntoView()`**: Calling `scrollIntoView()` can hijack the outer canvas viewport scroll position. Scroll only explicit overflow containers via `container.scrollTo({ top, behavior: 'smooth' })`.

## 2. Prototype Completeness Checklist

Every interactive prototype should support realistic end-to-end user exploration:
1. **Stateful Controls**: Tabs switch panels, search/filter inputs actually filter the rendered list, sort buttons reorder rows, checkboxes update counters, and form submits validate fields and show inline confirmation or error states.
2. **Overlays & Modals**: Sheets, dialogs, and popovers open smoothly, trap or manage focus cleanly, and dismiss via close button, backdrop click, or `Escape` key.
3. **Cross-Board Navigation**: When prototyping multi-screen flows, tag transition triggers with `data-flow-to="<target-board-id>"` so both the canvas Flow Layer and standalone HTML export wire screen navigation automatically.
4. **Scenario Switcher via Tweaks**: Add a `scenario` segmented control in `.design/tweaks.json` (`"populated" | "empty" | "loading" | "error"`) so reviewers can inspect every edge state with one click at zero LLM cost.

## 3. Verification Hooks

- Give interactive buttons, tabs, inputs, and dialogs stable `data-ue-id` attributes and proper ARIA attributes (`role="tab"`, `aria-selected`, `aria-expanded`, `aria-label`) so Layer 3 CDP probes (`design_probe`) can verify keyboard navigation, click state transitions, and AX tree integrity.
