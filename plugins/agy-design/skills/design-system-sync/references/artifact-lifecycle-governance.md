# Design Artifact Lifecycle, Reuse & Governance Playbook

Use this playbook when managing multi-feature workspaces (`> 20` screens), reusable UI components, board approval locks, design-to-code traceability, release staleness checks, privacy scrubbing, or storage garbage collection.

## 1. Format v2 Sharded Topology & Git Hygiene (`design_migrate_topology`)

Small single-app repos can start with flat `.design/canvas.json`, while multi-feature or multi-agent workspaces should upgrade via `design_migrate_topology`:
- **Committed source (zero-conflict Git diffs)**:
  - `project.json`: project metadata, `activePacks`, `sections` (deterministically sorted JSON keys; zero volatile `rev` or camera coordinates).
  - `boards/<slug>.html` (or `.scene.json`) + `boards/<slug>.meta.json` (immutable `uid: brd_<8hex>`, `x/y/w/h`, `status`, `locked`, `codeRefs[]`, `ticketRefs[]`) + `boards/<slug>.comments.json`.
  - `flows/<sourceUid>.edges.json`: per-source-board navigation edges (`FlowEdge.branches[]`).
  - `explorations/<exp-slug>/`: throwaway A/B option studies (excluded from handoff and default `design_probe`; promote winner with `design_promote_exploration`).
  - `releases/<tag>/release.json`: committed `< 15 KiB` milestone manifests (`sourceHashes`, `pinned: true`; binary `artifacts/` gitignored).
- **Gitignored ephemeral boundaries (`.design/.gitignore`)**:
  - `.design/.local/`: `session.json` (camera pan/zoom), POSIX `O_EXCL` `locks/`, `gc.lock`, `privacy-terms.local`, `external-cache/` — **NEVER swept by `design_gc`**.
  - `.design/.cache/`, `.eval/`, `snapshots/`, `exports/`, `.trash/`: 100% deterministically regenerable and safely sweepable.

## 2. 5-State Board Lifecycle & Freeze Protection

Boards progress through **`draft` → `in-review` → `approved` → `implemented` → `archived`** via `design_set_board_status`:
- **`approved` Freeze Guard**: Attempting to overwrite or patch an `approved` board fails with `ERR_BOARD_FROZEN`.
- **Safe Iteration**: Never silently overwrite approved screens—call `design_branch_board` to fork a new `draft` copy with lineage metadata (or explicitly pass `forceReopen: true` with a `reason` when formally reopening).
- **Explorations**: Keep divergent A/B options under `explorations/` and call `design_promote_exploration` once the user picks a winner so canonical `boards/` stays clean.

## 3. Reusable Project Components (`<ag-part>`) & Assets (`<ag-icon>`)

Whenever navigation bars, tab bars, headers, cards, or list rows repeat across **3+ boards**, extract them once instead of duplicating HTML:
- **Author / Update Component**: Call `design_upsert_component` to write `.design/components/<name>.html` supporting zero-`eval` `{{prop|fallback}}`, `data-if`, `<slot>`, and `@layer component` styles.
- **Consume in Boards**: Embed `<ag-part src="top-nav" title="Checkout" active="cart"></ag-part>`. Stage 1.5 of `compileBoard()` expands partials deterministically with scoped `data-ue-id`s (`instId::childId`) before canvas rendering, `design_probe`, and `design_export`—so editing 1 component updates 30+ screens at **0 LLM tokens**.
- **Detach When Needed**: Call `design_detach_component` on a specific board instance if that screen needs a one-off structural divergence.
- **Content-Addressed Assets & SVG Icons**: Store reusable vector icons in `.design/assets/icons/<name>.svg` and reference via `<ag-icon name="..."/>`; binary media deduplicates in `.design/assets/blobs/<sha16>.<ext>` tracked by `assets/manifest.json` (`<= 256 KiB` Git, `256 KiB–10 MiB` Git LFS, `> 10 MiB` external ref).

## 4. 5-Vector Design ↔ Code ↔ Ticket Traceability

Keep design artifacts from rotting after engineering implementation:
- Call `design_link_code({ boardId, path, symbol, platform, ticketRef })` to record `codeRefs[]` (with file SHA-256) and `ticketRefs[]` in `boards/<slug>.meta.json`.
- Engineers can also drop passive comments anywhere in source code: `// @design-ref board=<id> [ue=<ueId>]`.
- `design_sync_check` evaluates all **5 drift vectors** inside `.design/DESIGN-SYNC.md`:
  1. `TOKEN_DRIFT` (codebase tokens vs `.design/tokens.json`)
  2. `SPEC_STALE` (board `specVersionHash` vs current `.design/ue-spec.json`)
  3. `CODE_DRIFT` (linked `codeRefs` source file changed since verification)
  4. `DESIGN_AHEAD` (board modified after linked code was last verified)
  5. `BROKEN_REF` (missing `codeRefs[].path` or unknown `@design-ref` target)

## 5. Releases, Staleness Checks, Privacy Gate & Safe GC

- **Milestones & Staleness**: Cut named milestones via `design_release({ tag, pinned: true })`. Before sharing or handing off, call `design_check_staleness` (`fresh`, `stale`, `missing-output`, `output-modified`, `upgradeable-engine`).
- **Pre-Export Privacy Gate**: Run `design_privacy_scan({ mode: "block" | "redact" | "warn" })` before exporting or sharing externally to catch accidental API keys, emails, phone numbers, Luhn credit cards, or local home-directory paths across HTML, JSON, and `.glb` chunks.
- **Safe Garbage Collection (`design_gc`)**: Always preview with `dryRun: true` (default) before sweeping orphaned `.cache/`, old `.eval/` runs, unreferenced `assets/blobs/`, or expired explorations. Swept items move into `.design/.trash/<iso>/` with `restore-manifest.json` for a 14-day recovery window; `.local/` and `pinned` releases are strictly protected.
