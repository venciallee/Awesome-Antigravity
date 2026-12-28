# Slide Deck Craft Playbook (`1280×720`)

## 1. Establish a Slide System Up Front

Before authoring slides, commit to a cohesive system (using `.design/tokens.css` or an aesthetic pack like `aesthetics/editorial-paper` or `aesthetics/swiss-technical`):
- **Max 2 Background Families**: One primary light/warm-paper surface for content slides + one contrasting dark/accent surface reserved for the title slide, section dividers, or 1–2 dramatic callout slides.
- **One Claim Per Slide**: Every slide answers a single question or advances one clear takeaway in the headline (`"Latency dropped 62% after edge caching"`, NOT `"Latency Overview"`).
- **Visual Rhythm & Variety (Archetype #12 Six-Layout Grammar)**: Never repeat the same 3-column bullet card slide back-to-back. Pull from Archetype #12 in `templates/ue-spec/layout-archetypes-12.json` (`1152×624px` safe box, `12-col / 24px` gutter, `35–45%` negative space): **12a Cover (`8fr/4fr`)**, **12b Big KPI Hero (`84–112px` `tabular-nums`)**, **12c Split Visual (`45/55`)**, **12d 3-Col Comparison** (no nested card-in-card), **12e Architecture Diagram Stage** (`<= 9` primary SVG nodes), and **12f Editorial Quote**.

## 2. Typography & Scale at `1280×720` (`deck-1333` Scale & CJK/Latin Rules)

Because `1280×720` maps at exact `9525 EMU/px` onto widescreen `13.333" × 7.5"` PowerPoint slides (`1px = 0.75pt`), apply `data-type-scale="deck-1333"` (`1.333` Perfect Fourth, base `18px`) from `templates/ue-spec/typography-scales-cjk.css`:
- **Big KPI / Cover Title**: KPI `72–112px` (`tabular-nums`, `-0.035em`), Cover `56–64px` (`42–48pt`), bold, tight `-0.03em` tracking.
- **Slide Headline**: `32–42px` (`24–31.5pt`), `text-wrap: balance`, 1–2 lines max.
- **Body / Key Points**: **`18–24px`** (`13.5–18pt`), max 3–5 concise items per slide (`line-height: 1.45–1.55` Latin / `1.65–1.75` CJK, Latin-first font stack).
- **Captions / Footnotes / Axis Labels**: **`>= 14px`** (`10.5pt` hard floor—never `10–12px`!).
- **Safe Margins & Guardrails**: Keep all text and charts inside the `64px` H / `48px` V inset frame (`x: 64..1216`, `y: 48..672`) and respect `layoutAndTypographyGuardrails` (see [layout-grids-typography.md](../../design-web-proto/references/layout-grids-typography.md)).

## 3. PPTX-Editable Friendly Authoring

When the deck may be exported with `design_export({ format: "pptx-editable" })`:
- Prefer crisp DOM text, CSS Flexbox/Grid layouts, simple SVG diagrams (`<path>`, `<rect>`, `<line>`), solid fills, and linear gradients.
- Avoid heavy `backdrop-filter`, complex CSS `clip-path` polygons, or CSS `filter: drop-shadow(...)` on text blocks—the exporter must selectively rasterize those layers instead of emitting native editable PowerPoint shapes.
- Put each slide as a direct `<section data-ue-id="slide-01">` child inside `<ag-deck-stage width="1280" height="720">`.
- Include `<script type="application/json" id="speaker-notes">["Slide 1 script...", ...]</script>` **only** when the user explicitly requests speaker notes.
