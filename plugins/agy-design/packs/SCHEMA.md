# AGY Design — Extensible Versioned Design Pack Schema

Design Packs make AGY Design **era-proof and zero-code extensible**. Platform conventions (Apple iOS 26 Liquid Glass, Android Material 3 Expressive, WeChat MiniProgram, Web WCAG 2.2) and visual aesthetics (Editorial Paper, Swiss Technical, Dribbble Craft, or custom brand packs) live declaratively in `packs/` rather than being hardcoded inside the runtime engine.

## 1. Directory Layout & 3-Tier Discovery Precedence

The Pack Resolver (`runtime/src/packs/index.ts`) discovers packs across three directories in ascending precedence (later tiers override earlier tiers by pack `id`):

1. **Built-in (`source: "builtin"`):** `<pluginRoot>/packs/`
2. **User global (`source: "user"`):** `~/.gemini/config/design-packs/`
3. **Workspace local (`source: "workspace"`):** `<workspace>/.design/packs/`

Packs may live either directly under the pack root (for platform packs, e.g. `packs/apple-ios@26-liquid-glass/`) or inside `aesthetics/` (for aesthetic packs, e.g. `packs/aesthetics/editorial-paper/`).

### Standard 5-File Pack Structure

Every pack directory MUST contain these five files:

```text
packs/<pack-id>/
├── pack.json      # Manifest: id, kind, era, extends inheritance, metadata
├── tokens.css     # Offline CSP-safe CSS custom properties wrapped in @layer pack { ... }
├── tokens.json    # W3C DTCG 2025.10 canonical token definitions
├── guidance.md    # Concise actionable craft guidance (<= 600 tokens) for LLM progressive disclosure
└── rules.json     # Declarative Tier-0 static + Layer 1/3 CDP probes + Layer 2 VLM rubric extensions
```

> **CSP & Privacy Invariants:**
> - `tokens.css` MUST contain **zero external URLs** (`https://`, `http://`, `@import`) so it runs strictly offline under Antigravity MCP App `default-src 'none'`.
> - All CSS rules in `tokens.css` MUST be wrapped in `@layer pack { ... }` to respect the 6-layer Shadow DOM cascade (`@layer tokens < @layer pack < @layer starter < @layer board < @layer overrides < @layer tweaks`).
> - Never include personal information, local machine paths, or private company references in shared packs.

---

## 2. `pack.json` Schema

```json
{
  "id": "apple-ios@26-liquid-glass",
  "name": "Apple iOS 26 — Liquid Glass",
  "kind": "platform",
  "platform": "ios",
  "era": "2026",
  "version": "1.0.0",
  "extends": "apple-ios-base",
  "description": "WWDC25 / iOS 26 Liquid Glass design language: two-plane Z-separation, three-shape concentricity, and single-plane floating chrome.",
  "starterHint": "ag-ios-frame",
  "surfaceModes": ["light", "dark"],
  "viewport": {
    "default": { "width": 393, "height": 852, "unit": "pt", "label": "iPhone 16" }
  },
  "files": {
    "tokensCss": "tokens.css",
    "tokensJson": "tokens.json",
    "guidance": "guidance.md",
    "rules": "rules.json"
  }
}
```

### Field Reference

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Yes | Unique pack identifier (lowercase kebab + optional `@era` tag, e.g. `apple-ios@26-liquid-glass`, `editorial-paper`). |
| `name` | `string` | Yes | Human-readable display name shown in Canvas Pack Selector. |
| `kind` | `"platform" \| "aesthetic"` | Yes | `platform` packs govern viewport geometry, chrome, and platform ergonomics; `aesthetic` packs govern visual voice, color tone, and typographic personality. |
| `platform` | `"ios" \| "android" \| "miniprogram" \| "web" \| "any"` | No | Target `data-platform` attribute bound on boards. |
| `era` | `string` | No | Version / release era (e.g. `"2026"`, `"2025-2026"`, `"timeless"`). |
| `version` | `string` | Yes | SemVer version of the pack itself. |
| `extends` | `string` | No | Parent pack `id`. The resolver merges ancestor-first (`parent -> child`), detecting cycles. |
| `description` | `string` | Yes | Short 1-sentence summary for `design_list_packs`. |
| `starterHint` | `string` | No | Recommended `<ag-*>` starter Web Component tag. |
| `surfaceModes` | `string[]` | No | Supported `[data-surface-mode]` values (e.g. `["light", "dark"]`). |
| `viewport` | `object` | No | Default and optional alternate logical viewport presets. |
| `files` | `object` | Yes | Relative paths to `tokensCss`, `tokensJson`, `guidance`, and `rules`. |

