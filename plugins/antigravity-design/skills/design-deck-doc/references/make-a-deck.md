# Slide Deck Craft Playbook (`1280×720`)

## 1. Establish a Slide System Up Front

Before authoring slides, commit to a cohesive system (using `.design/tokens.css` or an aesthetic pack like `aesthetics/editorial-paper` or `aesthetics/swiss-technical`):
- **Max 2 Background Families**: One primary light/warm-paper surface for content slides + one contrasting dark/accent surface reserved for the title slide, section dividers, or 1–2 dramatic callout slides.
- **One Claim Per Slide**: Every slide answers a single question or advances one clear takeaway in the headline (`"Latency dropped 62% after edge caching"`, NOT `"Latency Overview"`).
- **Visual Rhythm & Variety**: Never repeat the same 3-column bullet card slide back-to-back. Alternate across: bold title hero, 2-column visual + takeaway, large metric anchor + sparkline/chart, clean architectural SVG diagram, comparison table, and full-bleed `<ag-image-slot>` split.

## 2. Typography & Scale at `1280×720`

Because `1280×720` maps at exact `9525 EMU/px` onto widescreen `13.333" × 7.5"` PowerPoint slides (`1px = 0.75pt`):
- **Hero / Section Title**: `48–64px` (`36–48pt`), bold, tight `-0.025em` tracking.
- **Slide Headline**: `32–40px` (`24–30pt`), 1–2 lines max.
- **Body / Key Points**: **`18–24px`** (`13.5–18pt`), max 3–5 concise items per slide, generous line height (`1.35–1.5`).
- **Captions / Footnotes / Axis Labels**: **`>= 14px`** (`10.5pt` hard floor—never `10–12px`!).
- **Safe Margins**: Keep all text and charts inside a `56–64px` inset frame (`x: 64..1216`, `y: 48..672`) so projectors and PPTX margins never clip content.

## 3. PPTX-Editable Friendly Authoring

When the deck may be exported with `design_export({ format: "pptx-editable" })`:
- Prefer crisp DOM text, CSS Flexbox/Grid layouts, simple SVG diagrams (`<path>`, `<rect>`, `<line>`), solid fills, and linear gradients.
- Avoid heavy `backdrop-filter`, complex CSS `clip-path` polygons, or CSS `filter: drop-shadow(...)` on text blocks—the exporter must selectively rasterize those layers instead of emitting native editable PowerPoint shapes.
- Put each slide as a direct `<section data-ue-id="slide-01">` child inside `<ag-deck-stage width="1280" height="720">`.
- Include `<script type="application/json" id="speaker-notes">["Slide 1 script...", ...]</script>` **only** when the user explicitly requests speaker notes.
