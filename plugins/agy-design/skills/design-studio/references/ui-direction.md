# UI direction and craft

## Before picking a visual system

For an open brief, first decide what the audience should notice, feel and do. Keep platform, accessibility, content, viewport and supplied brand fixed. Delay the aesthetic pack until you can explain why it helps. The table below is a set of possibilities, never a default mapping. A custom system is valid.

Explore two independent directions at actual use size. Change the organizing idea, reading order, typography, scale and treatment of the subject, not just the palette. Give one a clear object or expressive visual metaphor and the other an action or consequence. Preserve the same information and working controls. If rendering a single deliverable, resolve the alternatives into one coherent direction before output.
Use references to study relationships rather than copy a layout. Choose one signature detail grounded in the content, carry it into the next state, and remove competing ornament. Treat alignment, rhythm, negative space, type details and interaction feedback as part of the concept. Do not put the brief, a design rationale or accessibility implementation notes on the customer surface.

Respect the user's reference, brand and project tokens. Capture missing palette, type, spacing, material and radii in `customSpec`. If the style is open, compare 2–3 distinct compositions before committing to a system. Promote the chosen exploration with `design_promote_exploration`. Choose at most one aesthetic pack alongside the platform pack.

| Scenario | Direction |
|---|---|
| Developer tools, cloud consoles, payments | `minimal-workbench` or `swiss-technical`, crisp sans, monochrome actions, fine dividers, `pro-1125` or `balanced-1200` |
| Writing, notes, knowledge | `editorial-paper` or `warm-async-workspace`, warm paper, open lists, `editorial-1250` |
| Wellness, travel, outdoor | `organic-lifestyle`, linen surfaces, photographic hero, 18–24px radii and generous space |
| Premium commerce or hardware | `luxury-commerce`, monochrome surfaces, directional lighting, strong display type |
| Learning, social, music, campaigns | `expressive-consumer` or `dribbble-craft`, one bold focal point, labeled icons, value before payment |
| Trading, finance, telemetry | `swiss-technical`, aligned tabular numbers, no wrapping short values, restrained status colors |
| Game UI, RPG, cozy sim, tactical HUD | `game-ui`, choose a matching art direction from the pack. Avoid generic utility chrome and `editorial-paper`. |

For game characters, items and sprites, use `image-generator` and save assets to `.design/assets/`. Respect host approvals. Send only a generic visual brief. Keep private data, code, local paths and unrequested screenshots out of online tools. Use local artwork or `<ag-image-slot>` for missing illustrations. Avoid hand-drawn complex SVG scenes and repeated placeholder sprites.

## Check the result

- Use `var(--*)` and extend sparse palettes in `oklch()`. For restrained professional UIs, let neutral tones and fine dividers cover most of the surface. Use a monochrome primary action or one small accent. Avoid default purple/cyan gradients, neon themes, colored card stripes and nested cards.
- Build depth with subtle rim lighting, contact shadows and recessed controls. Keep native proportions. Distinguish display, body and metadata (e.g. 30–34, 15–16 and 12–13px on mobile). Check CJK wrapping. Use emoji as icons only when part of the brand.
- Keep the primary action clear. On marketing pages use the brand, 3–5 links, quiet sign-in and one primary action. Limit competing actions above the fold to two. Remove duplicated metrics, invented KPIs, filler, prompt text and viewport labels. Check that totals match rows.
- Use tactile press feedback, spring transitions and reduced-motion fallbacks. Describe only animations and interactions that actually work.
