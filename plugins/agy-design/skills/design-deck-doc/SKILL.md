---
name: design-deck-doc
description: >-
  Create AGY Design slide decks, print documents, posters, fliers, HTML emails or maps. For exporting existing boards use design-export-handoff.
---

# Slide Decks, Documents, Emails & Maps Workflow

Author high-craft editorial deliverables with crisp typography, zero overflow, and deterministic export fidelity to PowerPoint and PDF.

Follow the [shared board workflow](../design-studio/references/boards.md) for project selection, safe edits, verification and handoff. If already loaded, continue from the current step.

For campaign posters, Xiaohongshu covers and image sets, Instagram feed or story artwork, use the [campaign workflow](./references/campaign.md). Choose each frame for its intended viewing context. Skip slide and print defaults for a social image.

## 1. Pick the Right Starter & Reference

| Deliverable | Starter Component | Canonical Dimensions | Playbook |
|---|---|---|---|
| **Slide Deck / Presentation** | `<ag-deck-stage width="1280" height="720">` | **`1280×720`** (`9525 EMU/px` = `13.333"×7.5"` PPTX) | [make-a-deck.md](./references/make-a-deck.md) |
| **Print Document / Report / Flier** | `<ag-doc-page size="letter|a4">` | Letter (`8.5×11in`) or A4 (`210×297mm`) | [make-a-doc-flier.md](./references/make-a-doc-flier.md) |
| **HTML Email / Newsletter** | `600px` centered table-safe shell | `600px` max width, inline styles | [html-email.md](./references/html-email.md) |
| **Geographic / Data Map Visual** | `<ag-deck-stage>` or `<ag-doc-page>` + clean vector SVG | Clean projection + readable labels | [maps-geography.md](./references/maps-geography.md) |

## 2. Hard Invariants Across Print & Slide Media

- **Canonical `1280×720` Slide Math**: Always build 16:9 decks at `1280×720` unless explicitly asked otherwise so `24px` renders as true `18pt` body in exported PowerPoint (`18px = 13.5pt`, `14px = 10.5pt` caption floor). Never let slide text clip or overflow the fixed canvas.
- **1-Indexed Slide Labels**: `<ag-deck-stage>` stamps 1-indexed `data-screen-label="01 Title"`, `"02 Agenda"` onto each child `<section>`. Always refer to slides 1-indexed when talking to the user.
- **Speaker Notes Only When Requested**: Add `<script type="application/json" id="speaker-notes">` ONLY if the user asks for speaker notes.
- **Print Hygiene**: On `<ag-doc-page>`, enforce `>= 12pt` body type, explicit margins (`0.65–0.85in`), and zero orphan headings or clipped tables.
- **Zero External CDNs / Zero `localStorage`**: Inline all SVG/data and keep playback state in MCP App view state rather than `localStorage`.

Run `design_probe` to verify zero text clipping, `>= 4.5:1` contrast, and clean slide/page bounds before presenting. For export, follow [export preflight](../design-export-handoff/SKILL.md) including `design_privacy_scan`.