### Inheritance & Merge Semantics (`extends`)

When pack `B` specifies `"extends": "A"`:
1. **`tokens.css`**: Concatenated in ancestor order (`A.tokens.css` then `B.tokens.css`), so child CSS custom properties cleanly override parent declarations inside `@layer pack`.
2. **`tokens.json`**: Deep-merged (`A` base, `B` overrides matching token paths).
3. **`guidance.md`**: Concatenated with clear pack section headings (`<!-- pack: A -->` then `<!-- pack: B -->`).
4. **`rules.json`**: `rules[]` and `vlmRubricExtensions[]` are merged by `id` (a child rule with the same `id` replaces the parent rule; setting `"disabled": true` suppresses an inherited rule).

---

## 3. `tokens.json` Schema (W3C DTCG 2025.10)

Every token leaf uses W3C Design Tokens Community Group syntax (`$value`, `$type`, optional `$description` and `$extensions.modes`):

```json
{
  "color": {
    "accent": {
      "$type": "color",
      "$value": "#007AFF",
      "$description": "Primary iOS system interactive tint",
      "$extensions": {
        "modes": { "light": "#007AFF", "dark": "#0A84FF" }
      }
    }
  },
  "dimension": {
    "touchMin": {
      "$type": "dimension",
      "$value": "44px"
    }
  }
}
```

---

## 4. `rules.json` Declarative Probe & VLM Extension DSL

`rules.json` allows `eval/static-probes.ts` (Layer 0, zero Chromium) and `eval/cdp-probes.ts` (Layers 1 & 3, headless Chromium) to enforce pack-specific invariants without hardcoding pack logic in TypeScript.

```json
{
  "packId": "example-pack",
  "rules": [
    {
      "id": "PACK-RULE-01",
      "category": "safe-area",
      "layer": 1,
      "severity": "P0",
      "title": "Human-readable rule title",
      "check": {
        "type": "<check-type>",
        "...params": "..."
      },
      "message": "Actionable failure description.",
      "fixHint": "Concrete CSS/HTML repair instruction for the agent."
    }
  ],
  "vlmRubricExtensions": [
    {
      "id": "VLM-PACK-01",
      "title": "Perceptual aesthetic criterion",
      "weight": 1.0,
      "criteria": "What the VLM judge evaluates on rendered screenshots (1-5 anchored).",
      "failSignals": ["Concrete visual failure cues"]
    }
  ]
}
```

### Supported `check.type` Primitives

#### Layer 0 — Static HTML/CSS Checks (`static-probes.ts`, zero Chromium)
| `check.type` | Required / Optional Params | Behavior |
| :--- | :--- | :--- |
| `static-css-forbid-regex` | `pattern`, `flags?`, `unlessPattern?` | Fails when board CSS matches `pattern` (unless `unlessPattern` is also present). |
| `static-css-require-regex` | `pattern`, `flags?`, `whenPattern?` | Fails when `pattern` is missing from board CSS (only evaluated if `whenPattern` matches when provided). |
| `static-html-forbid-regex` | `pattern`, `flags?` | Fails when board HTML matches a forbidden anti-pattern markup signature. |
| `static-html-require-regex` | `pattern`, `flags?`, `whenPattern?` | Fails when required semantic HTML attribute/pattern is absent. |
| `static-token-floor` | `property`, `minPx`, `exemptRegex?` | Scans inline/CSS declarations of `property` (`font-size`, `min-height`) and flags literal values below `minPx`. |

