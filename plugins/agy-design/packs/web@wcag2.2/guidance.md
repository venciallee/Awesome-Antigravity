# Modern Responsive Web & WCAG 2.2 AA (`web@wcag2.2`)

Use `<ag-web-shell>` (`1440×900px` Desktop / `834px` Tablet / `390px` Mobile) with `data-platform="web"`.

## Core Engineering & Accessibility Rules

1. **Responsive Grid & `@container` Queries:** Structure layouts on **12 cols (`>= 1024px`) / 8 cols (`640–1023px`) / 4 cols (`< 640px`)** and adapt components via `@container (min-width: ...)` so boards reflow cleanly inside split panes and `320px` WCAG 1.4.10 Reflow tests with zero horizontal scroll.
2. **Dynamic Viewport Safety (Ban Raw `100vh`):** Always use `100dvh`, `100svh`, or `100cqh` — never unguarded `100vh` (which clips sticky CTAs behind mobile browser toolbars).
3. **Typography, Measure & Input Zoom Guard:** Cap long-form prose at **`60–75ch`** (`line-height: 1.5–1.65`). Keep body copy `16px` (`14px` floor for dense SaaS tables), hard micro floor `>= 12px`, and **`>= 16px` on `<input>`/`<select>`/`<textarea>`** to prevent mobile browser auto-zoom.
4. **WCAG 2.2 AA Contrast & APCA:** Enforce `>= 4.5:1` for normal text, `>= 3.0:1` for large text (`>= 24px` regular / `>= 18.67px` bold) and non-text UI borders/icons/focus rings (`SC 1.4.11`), targeting `APCA Lc >= 60` for body copy.
5. **Keyboard, Semantics & Focus Visibility:** Use native `<a href>` (preserving Cmd/Ctrl+Click & URL state) and `<button type="button">`; never use positive `tabindex > 0`. Always style `:focus-visible` (`>= 2px` outline, `>= 3:1` contrast), set `scroll-padding-top` (`SC 2.4.11` Focus Not Obscured), and satisfy `SC 2.5.8` target size (`>= 24×24px` AA; `>= 44×44px` on touch/coarse pointers).
6. **Web Authenticity:** Gate hover-only reveals with `@media (hover: hover) and (pointer: fine)` and never hide essential actions behind hover. Never render fake iOS status bars, Home Indicators, or mobile bottom tab bars inside a desktop browser viewport.

## Navigation and hierarchy

- Match the navigation to real destinations and the reading order. Include sign-in only for an actual account flow. Preserve the route to secondary destinations on narrow screens. Test the last item with the keyboard and any sticky controls present.
- Give the main decision priority. If a repeated entry saves a long return scroll, keep its label, destination and selected state consistent. Avoid competing solid actions and duplicate navigation clutter. Respect configured CTA limits.
- Keep promises verifiable. Reject fake status indicators, duplicated claims, conflicting totals, prompt text and debugging labels. Keep short KPI numerals and units together (`TYPE-KPI-WRAP-01`).
- Use the project's brand, content and access needs to choose emphasis. A dominant image, an isolated text group or a live result can each lead. Check that secondary material still reads at actual size.

## State and feedback

- Pair color with an explicit label, numeral, distinct shape or other accessible cue. Test contrast across states. Preserve axes, units and focal values in data views.
- Show what a control affects. Keep the pointer target stable, provide keyboard and touch access, and verify selection after rapid reversal. Preserve the same information when motion is reduced.
- Explain empty and error states with an accurate cause and an available next step. Distinguish sample data from real results. Keep recovery in context.
