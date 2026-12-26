# Antigravity Design — Local Figma Plugin Bridge (Idempotent Sync)

A 100% offline, Free-plan-compatible Figma plugin that reconciles `figma-ir.json` exported by `design_export(format="figma-ir")` into native Figma Auto Layout `FRAME`s, editable `TEXT` nodes, vector SVGs (`figma.createNodeFromSvg`), and Figma Variables **without duplicating frames on re-import**.

## Setup (No Paid API or Enterprise Seat Required)

1. Open **Figma Desktop** (works on Free Starter, Professional, Organization, and Enterprise plans).
2. Go to **Plugins -> Development -> Import plugin from manifest...**.
3. Select `figma-bridge/manifest.json` from your installed `antigravity-design` plugin directory.
4. Run `design_export` with `format: "figma-ir"` to generate `.design/exports/figma-ir.json` (which automatically reads `.design/sync-map.json` when present).
5. Launch **Antigravity Design Bridge** inside Figma and drop (or paste) `figma-ir.json`.
6. Optionally click **Save `sync-map.json`** and replace `.design/sync-map.json` to persist exact `figmaNodeId` anchors in Git.

## How Idempotent Reconciliation Works

- **Dual-Anchor Lookup**: Each board and element carries a stable `syncKey` (`${boardUid || boardId}::${ueId}`). The bridge resolves existing nodes first by `figmaNodeId` from `sync-map.json`, then falls back to scanning `node.getPluginData('agy:syncKey')` on the current page.
- **Preserves Designer Work**:
  - Top-level board `FRAME`s update in place while **preserving manual `(x, y)` canvas positions**, Figma comments, and prototype links.
  - Nodes whose `contentHash` is unchanged are skipped completely.
  - Designer-added sticky notes or annotations without `agy:syncKey` are never touched.
  - Removed synced elements are moved into a collapsed hidden `_agy-removed` frame instead of being silently deleted.
- **Idempotent Variables**: Updates existing variables inside the `Antigravity Design Tokens` collection in place instead of creating duplicate collections.

## Zero-Plugin Alternative

If you prefer not to load a local plugin, use `design_export(format="figma-svg")` and drag `.design/exports/figma-layers.svg` directly onto any Figma canvas.
