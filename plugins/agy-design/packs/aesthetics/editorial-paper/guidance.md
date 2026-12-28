# Editorial Paper — Warm Print Craft (`editorial-paper`)

An editorial aesthetic inspired by fine technical print, architectural monographs, and calm human-first stationery. **Strict Domain Scope (Zero Cross-Domain Leakage):** Use ONLY for writing, knowledge bases, personal companions, technical docs, architectural monographs, and print decks/briefs. **STRICTLY FORBIDDEN** on hard-tech Developer APIs, Payment Infrastructure, Cloud/Compute Consoles, high-frequency Operations Paywalls, and Game UI (route those to `minimal-workbench`, `swiss-technical`, `luxury-commerce`, or `game-ui`).

## Aesthetic Invariants

1. **80/20 Warm Neutral Restraint & Warm-Stone Sidebar:** Keep `~80%` of the canvas in warm paper (`#FAF9F5` / `#F2EFE8`), secondary sidebars in warm stone (`--ep-sidebar: #F0EFEA`), and deep slate ink (`#141413`). Spend terracotta (`#D97757`, or `#9F4428` for small accessible text) strictly on **1 primary focal action or key highlight** per view.
2. **Muted Morandi Semantics Only:** Secondary categories, tags, and chart series draw from quiet Morandi tones (Sage, Slate, Ochre, Clay) — never neon cyan, electric purple, or rainbow gradients.
3. **3-Voice Editorial Typography (`1.250` Major Third Scale & CJK/Latin Craft):**
   - **Modular Scale (`editorial-1250`, base `16–17px`):** Display `60/64px`, H1 `48/52px`, H2 `36–38/44px`, H3 `28–30/36px`, Quote `24/32px`, Body `16–17/26px`, Meta `13/20px`, Eyebrow `12/16px` (`+0.08em`).
   - **Serif Display (`--font-display`):** Calm **`400–500` weight** (`-0.025em` Latin / `-0.01em` CJK tracking, `text-wrap: balance`).
   - **Clean Sans (`--font-body`) with Latin-First Stack:** Declare Latin BEFORE CJK (`"PingFang SC"`, `"Songti SC"`). Lock Latin body at `60–72ch` (`1.55–1.62` leading) and **CJK prose at `30–40 汉字/行` (`max-width: 38em`, `line-height: 1.72`, `letter-spacing: +0.015em`, small-text weight `<= 600`)** with `line-break: strict`, `hanging-punctuation: allow-end`, `text-spacing-trim: trim-start`, `text-autospace: normal`, and `font-feature-settings: "halt" 1`.
   - **Monospace Entity (`--font-entity`):** Identifiers, timestamps, file paths, and metrics (`tabular-nums lining-nums`), separated by quiet `·` (`U+00B7`) pauses.
4. **Explicit Container Split & Stationery Patterns:**
   - **Inset Grouped Quick-Switch Lists (`.ag-ep-inset-list`):** Use crisp `#FFFFFF` cards with text-aligned inset hairlines (`left: 52px`) for navigation/settings/recent-switch lists.
   - **Chromeless Open Warm-Paper Lists (`.ag-ep-open-list`):** Use **zero borders and zero dividers** directly on `#FAF9F5` paper for creation streams and active task flows.
   - **Middle Truncation (`.ag-ep-mid-truncate`):** Preserve file extensions and trailing version suffixes on long names (`Design_Spec_Overview_…_v4.md`).
   - **Rounded Tree Connectors (`└` / `╰`, `.ag-ep-tree-branch`):** Hang live micro-thumbnail document cards (`.ag-ep-micro-thumb`, e.g., `Document · Opened 16 hr ago`) directly off parent items instead of flat bullet links.
   - **Living Pre-Data Empty States (Ban Wireframe Dashed Boxes):** Render empty states with calm **living pre-data spatial previews** (translucent prompt over shaded preview curve/skeleton + clear plain-language explanation + primary CTA) instead of dated `1px dashed` empty boxes or glossy 3D clipart.
5. **Editorial Borderless / Open Table Grammar (`data-table-variant="editorial-open"` / `.ag-ep-open-table`):**
   - For 2–3 column prose/chat/status summaries, render **chromeless open tables**: NO outer card, NO header background fill, NO vertical borders, NO zebra striping, and **NO bottom border on the last row**.
   - Align **flush-left with surrounding prose** (`padding-inline-start: 0` on col 1), use `0.5px`/`1px` horizontal hairline row dividers, `16–24px` column gutters, bold-only headers (`600`), `12–16px` vertical row padding, and `text-align: left` + `vertical-align: top` natural wrapping.
6. **Zero Drop-Shadow Bloat, Focal Weight Balance & `40–50%` Negative Space:** Separate layers through warm tonal shifts (`#FAF9F5` → `#F0EFEA` → `#FFFFFF`), generous whitespace (`>= 38%` floor), and `1px` hairlines (`--ep-hairline`). Reserve deep `#141413` slate blocks sparingly — **never** let a massive dark code/terminal slab overpower a thin `400`-weight serif H1 or steal focal gravity off-center.
