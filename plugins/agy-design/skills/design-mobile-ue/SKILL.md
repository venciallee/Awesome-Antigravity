---
name: design-mobile-ue
description: >-
  Design mobile UI and UE flows, phone and tablet screens, native prototypes, navigation and gestures for iOS, Android and WeChat or Alipay MiniPrograms.
---

# Mobile UE Design Workflow

Build authentic, platform-idiomatic mobile UE screens that feel like real native apps—never shrunken desktop websites placed inside a phone bezel.

Follow the [shared board workflow](../design-studio/references/boards.md) for project selection, safe edits, verification and handoff. If already loaded, continue from the current step.

## Direct the first glance and the return

Design for the moment the finger covers the target. Show an immediate held state that remains perceptible around the contact point, then a distinct committed state on release. Cancel without committing when the gesture becomes scrolling or leaves the target. Use the platform pressed state. In an HTML preview include an explicit `:active` treatment even for the selected button. Keep the hit area and neighboring labels stable, and preserve feedback when motion is reduced.

Keep a task-specific cue next to the value it explains. Recount visible items independently from the summary, trace direction from the user's point of view and verify the same cue after reversing or returning.

Apply [UI craft](../design-studio/references/ui-craft.md) at device size. Trace a touch from acquisition through cancellation or commitment. Check the release target after reflow and the result after resuming. Separate visible feedback from device haptics.

Use [art direction](../design-studio/references/taste.md) for new work. Use the shared selection step once. Judge the same information at real device size. Use one visual anchor the user needs in this moment, such as today's departure becoming a boarding credential. Choose the direction that preserves meaning during one-handed use. Keep photography specific to the selected variant. Check a non-default choice, an interruption, a stale response, undo and resumption. The same item and terms must survive. Show the consequence before a commitment and a clear receipt afterwards.

Temporarily cover the app name, promotional copy and helper text. Can the user still distinguish a live instrument, a learning prompt and a purchase decision from the shape and placement of the content? If the same header, white cards and bottom button would fit all three after a text swap, redesign the main interaction. Keep common platform controls familiar. Restore accessible names and necessary instructions. Put testing notes outside the product.

Follow the focus through keyboard appearance, long text, 135% type and a scroll to the last actionable line. Inspect errors and cancellation feedback while the bottom action is present. Clear obsolete feedback on state change. At the largest requested type size check the transition into a sheet, including the last exposed line under its top edge. A recreated status bar is design evidence only. Check the dark appearance, reduced motion, and an alternative to a required gesture. A browser accessibility tree cannot establish device screen-reader success.

Record both viewport and content bounds. Where a fixed preview stage clips the board, render a separate board at the requested width or use a genuinely resizing host. Check the last visible control with an actual pointer. For hold actions, inspect progress at several times, release early, slide out while captured and retry. A changing timer alone cannot prove the progress indicator moved.

## 1. Bind Platform Pack & Starter Frame First

Always call `design_list_packs` and activate the matching platform pack in `.design/canvas.json` (`activePacks`) so live tokens, guidance, and `rules.json` checks govern the session:

| Target Platform | Active Pack ID | Starter Web Component | Canonical Viewport |
|---|---|---|---|
| **iOS (modern / iOS 26)** | `apple-ios@26-liquid-glass` (extends `apple-ios-base`) | `<ag-ios-frame device="iphone-16">` | `393×852` (or `440×956` Pro Max) |
| **iOS (classic / timeless)** | `apple-ios-base` | `<ag-ios-frame device="iphone-16">` | `393×852` |
| **Apple Watch / Ultra** | `apple-ios-base` | `<ag-ios-frame device="apple-watch">` or `apple-watch-ultra` | `208×248` / `205×251` |
| **iPad** | `apple-ios-base` | `<ag-ios-frame device="ipad-pro-11-m4">` or `ipad-mini` | `834×1210` / `744×1133` |
| **iPhone Duo** | `apple-ios-base` | `<ag-ios-frame device="iphone-duo" posture="folded">` or `posture="unfolded"` | `466×678` / `922×678` |
| **Android (Material 3)** | `android-m3@expressive` | `<ag-android-frame device="pixel-9">`, `pixel-fold` or `pixel-tablet` | `412×915` / `673×841` / `800×1280` |
| **WeChat / Alipay MiniProgram** | `miniprogram@wechat` | `<ag-miniprogram-frame device="ios-390">` | `375×812` or `390×844` (`750rpx` scale) |

For a requested content viewport use the exact specified size and keep hardware outside the product. For an explicit device mockup use the device element as the board root. Omit dimensions and coordinates for native sizing and automatic spacing. Use separate boards for the two Duo postures. Use `orientation="landscape"` to rotate a phone or tablet. Keep hardware outside the artwork and let the frame draw cutouts, keys, hinges and straps. Watch faces supply their own time and controls. Android layout breakpoints `preset="medium"` and `preset="expanded"` keep their original sizes.

Use `design_list_packs` with the active `packIds` to obtain the applicable guidance. If the host omits guidance, read that pack's `packs/<id>/guidance.md` relative to the plugin root. Do not search the filesystem. When the studio loop is active, reference links in this guide are optional and the verification steps run once per actual deliverable.

## 2. Multi-Screen Flow Architecture