#### Layer 1 & 3 — CDP DOM / Geometry Checks (`cdp-probes.ts`, graceful skip when Chromium absent)
| `check.type` | Required / Optional Params | Behavior |
| :--- | :--- | :--- |
| `cdp-safe-area-top` | `minInsetPx`, `selector`, `excludeSelector?` | Verifies no visible interactive node intersects `y < minInsetPx`. |
| `cdp-safe-area-bottom` | `minInsetPx`, `selector`, `excludeSelector?` | Verifies no visible interactive node enters bottom `minInsetPx` strip. |
| `cdp-exclusion-rect` | `name`, `anchor`, `widthPx`, `heightPx`, `insetTopPx?`, `insetRightPx?`, `selector` | Verifies no interactive/title node collides with a hardware/OS exclusion zone (e.g., MiniProgram Capsule). |
| `cdp-min-touch-target` | `minWidthPx`, `minHeightPx`, `minGapPx?`, `selector`, `exemptInline?` | Checks interactive element bounding boxes and pairwise sibling spacing. |
| `cdp-min-font-size` | `minPx`, `bodyTargetMinPx?`, `mobileInputMinPx?`, `exemptSelector?` | Checks computed `fontSize` floor across text nodes and mobile inputs. |
| `cdp-no-nested-backdrop-filter` | `selector?` | Fails if any element with `backdropFilter !== "none"` has an ancestor with `backdropFilter !== "none"`. |
| `cdp-forbid-backdrop-filter` | `selector` | Fails if content-layer elements apply `backdropFilter`. |
| `cdp-concentric-radius` | `minOuterRadiusPx`, `maxInsetPx`, `tolerancePx`, `floorPx` | Verifies `r_inner ≈ max(floorPx, r_outer - padding)` on nested rounded containers. |
| `cdp-tab-count` | `selector`, `itemSelector`, `min`, `max` | Verifies bottom/rail tab bar destination count stays within `[min, max]`. |
| `cdp-dark-surface-elevation` | `surfaceSelector`, `elevatedSelector`, `requireHigherLuminance` | Verifies dark-mode elevated cards/sheets step upward in surface luminance rather than shadow-only separation. |
| `cdp-contrast` | `normalTextMin`, `largeTextMin`, `nonTextMin`, `apcaBodyMinLc?` | Enforces WCAG 2.2 AA/AAA and optional APCA $L^c$ contrast thresholds. |
| `cdp-prose-measure` | `selector`, `minChars`, `maxCh` | Checks long-form prose line length in `ch` units. |
| `cdp-dynamic-type-reflow` | `scale`, `cssVar`, `maxOverflowPx` | Layer 3 probe: sets `cssVar` (e.g. `--dt-scale: 1.35`) and checks for clipping/horizontal overflow. |
| `cdp-accent-hue-count` | `selector`, `maxDistinctHues`, `minSaturationPct` | Limits competing saturated accent hue families on interactive controls. |
| `cdp-forbid-heavy-shadow` | `selector`, `maxAlpha`, `maxBlurPx` | Flags heavy dark drop shadows on content cards where flat/inset/tonal grouping is required. |
| `cdp-chrome-transparency` | `selector`, `maxBgAlpha` | Ensures floating chrome wrappers do not paint opaque full-width slabs blocking scroll-edge fade. |
| `cdp-focus-visible` | `selector`, `minContrast` | Verifies keyboard `:focus-visible` indicator presence and contrast. |
| `cdp-single-fab` | `selector`, `maxCount`, `allowedSizesPx` | Enforces max FAB count and platform-standard FAB geometry. |

---

## 5. Authoring a Future Era or Custom Brand Pack

To adopt a future OS era (e.g., `apple-ios@28-next`) or a workspace brand theme without modifying AGY Design's runtime:

