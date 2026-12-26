# Editorial Paper — Warm Print Craft (`editorial-paper`)

An editorial aesthetic inspired by fine technical print, architectural monographs, and calm human-first publishing. Composes cleanly with any platform pack (`web@wcag2.2`, decks, docs, diagrams).

## Aesthetic Invariants

1. **80/20 Warm Neutral Restraint:** Keep `~80%` of the canvas in warm paper (`#FAF9F5` / `#F2EFE8`) and deep slate ink (`#141413`). Spend terracotta (`#D97757`, or `#9F4428` for small accessible text) strictly on **1 primary focal action or key highlight** per view.
2. **Muted Morandi Semantics Only:** Secondary categories, tags, and chart series draw from quiet Morandi tones (Sage, Slate, Ochre, Clay) — never neon cyan, electric purple, or rainbow gradients.
3. **3-Voice Typographic Hierarchy:**
   - **Serif Display (`--font-display`):** Editorial headlines, chapter titles, pull quotes (`-0.02em` tight tracking).
   - **Clean Sans (`--font-body`):** Body paragraphs (`60–72ch` measure, generous `1.55–1.65` leading).
   - **Monospace Entity (`--font-entity`):** Identifiers, timestamps, table metrics, file paths, and version badges (`tabular-nums`).
4. **Zero Drop-Shadow or Gradient Bloat:** Separate layers through warm tonal shifts (`#FAF9F5` → `#F2EFE8` → `#FFFFFF`), generous whitespace, and crisp `1px` warm hairlines (`--ep-hairline`) instead of heavy CSS `box-shadow` blobs or decorative `linear-gradient` backgrounds.
5. **High-Contrast Storage & Anchor Blocks:** Use deep `#141413` slate blocks sparingly as visual anchors (e.g., primary CTA pill, dark code callout, or persistent storage node in technical diagrams).
