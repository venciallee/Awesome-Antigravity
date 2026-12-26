---
name: design-refresh-pack
description: >-
  Update an existing Design Pack or author a new versioned Era Design Pack
  (e.g., new iOS, Android Material, WCAG, or company brand release) by fetching
  official platform specs, generating a structured pack.diff.md, running offline
  eval regression gates, and publishing cleanly under packs/ or .design/packs/.
  Use when refreshing platform guidelines or creating a new versioned pack. Do
  NOT use for day-to-day screen design (use design-studio or design-mobile-ue).
---

# Refreshing or Authoring a Versioned Design Pack

Antigravity Design decouples platform & aesthetic standards from runtime engine code via declarative Design Packs (`packs/SCHEMA.md`). Follow this disciplined 5-step workflow whenever a platform releases a major update (e.g., iOS 27, Material 4, WCAG 3.0) or a team wants a custom brand pack.

## 1. Inspect Existing Packs & Schema

1. Call `design_list_packs` to inspect installed packs and inheritance chains (`extends`).
2. Read `packs/SCHEMA.md` and the base pack you are extending (e.g., `packs/apple-ios-base/` or `packs/web@wcag2.2/`).
3. Decide target scope:
   - **Workspace / Brand Pack**: `<workspace>/.design/packs/<pack-id>/` (highest precedence, team-shared in repo).
   - **Personal Machine Pack**: `~/.gemini/config/design-packs/<pack-id>/`.
   - **Plugin Built-In Pack**: `plugins/antigravity-design/packs/<pack-id>/` (only when contributing back to the plugin).

## 2. Gather Authoritative Spec Changes

Use `search_web` targeting official documentation (`developer.apple.com/design/human-interface-guidelines`, `m3.material.io`, `w3.org/TR/WCAG22/`, WeChat MiniProgram docs) to verify exact numeric changes:
- Viewport sizes, safe areas, exclusion zones
- Typography scales, optical tracking, dynamic type floors
- Touch target minimums, contrast formulas, elevation/material semantics
- New navigation chrome or anti-patterns

## 3. Author the 5-File Declarative Pack & `pack.diff.md`

Never silently mutate an older era pack that existing projects rely on—create a new versioned directory (e.g., `apple-ios@27-.../` with `"extends": "apple-ios-base"`):
1. `pack.json`: `id`, `kind` (`"platform" | "aesthetic"`), `era`, `extends`, `version`, `summary`.
2. `tokens.css`: All custom properties wrapped strictly inside `@layer pack { ... }` supporting `[data-surface-mode="light|dark"]`.
3. `tokens.json`: Matching W3C DTCG 2025.10 token definitions.
4. `guidance.md`: Concise, actionable LLM craft rules (`<= 1,200` tokens; zero fluff).
5. `rules.json`: Machine-checkable rules consumed automatically by `eval/static-probes.ts` and `cdp-probes.ts`, plus `vlmRubricExtensions`.
6. Write a concise `pack.diff.md` summarizing every changed threshold, token, and rule vs the previous era pack.

## 4. Verify Pack Resolution & Offline Eval Regression

1. Run `design_list_packs` (or `node --test runtime/test/core.test.ts runtime/test/indexer-eval.test.ts`) to confirm zero circular `extends` chains and clean JSON/CSS parsing.
2. Run the offline eval harness (`node evals/run-eval.mjs --pack <new-pack-id>`) against the relevant slice of `evals/golden-suite.json`.
3. **Promotion Gate**: Promote the pack only when deterministic Hard Pass Rate (`HPR >= 95%`), zero regressions on base platform invariants, and `python3 tools/check-private-info.py` exits `0`.