1. Create `<workspace>/.design/packs/my-brand/` (or `packs/apple-ios@28-next/`).
2. Add `pack.json` with `"extends": "apple-ios-base"` (or `"extends": "web@wcag2.2"`).
3. Put only your overriding tokens in `tokens.css` (`@layer pack`) and `tokens.json`, delta craft notes in `guidance.md`, and delta rules in `rules.json`.
4. Select the pack in `canvas.json` (`"activePacks": ["apple-ios@28-next", "my-brand"]`) or via `design_list_packs`.

## Optional scene studies

Put a pack in any of the three tiers. For instance, add `.design/packs/gallery/pack.json` with the following data.

```json
{"id":"gallery","kind":"aesthetic","extends":"art-direction","scenes":["exhibit"]}
```

Save `.design/packs/gallery/scenes/exhibit.json` alongside the manifest.

```json
{
  "question":"Which object rewards a closer look?",
  "routes":["Let one object fill the opening, with an inset showing its construction.","Use a line of silhouettes that reveal scale as visitors move along it."],
  "preserve":"Keep the object identity, period and provenance connected to the image.",
  "checks":["Read the full label at the smallest viewing distance.","Check the image crop with the longest title."]
}
```

Request `design_list_packs` with `scenePack: "gallery"`, `scene: "exhibit"` and `taskKind: "create"`. Omitted scenes can inherit from the parent pack. A study has two or three alternatives, one to four checks and at most 320 characters per field. Names use lowercase ASCII letters, digits and hyphens and start with a letter. Each manifest lists up to 64 scenes and each file is at most 8 KiB. Treat text as data. Loading a study applies no CSS, permissions or code. An ordinary edit receives the preservation cue and checks. Use `taskKind: "recompose"` to reopen the layout choice with the current project references and constraints.

An optional scene field `"focus":{"create":["03.01","04.01"],"extend":["13.03"],"review":["12.02"]}` selects one to three distinct handbook IDs per stage. Recomposition uses create. Editing omits focus. For Chinese notes request `quality:"scene"` with the scene and stage. The IDs refer only to the bundled handbook. Omit quality for a scene without focus.

Save `profiles: ["gallery:exhibit"]` with a direction and scope it to the affected boards. For an extension the studio view can recover one unambiguous study from that direction. Select `scene` and `scenePack` explicitly when several apply. A missing optional study leaves the project accessible.

For a saved short scene name in the art-direction catalog, the optional manifest field `"sceneFamilies":{"reading":["mobile","web"]}` lets a single study follow work across the listed platform families. An explicit scene always takes precedence. Use a qualified pack and scene for a separate extension.

## 添加场景

上例可直接放在工作区、用户或内置设计包目录。清单中 `scenes` 声明场景名，`scenes/<名称>.json` 分别保存核心问题、两到三种构图、需要保留的关系及一到四项检查。每项最多 320 字符，每份文件不超过 8 KiB。每个包最多列 64 个场景，名称以小写字母开头，可含小写字母、数字和连字符。未定义的场景可从父包继承。加载只返回数据，不应用 CSS 或授权操作。普通编辑、扩展和评审时省略构图备选。明确要重排现有设计时，使用 `taskKind: "recompose"`，可保留项目参考并读取构图备选。

场景可以添加 `"focus":{"create":["03.01","04.01"],"extend":["13.03"],"review":["12.02"]}`，按阶段选择一至三条不同的内置手册编号。重排沿用 create，局部编辑省略 focus。用 `quality:"scene"` 读取所选条目，场景没有配置编号时省略 quality。

保存方向时设置 `profiles: ["gallery:exhibit"]` 并指定适用画板。扩展时，studio 视图可恢复唯一匹配的场景。多种场景同时适用时显式指定 `scene` 和 `scenePack`。可选场景包被移除后仍可访问原项目。若在 art-direction 目录中用短名保存场景，清单可通过 `"sceneFamilies":{"reading":["mobile","web"]}` 让同一份指导在指定平台族中沿用。显式指定场景时以本次选择为准。