1. Match the requested viewport and appearance. Include platform frames when showing device mockups. Keep interactive state, gesture and sheet controllers in `logicJs`. Use the shared five states for core flows and model sheets or modals as needed.
2. **Flow wiring**. For a short task that shares state, prefer one controller with explicit views. For independent destinations, use data-flow-to with a stable data-ue-id and a tap trigger. Confirm the actual edge in design_get_manifest. Use explicit branches for conditional routes. Inspect the destination, object, visible effect and return on the real player. A toast is sufficient only when notification is the intended result.
3. **Hard Mobile Guardrails**:
   - Leave the 87×32px MiniProgram capsule clear and avoid stacking iOS glass layers. Keep floating docks at least 16px from the sides and 28px from the bottom.
   - Respect `--safe-top` / `--safe-bottom` (`--ag-safe-*`) and exclusion rects (`getExclusionRects()`).
   - Enforce `>= 44×44pt` touch targets on iOS/MiniProgram and `>= 48×48dp` on Android.
   - Choose layout patterns from the task. Consult templates/ue-spec/layout-archetypes-12.json when helpful. Protect hierarchy, related spacing, typography, honest states and reach. Treat generic density and component-count heuristics as review questions.
   - **Optical Rail Alignment (`HIER-AXIS-01`) & Full-Viewport Density (`HIER-HOLLOW-01`)**: Keep one consistent horizontal card padding token (e.g. `16px`) across all vertically stacked cards and list rows so inner text and trailing values share a single vertical optical rail (`<= 3.5px` drift). Investigate unexplained voids for missing content or displaced actions. Keep deliberate pauses free of filler.
   - **Authentic Native Navigation Bars (Never Fake `"Back"` Pills)**: On iOS detail screens, use an authentic `< ParentTitle` chevron back button (or circular Liquid Glass chevron button in iOS 26) flush to the navigation rail; on Android M3 detail screens, use a `48×48dp` `←` leading icon TopAppBar with aligned title/actions. Never render generic grey rounded pill buttons labeled `"Back"`.
   - **Mobile hierarchy and clearance (`CRAFT-CTA-SPAM-01` & `OVL-BOTTOM-BAR-01`)**:
     - Assign color roles for the current task. Preserve status meaning in text or shape and verify the selected and disabled states in each supported theme.
     - **Action hierarchy**. Avoid competing primary actions in the same decision region. Check embedded content separately. Inside inbox/feed lists, use chromeless `0.5px` hairline rows, crisp status glyphs, quiet inline text actions, or tap-to-detail / swipe gestures.
     - **Zero Box-in-Box Nesting**: Never stack 4–5 concentric rounded shells (`header → status banner card → segmented pill → bordered card → icon square + dual buttons`) inside a `393px` phone width. Keep `<= 2` surface elevation tiers per screen and let negative space + typography create hierarchy.
     - **Floating Bottom Chrome Clearance (`OVL-BOTTOM-BAR-01`)**: Always add `padding-bottom >= dockHeight + safeBottom + 24px` to the scroll container AND verify above-the-fold layout so neither floating Liquid Glass tab bars NOR floating chat composers ever clip or graze underlying cards or buttons.
     - **Tactile feedback and type**
       - Start with the platform's control geometry and native state cues. Keep the hit area stable. Confirm focus, selection and pending or completed work without relying on a spring, shadow, vibration or color alone.
       - Preserve the project's type hierarchy and **never pack 3-column Chinese tables into a `393px` screen** if cells wrap single orphan characters — use 2-column comparison rows or compact key-value pairs instead.
     - **Authentic Mobile Idioms & Unified Language**: Never place desktop keyboard symbols (`⌘`) in iOS top navbars; keep copy cleanly unified in the user's language (never mix Chinese titles with raw English micro-labels like `3 ITEMS`, `CHIEF OF STAFF`, or fake Jira issue IDs unless explicitly requested). Normalize obvious user IME typos by context (e.g. `感激感` → `高级感`).
   - Apply Latin-first CJK typography (`templates/ue-spec/typography-scales-cjk.css`, `balanced-1200` scale, `:lang(zh)` `1.72` leading, `<= 600` small-text weight, `1.35×` Dynamic Type `min-height` resilience). For mobile data tables (`<640px`), degrade cleanly to sticky-first-col scroll (`<=42cqw`), structured cards, or HIG master-detail lists—never hover-only actions.
   - Never use desktop top navbars, hover-only tooltips, `< 12px` micro-copy, or full-bleed web footers.

## 3. On-Demand Platform References

Load only the platform playbook matching the user's target:
- iOS Human Interface Guidelines geometry & navigation: [ios-hig.md](./references/ios-hig.md)
- Apple Design Philosophy, Liquid Glass & Concentricity craft: [apple-hig-craft.md](./references/apple-hig-craft.md)
- Android Material Design 3 & M3 Expressive: [android-m3.md](./references/android-m3.md)
- WeChat / Alipay MiniProgram Capsule & `rpx` rules: [miniprogram.md](./references/miniprogram.md)
- Layout grids, Dribbble craft levers, 3-archetype tables, CJK+Latin typography & guardrails: [layout-grids-typography.md](../design-web-proto/references/layout-grids-typography.md)

Always run `design_probe` with the active platform pack before handing off.
