# Print-Ready Documents, One-Pagers & Fliers Playbook

Use `<ag-doc-page>` whenever the user wants a formatted whitepaper, executive brief, technical spec, brochure, event poster, or one-page flier intended for PDF export or printing.

## 1. Document vs. Flier Anatomy

- **Multi-Page Documents (`size="letter"` or `size="a4"`, portrait)**:
  - Explicit margins (`0.75in`), running header/footer with 1-indexed page numbers, clear typographic hierarchy (`H1 22–26pt`, `H2 15–17pt`, `Body >= 12pt`, `Caption >= 9.5–10pt`, line-height `1.45–1.55`).
  - Keep reading lines within `60–75ch` (single column or clean 2-column editorial grid with `>= 0.25in` column gutter).
  - Never allow a table row, callout box, or figure+caption to split awkwardly across pages (`break-inside: avoid` on figures/cards; `break-after: avoid` on headings).
  - Verify zero overflow per `<ag-doc-page>` (`scrollHeight <= clientHeight`) so content flows intentionally onto the next `<ag-doc-page>` instead of clipping silently.
- **One-Page Fliers / Posters (`size="letter|a4"`, portrait or landscape)**:
  - Treat as a high-impact single-canvas poster: 1 unmistakable visual focal point (`<ag-image-slot>` or bold typographic masthead), clear 3-tier scan order (**What -> Why -> Action/Date/Location**), generous breathing room (`>= 25%` open whitespace), and high-contrast scannable details.
  - Avoid cramming a multi-section webpage footer or 12 tiny bullet cards onto a flier.

## 2. Print & PDF Export Hygiene

- Declare explicit `@page { size: letter; margin: 0; }` (when `<ag-doc-page>` manages internal paper padding) and `-webkit-print-color-adjust: exact; print-color-adjust: exact;` so intentional background tints and accent bars survive `Page.printToPDF`.
- Avoid subtle light-gray text (`#9CA3AF`) that washes out on office printers; keep print body text near `#141413` / `#1F2328` (`>= 7:1` contrast) and secondary text `>= 4.5:1`.
- Never use interactive-only affordances (hover tooltips, collapsed accordions, scrollbars) inside a print document.
