# Editorial Paper — Warm Print Craft (`editorial-paper`)

An editorial aesthetic inspired by fine technical print, architectural monographs, and calm human-first publishing. Composes cleanly with any platform pack (`web@wcag2.2`, decks, docs, diagrams).

## Aesthetic Invariants

1. **80/20 Warm Neutral Restraint:** Keep `~80%` of the canvas in warm paper (`#FAF9F5` / `#F2EFE8`) and deep slate ink (`#141413`). Spend terracotta (`#D97757`, or `#9F4428` for small accessible text) strictly on **1 primary focal action or key highlight** per view.
2. **Muted Morandi Semantics Only:** Secondary categories, tags, and chart series draw from quiet Morandi tones (Sage, Slate, Ochre, Clay) — never neon cyan, electric purple, or rainbow gradients.
3. **3-Voice Editorial Typography (`1.250` Major Third Scale & CJK/Latin Craft):**
   - **Modular Scale (`editorial-1250`, base `16–17px`):** Display `60/64px`, H1 `48/52px`, H2 `36–38/44px`, H3 `28–30/36px`, Quote `24/32px`, Body `16–17/26px`, Meta `13/20px`, Eyebrow `12/16px` (`+0.08em`).
   - **Serif Display (`--font-display`):** Editorial headlines, chapter titles, and pull quotes at calm **`400–500` weight** (`-0.025em` Latin / `-0.01em` CJK tracking, `text-wrap: balance`).
   - **Clean Sans (`--font-body`) with Latin-First Stack:** Always declare Latin sans/serif BEFORE CJK fonts (`"PingFang SC"`, `"Songti SC"`, `"Noto Sans CJK SC"`). Lock Latin body at `60–72ch` (`1.55–1.62` leading) and **CJK prose at `30–40 汉字/行` (`max-width: 38em`, `line-height: 1.72`, `letter-spacing: +0.015em`, small-text weight `<= 600`)** with `line-break: strict`, `hanging-punctuation: allow-end`, `text-spacing-trim: trim-start`, `text-autospace: normal`, and `font-feature-settings: "halt" 1`.
   - **Monospace Entity (`--font-entity`):** Identifiers, timestamps, table metrics, file paths, and version badges (`tabular-nums lining-nums`), separated by quiet `·` (`U+00B7`) metadata pauses.
4. **Zero Drop-Shadow or Gradient Bloat & `40–50%` Negative Space:** Separate layers through warm tonal shifts (`#FAF9F5` → `#F2EFE8` → `#FFFFFF`), generous whitespace (`>= 38%` editorial floor, `80–140px` chapter rhythm), and crisp `1px` warm hairlines (`--ep-hairline`) instead of heavy CSS `box-shadow` blobs, nested card-in-card borders (`<= 1`), or decorative `linear-gradient` backgrounds.
5. **High-Contrast Storage & Anchor Blocks:** Use deep `#141413` slate blocks sparingly as visual anchors (e.g., primary CTA pill, dark code callout, or persistent storage node in technical diagrams).
