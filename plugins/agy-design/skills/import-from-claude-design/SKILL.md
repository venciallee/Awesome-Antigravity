---
name: import-from-claude-design
description: >-
  Import or incrementally re-sync a Claude Design project export into AGY Design
  (`.design/`) with full multi-page organization (`CanvasPage`), exact board
  coordinates, `.dc.html` / `__bundler` single-file HTML unpacking, zero-CDN CSP
  sanitization, token & Tweaks extraction, sticky-note comment migration, and
  freeze-safe branching for `approved` boards. Use when the user invokes
  `/import-from-claude-design` or asks to import/sync a Claude Design `.zip`,
  `.html`, folder, or `.png` export into AGY Design. Do NOT use for exporting
  out to Claude Design (use `design-export-handoff`).
---

# `/import-from-claude-design` — Claude Design → AGY Design Sync Workflow

Use this skill whenever the user wants to import or re-sync a Claude Design export (multi-page project `.zip`, single-page `__bundler` or standalone `.html`, handoff folder, or `.png`/`.jpg`/`.webp` visual snapshot) into AGY Design.

## 1. Resolve Source Path & Target Project

1. **Identify `sourcePath`**:
   - Use the `.zip`, `.html`, directory, or image path the user provided or attached.
   - If no path was provided yet, ask the user for the local path to their Claude Design export (recommend **Project `.zip`** when syncing all Pages at once; single-page `.html` exports only contain that single page).
2. **Bind Target `workspaceRoot`**:
   - If the user asks to import into a brand-new named project (e.g., "create a new project and import this zip"), call `design_create_project({ title })` first and use its returned `workspaceRoot`.
   - Otherwise reuse the active project `workspaceRoot` (from the attached `Project:` pill or `design_open_canvas`) or the current workspace root.

## 2. Choose Import Parameters by Export Format

Call `design_import_claude` with the matching options (full format matrix & boundaries: [claude-design-interop.md](../design-export-handoff/references/claude-design-interop.md)):

| Export Source | Recommended Call | What Syncs Automatically |
|---|---|---|
| **Claude Design Project `.zip` (with `canvas.json`)** | `design_import_claude({ workspaceRoot, sourcePath, preservePages: true })` | All `pages` in original order (preserving CJK/Unicode names, no phantom `Page 1` on empty projects), all `artboards` with exact `pageId` & `(x, y, w, h)`, `.dc.html` (`<x-dc>`/`<helmet>` unwrapped, `_runtime/*.js` stripped), `title1` sections, sticky-note comments, and SHA-256 deduplicated `./assets/*`. |
| **Single-Page `__bundler` or Standalone `.html`** | `design_import_claude({ workspaceRoot, sourcePath, pageName? })` | Pure-Node `gunzipSync` unpacking of `__bundler/manifest` + `__bundler/template`, `sc-camel-*` SVG attribute restoration (`viewBox`, `gradientUnits`), `hz:canvas-width/height` & `data-label` extraction, and page mapping from explicit `pageName`/`pageId` or `<Project> - <Page>.html` filename. |
| **Folder / Generic ZIP** | `design_import_claude({ workspaceRoot, sourcePath, preservePages: true })` | `manifest.json` pages/coords when present, or subdirectory page inference (`pages/<PageName>/*.html`), plus tokens, Tweaks, assets, and delimited `DESIGN.md` notes. |
| **PNG / JPEG / WebP Export** | `design_import_claude({ workspaceRoot, sourcePath, mode: "images", pageName? })` | `@2x` mobile/deck dimension detection + `claude-import-ref` visual reference board backed by `.design/assets/blobs/`. |

### Dry-Run Preflight (When Re-Syncing an Active Project)

- When re-importing into a workspace that already has `approved` or manually edited boards and the user wants to preview impact first, call `design_import_claude({ ..., dryRun: true })` first and report which boards would be `created`, `updated`, `branched`, or `skipped` before writing to disk.
- Keep `preserveApproved: true` (default) so `approved` / `implemented` boards are **never** overwritten — modified counterparts are automatically branched to `<id>-claude-v<N>` right beside the frozen board for 4-mode visual/structural diff.

## 3. Open Live Canvas & Report Structured Summary

1. **Always call `design_open_canvas({ workspaceRoot })`** right after a non-dry-run import finishes so the user immediately sees the synced Pages switcher and artboards in the side pane.
2. Summarize the result concisely:
   - **Pages synced**: count and ordered names (`pagesSynced`).
   - **Boards**: total and breakdown (`created`, `updated`, `branched`, `skipped`).
   - **Extracted metadata**: tokens, Tweaks controls, comments/sticky notes, and deduplicated assets.
   - **Follow-up actions**:
     - If any boards were `branched` from `approved` boards, point out that the user can open **Diff** in the canvas to review changes side-by-side.
     - If the import was a PNG visual reference (`isVisualReference: true`) and the user wants editable HTML/CSS boards, offer Step-2 visual reconstruction (`design_upsert_board` beside the reference board + `design_probe`).
     - Remind the user that re-exporting from Claude Design and re-running `/import-from-claude-design` performs an idempotent incremental sync (updating changed drafts, moved pages, and coordinates without duplicating boards).
