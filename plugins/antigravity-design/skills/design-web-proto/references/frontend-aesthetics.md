# Frontend Aesthetics & Art Direction Playbook

Use this playbook when designing net-new web pages, marketing sites, or product concepts **outside** an existing brand system.

## 1. Commit to One Clear Aesthetic Thesis

Before writing CSS, declare a 3-line visual system (palette, typography pairing, spatial rhythm):
- **One Focal Moment per Viewport**: Every hero or screen earns attention through a single unmistakable focal anchor (oversized editorial headline, sharp product interactive preview, or high-contrast metric table)—never five competing gradients and badges.
- **60–30–10 Color Restraint**:
  - `60%` calm primary neutral canvas (e.g., warm paper `#FAF9F5`, crisp alabaster `#F8F9FA`, or deep ink `#141413`).
  - `30%` subtle stepped neutral surfaces and `1px` hairlines (`rgba(...)` borders, inner top highlights).
  - `10%` single purposeful accent color (`#D97757`, cobalt, emerald, etc.) reserved for primary actions and active state—derive tints/shades in `oklch()` so chroma stays harmonious.

## 2. Typographic Craft & Scale Contrast

- **Intentional Pairings (Offline-Safe Stacks)**: Avoid generic `Inter`/`Roboto`/`Arial` defaults on editorial or brand web pages. Pair distinct voices (e.g., Serif Display `"Georgia", "Iowan Old Style", serif` + clean geometric sans + `"SF Mono", ui-monospace` for tabular numbers and metadata).
- **Scale Tension**: Establish clear hierarchy via size, weight, and tracking (`clamp()` fluid display titles with tight `-0.025em` tracking vs crisp `15–16px` body at `1.5–1.6` line-height and `60–75ch` max reading measure).
- **CSS Typography Polish**: Use `text-wrap: balance` on headings, `text-wrap: pretty` on paragraphs, and `font-variant-numeric: tabular-nums` on every KPI, price, and table column.

## 3. Anti-AI-Slop & Anti-Dribbblisation Guardrails

- **Reject**: Unprompted purple-to-cyan gradients, neon dark glow cards, rounded cards with thick colored `border-left` stripes, nested cards-inside-cards, fake SVG illustrations of people, and unrequested KPI stat badges.
- **Reject Dribbblisation Traps**: Ultra-low contrast gray-on-gray captions (`< 4.5:1`), `9–10px` decorative micro-labels, unscrollable fixed-height mockups that break with real localized strings, or heavy muddy drop-shadows (`0 20px 50px rgba(0,0,0,0.3)`).
- **Prefer**: Asymmetric bento or 12-column editorial grids, generous intentional negative space, crisp `1px` borders, realistic domain copy, and `<ag-image-slot>` placeholders when real photography is absent.
