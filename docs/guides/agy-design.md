# Design UI, mobile UE and decks locally · 本地画移动端 UE、前端与 PPT 设计稿

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

<picture><source media="(prefers-reduced-motion: reduce)" srcset="../showcase/agy-design.en.png"><img src="../showcase/agy-design.en.webp" width="400" alt="AGY Design canvas showing an iPhone 16 Pro, Apple Watch Ultra 3 and 16:9 keynote slide morphing live via zero-token Tweaks, passing WCAG checks and exporting to PPTX"></picture>

AGY Design turns Antigravity into a local multi-board design studio. You co-author your project's UE specification, draw mobile UE, web apps, decks, documents and 3D scenes on an interactive canvas in the side pane, run automated visual checks, and export to editable PPTX, PDF, Figma or developer handoff. The canvas stores project files in `<workspace>/.design/`. Optional Banana Design uses Antigravity’s online image generator.

### Set up

You need **Node.js 22 or later**. No `npm install` or build step is needed because the plugin ships a zero-dependency prebuilt runtime in `runtime/dist/`.

#### Option 1: One-command setup script (recommended)

Run this from the root of this repository:

```sh
node skills/setup-agy-design/scripts/setup.mjs
```

The script links `~/.gemini/config/plugins/agy-design` to this repository, checks required plugin files, runs `doctor.js`, and runs a local stdio MCP smoke test (verifying tool discovery, the `ui://agy-design/canvas.html` canvas resource, and `design_doctor`).

- Pass `--copy` to copy the plugin into `~/.gemini/config/plugins/agy-design` if you plan to move or delete the repository folder later.
- Pass `--check` at any time to verify an existing installation without modifying files.
- From the checkout you tested, run `node skills/setup-agy-design/scripts/setup.mjs --check --source .` to compare the installed files with that build. It compares the manifests, compiled runtime, skills, agents, packs, templates, scripts, assets and starters. This works for copies and symlinks even when both versions have the same number. On a mismatch it lists the changed groups and stops before launching the plugin. A match tests a fresh local process. Reload existing sessions separately.
- Existing conflicting files or symlinks are preserved unless you pass `--force`.

#### Option 2: Install with the `/setup-agy-design` skill

To have Antigravity install and verify AGY Design for you, copy the [`setup-agy-design`](../../skills/setup-agy-design) folder to `~/.gemini/config/skills/`, reopen Antigravity, and run `/setup-agy-design`.

When run standalone outside a repository checkout, the skill fetches `plugins/agy-design` from GitHub into `~/.gemini/config/awesome-antigravity/agy-design` and links it automatically. Re-run with `--update` to refresh that managed copy.

<details>
<summary>Manual symlink without the setup script</summary>

From the root of this repository:

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
```

The plugin runs directly from this folder when symlinked, so keep the folder where it is.

</details>

#### Finish in Antigravity

1. Reopen Antigravity so it loads `~/.gemini/config/plugins/agy-design`.
2. Confirm **AGY Design** (`agy-design`) appears under **Customizations → Installed → Plugins** (or **MCP Servers**).
3. Type `/design` in chat to open the side-pane canvas, or ask Antigravity to run `design_doctor`.

**Optional local engines.** Core design, canvas editing, static checks and native editable PPTX work with Node.js alone. Three optional tools unlock extra capabilities if installed on your machine:

- **Chrome or Chromium** (or set `CHROME_PATH` / `CHROMIUM_PATH`): unlocks full headless CDP visual probes (real layout overlap, rendered contrast, accessibility tree), screenshot PPTX, vector PDF and contact sheets.
- **Blender** (`blender` in `PATH`, or set `BLENDER_PATH`): unlocks procedural `.glb` meshes and Cycles/EEVEE studio renders. Without Blender, `design_render_3d` uses offline WebGL2 for up to 24 primitives. Set `engine:"three"` for the bundled Three.js renderer. Supply `modelPath:"assets/3d/model.glb"` to inspect an uncompressed GLB with embedded resources up to 16 MiB. Cycles uses CPU by default on macOS. Set `AGY_CYCLES_DEVICE=AUTO` to try Metal. If no Chromium render is confirmed, the returned HTML is marked `unverified`. The WebGL2 primitive preview has approximate lights and one reflection bounce. Use Blender for GLB export and a physically based reference.
- **ffmpeg** (`ffmpeg` in `PATH`, or set `FFMPEG_PATH`): unlocks encoding motion-stage frame sequences into MP4/WebM videos.

**Update or uninstall.** For a repository symlink, run `git pull` in the repository and reopen Antigravity (for a standalone skill install, run `node ~/.gemini/config/skills/setup-agy-design/scripts/setup.mjs --update`). To uninstall, remove `~/.gemini/config/plugins/agy-design` (and `~/.gemini/config/awesome-antigravity/agy-design` if created by standalone mode) and reopen Antigravity.

### Compare real designs

For a new open brief, ask for two directions with the same content and a blind review. AGY Design can search six original PNG studies by visual need, keep visual craft and task fit separate, and compare the chosen screenshot with the working preview. Small edits keep the current design. A visual comparison needs actual screenshots. The optional pixel comparison needs Chromium.

For [visual inspection](../../plugins/agy-design/evals/visual/README.md#inspect-a-captured-board), compare a verified board at actual size, in miniature, in grayscale and blurred. Explicitly requesting `look: true` adds those images to this conversation. To review a later action, use `captureFiles` to select up to four saved frames or two before/after pairs. Use the offline report for private reference comparisons and historical reviewer disagreements. With a declared locale and component states, it can flag a different action or number of items before comparison. Test whether a shared color really updates the intended components and leaves another theme alone with `inherit`.

The [offline revision study](../../plugins/agy-design/evals/revision-study/README.md#english) pairs mobile reading checks with anonymous review. Its synthetic samples only test the instrument.

Try `node plugins/agy-design/evals/visual.mjs find "mobile focus"` from the repository root. The [offline review guide](../../plugins/agy-design/evals/visual/README.md) includes three unlabeled pairs. The HTML embeds the source screenshots. Use approved images and keep the panel private. Only explicit opt-in creates a local feedback file, used only when supplied. Delete it to forget its votes.

### Choose a scene

Tell the agent which decision is open and which elements are settled. For an existing product, name the screen and state to preserve. The [UI workflow](../../plugins/agy-design/skills/design/references/studio-loop.md) points to [replay examples](../../plugins/agy-design/skills/design/references/replay-recipes.md) for specific checks. [Playable and timed scenes](../../plugins/agy-design/skills/design-studio/references/playable-review.md) have a separate guide. The probe points to replay instructions when a step fails and to layout scales for unresolved token coverage. A link does not load a guide automatically. The host decides which files actually enter context.

For a specific design decision, add up to three `practices` to `design_list_packs`, for example `["frontend","glass","parallax"]` for a layered exhibit. The [practice catalog](../../plugins/agy-design/packs/aesthetics/art-direction/PRACTICES.md) covers ten methods and custom packs. It uses local notes. It does not install providers, add global instructions or require web access. Select a material only when the brief calls for it.

To preview a supplied project-root `DESIGN.md`, call `design_get_manifest` with `view:"studio"` and `designDocument:"project"`. Only simple two-space YAML maps in front matter and yaml fences are supported. The 64 KiB reader returns up to 96 validated scalar tokens, including some references, plus a skipped count. Review prose, unsupported fields and exceptions separately. For an observed draft, use `designDocument:"observed"` with a current `runId` and `boardId`. Check the returned Markdown before saving. Both requests leave the project unchanged.

For a supplied product standard, add `designSections:"index"` to the studio request for up to 64 Markdown headings and named tables, then use numbers such as `designSections:[2,5]`. Choose up to three at a time. Section-only requests omit the repeated project summary. Each excerpt stops at the next heading, the selected table’s end or 1,200 characters. These requests return project text in place of the scalar preview. Leave the option out to keep prose out of the tool response.

To carry a known button treatment across views, give comparable controls a `data-design-role`. In `design_set_direction`, list the role in `roles` and add an optional `emphasis` entry such as `{"role":"advance","fill":"neutral","width":"compact"}`. Choose only properties supported by a reference. Use separate platform or variant entries for intentional differences. The rendered check compares background color and the control’s share of authored width (compact up to 45%, wide from 70%, with room for a longer label sized to its content between those limits). It looks at the opening and successful click and playback frames. Reveal the control before judging it. For an opaque neutral background, an optional tone can distinguish light and dark actions. Gradients and other uncertain fills need visual review. An unresolved provisional difference keeps the relevant comparison unverified. Printable playback keys now enter text in a focused editable search or text field. Check for duplicate characters when a prototype also handles keydown. This check cannot score taste or infer the intended action from its label.

Mark up to 16 initially reachable controls with `data-keyboard-check` and distinct `data-ue-id` values. A full browser probe samples up to 24 Tab steps and a reverse step where possible. Inspect the visible focus ring and actual activation separately. For a responsive web board, set `narrowReplay:true` on its first ordered click to replay all steps at 320 px with normal and double text. Print and other fixed layouts do not qualify. For a requested Remotion workflow, the [local frame handoff](../../plugins/agy-design/skills/design-motion-3d/references/remotion.md) prepares a timeline for an existing project. Rendering requires its own environment.

Choose `reading` for long-form previews and editors. Check section rhythm, editing and return at normal and large text sizes. In linked views the probe compares rendered text and fill colors for matching roles in the same platform, width, theme and state. Inspect both controls before correcting the palette. Use `data-variant` for intentional differences.

Ask for a mobile task, a web composition, a poster, a Xiaohongshu cover, Instagram artwork, a game or a CG shot. For example, “Use one still life to design a poster, a portrait cover and a story. Keep the event name legible in a square crop.” Use Banana for requested online art or concept studies. The app controls model availability. A selected study does not replace the project's brand or a working interaction.

Use `design_list_packs` with `scene` and `taskKind` to load one study. Use `create` for new concepts. For a layout redesign use `recompose` to compare routes with the current references. Ordinary `extend`, `edit` and `review` requests stay focused on continuity and checks. [Add a scene](../../plugins/agy-design/packs/SCHEMA.md#optional-scene-studies) without changing the runtime. Use the same `data-composition` names for the subject, title, evidence or action on comparable explorations. For a centered square crop use `data-preview-crop="1:1"` on the root and `data-crop-safe` on essential details. Review the actual image too. Geometry cannot identify a face or decide taste.

**Explore before delivering one screen.** For an open UI brief, the design workflow can try two small studies before building the working screen. Both use the same content. The requested ID stays available for the final draft. If you want one pass, ask to skip studies. You can also compare one existing draft with a single exploration. A probe of equally sized explorations reports relationships between matching landmarks and large changes in area. These are visual review cues. Missing or duplicate landmarks limit what can be compared. An extension can recover the saved reason for a choice from the studio view.

To keep an editable original for comparison, use `design_branch_board` with `exploration:true`. This excludes the copy from default exports until promotion. Explicit board selections can still include it.

For a Chinese-language brief, request `quality:"scene"` on the same `design_list_packs` call to see two questions from the design handbook. A new game starts with meaningful choices and setting. A review looks at tension, release and sensory timing. Use `quality:"index"` for the chapter list, `quality:"11"` for the physics topics or `quality:["11.04","21.05"]` for contact and intensity. The suggestions describe what to examine. Confirm motion in playback and haptics on a device. A screenshot alone leaves both open.

In a mixed project, use a web board for specifications read online, even when they describe a phone. The preview reports when a board was scaled down. Inspect responsive text separately from fixed artwork.

When extending a project, request the target platforms together, for example `platforms: ["ios","android","web"]` in the studio view. Check each example against its rendered state. The samples describe inline values and may omit inherited styles. When you pick a composition, keep the same named landmarks so the next review can show which disappeared or moved. A change of aspect ratio allows reflow. Inspect the saved center crops alongside the full images.

For animation, supply a normalized `region` inside the `changed` element of a playback check, for example `{"x":0.2,"y":0.1,"width":0.3,"height":0.4}`. Compare the two saved frames. Pixel changes alone cannot confirm the intended gesture.

The studio view returns up to 24 inherited roles per page, prioritizing bindings in the reference source. Pass `rolePage` up to `system.rolePages` to retrieve more with the same board selection. Review prominent editable headings at actual size. A long initial value may be clipped even when it can scroll during editing.

Use lowercase role names with hyphens, such as `panel-edge`. Color values accept hex or comma-separated `rgb()` and `rgba()` literals with 0–255 integer channels and a 0–1 decimal opacity. Preserving the exact alpha avoids rounding translucent borders.

Where project-wide token editing is authorized, preview `design_index_system` with `roleTokens: [{"role":"label-ink","value":"#203731"}]`. Inspect the affected drafts and source values, then pass the same list with `previewOnly:false` and `expectedHash` from `previewHash`. Use the returned `var(--ag-inherited-label-ink)` in matching roles. This writes project token files and may affect every consumer. Keep separate values for different themes and platforms.

To carry role bindings to an unlocked source draft, call `design_upsert_board` with `id` and `inheritRolesFrom` set to the reference board ID. The preview lists matching CSS aliases on the same platform. It considers simple top-level selectors, matching custom property names and identical scalar values tied to registered project roles. Ambiguous declarations and nested rules need manual inspection. After reviewing an authorized edit, pass the same IDs with `expectedRoleHash` set to the returned `previewHash`. Only the target CSS changes. Refresh untouched theme copies separately and check both appearances.

In a reference with inline styles, `inline.actionGroups` keeps adjacent choices together and distinguishes buttons in a vertical stack from row actions. Compare the scope of the decision before reusing a fill. A retry for an entire page can need different emphasis from one in a panel. A neutral fill can be light or dark. For mobile checks with tracked roles, when another control appears under the simulated pointer, the probe can move it away and check the result again before measuring the replacement.

**Compare visible actions and touch areas separately.** When extending a design, inspect `inline.trailingButtons` in each platform’s reference examples. It pairs dimensions with type from simple inline row buttons. If the direction names reference boards, `design_probe` can flag repeated differences in visible fill height under `rowActionReview`. It prefers rendered samples from the same row role, then unambiguous inline declarations. A visual reference can be smaller than a safe touch target. Check both in the preview before adopting a change.

**Read typography in context.** When extending an existing design, inspect the size and line height together in `referenceSet[].examples[].inline.reading`. These are source declarations for text roles. For a direction with explicit target boards and references, the browser probe can compare paragraph typography with the same platform. It uses measured values for references rendered in that run, otherwise unambiguous inline samples. Relative sizes without a known base and competing paragraph styles are left unresolved. Treat a difference as a prompt to read the actual screen at normal and enlarged sizes.

**Keep the original acceptance check.** A board saved with `onAction` can flag buttons without direct mappings. When replacing HTML, compare the reported missing button IDs with the user’s intended changes. A matching label can suggest a rename but cannot verify that the action still works. Check delegated controls in the preview. After a revision, an unlinked probe of the same boards and ordered clicks can show changed checks and missing automatic targets from recent saved plans. The report separates current results from earlier evidence. Recheck missing controls, including previously inactive ones, before claiming a repair. A deliberate removal changes the scope. A different task, partial selection or unavailable history still needs an explicit comparison.

**Recheck older workflows.** Open `design_get_manifest` with `view: "studio"` and a specific `boardId`. The `recentChecks` list can show six distinct saved plans from the latest 24 local runs, with action counts and an example failed target. A different build needs fresh checks. After an edit, use `design_probe` with each relevant `baselineRunId` and `repeatBaseline: true`. No historical action runs automatically. Keep separate plans for different routes through the same screens. An individual result only covers the selected plan. Saved reports live under `.design/.eval/` and may be absent in a project copy. Omit `layers` for the full probe or pass `[1,3]`.

In a scrolling column, text can collide even if its overflow is visible. If the overlap report gives a text span taller than the row, inspect whether the row is shrinking. Keep the scrolling region bounded and let its contents grow with the text. Recheck at double text size.

When a checked result is outside the screen or covered, a readingWindow observation can compare the combined vertical span of related results with the visible height of their shared scroll area. It excludes results in independent containers and checks that allow a separate scroll. Inspect the renders before changing the layout.

Check page width again after opening, closing or confirming an action. A wider document triggers `STATE-OVERFLOW` even if the click succeeds. An independently scrolling region can remain wide. For a repeated task, if the new plan permits scrolling to an outcome previously expected in view, that change leaves the original result unverified. Replay the earlier plan before attributing the improvement to the design.

When a return check fails, distinguish a panel that stayed open, a lost or hidden trigger, a disabled control, an offscreen center and a trigger that moved but remains reachable. For the last case inspect the reported displacement before changing the layout.

**Check the second click.** In the preview, offline export and controller handoff, `onAction` uses the nearest action at the start of dispatch. If a button changes purpose during a click, the new action starts on the next click. During browser replay, `STATE-HIDDEN-TEXT` flags a hidden region whose text is still painted, for instance when a layout rule overrides the hidden state. Check the named frame and keep display rules scoped to visible panels.

**Inspect repeated rows before changing type.** For web and phone previews, the browser looks for fully visible, vertically aligned siblings with a shared `data-design-role` or list or article markup and a single trailing control or a whole-row action. In `compositions[board].rowGroups`, compare row heights, painted line counts, action widths and space from the start of text to the action. Measurements use the authored width and omit the words themselves. They cover up to four groups and eight rows per group. The tool highlights groups with a row over two lines, a very short wrapped fragment or different action treatments. A necessary wrap is fine. Keep the full value available if you simplify a summary, and recheck enlarged text. A verified studio reference can also include these groups.

**Review the whole design.** Use the [design review guide](../../plugins/agy-design/skills/design/references/design-review.md) to distinguish the first impression and creative idea from craft, product decisions, interaction, edit control, consistency, handoff and iteration cost. Tailor the review to the medium. Mark missing evidence explicitly.

**Assess reading comfort.** At the intended size, follow the focal point through the longest real label to the next action. After the action, check whether the reader can find their place again. Visual reviews allow different proportions when they improve legibility or fit. Explicit layout constraints still apply.

**Compare a row after a decision.** Keep a stable `data-ue-id` on each row and a shared `data-design-role` for comparable items. During successful click journeys and playback, `ROW-STATE-CHANGE` points to a captured frame where a row grew with extra lines, gained a short final fragment or changed how it offers an action. Only comparable visible rows on the same board and viewport are matched. Inspect the status and the next action in context before changing the text. The note alone does not fail a check.

**Inspect a short final line.** A full browser probe can compare a two-line heading or label with balanced wrapping in an isolated preview. Look for `compositions[board].lineStudy`. It reports one comparison at the authored width or a narrow reflow size, including enlarged text when applicable. A third image can try another word boundary on a short Chinese label. Check the meaning of each phrase. The comparison keeps copy, type and control dimensions fixed. Inspect whether the phrase reads better before applying a change. Trial captures stay outside the saved board and review evidence.

**Compare the emphasis in a list.** If the summary comparison below is unavailable and at least three complete rows (at least half the visible complete rows) have small, filled text labels, a full browser probe can produce an original and a trial with the label backgrounds removed. Open the two files under `compositions[board].labelStudy.images` in the run folder. Check contrast and which items draw attention before choosing a treatment. The trial leaves the draft unchanged and stays outside acceptance evidence.

**Compare a list with and without a summary.** When at least three distinct short labels in a visible summary each recur in a different row, the browser can try hiding that block in a disposable preview. For a gain in space, the probe returns two local PNG paths under `.design/.eval/<run>/studies/`, the shift of the first row and counts of fully visible rows. On a verified expansion with a single group of repeated, tagged actions, the report also counts rows visible in both states and how many gained visible text nodes. Wrapping one label onto another line does not add a text node. A fact may recur below the fold. Keep the summary if it helps people decide what to open. Neither image replaces the saved draft or counts as approval evidence. The comparison runs locally for mobile and web boards with layout and interaction checks enabled.

For a list, gallery or search interface, use the `collection` scene to compare a filterable overview with a layout that puts a selected object first. Check what becomes easier to find on expansion. The same study works on phones and the web. When a click after filtering or editing fails, the probe can report whether the target disappeared or moved away from the pointer before release. Check focus changes and scrolling before retrying.

To compare recurring sizes, call `design_index_system` with `previewOnly: true` and `measureScale: ["catalog", "detail"]`. Use 2–32 unlocked source drafts, leaving paired copies out. The result counts literal px and rem values by purpose. For a registered role, preview `design_upsert_board` with the draft ID and `scaleBindings: [{"family":"type","role":"body"}]`. Choose `type`, `space` or `radius`. Review the affected properties before passing the same request with `expectedRoleHash` from `previewHash`. This edits all matching plain sizes in that family in one board stylesheet. Use a targeted edit for exceptions. Refresh paired copies explicitly and compare the same states.

Author inspection stays separate from independent evidence. Supply `reviewer` as `independent` or `user` only for an actual external observation. The [optional model review command](../../plugins/agy-design/evals/visual/README.md#optional-model-review) sends approved image pairs and briefs to a chosen AGY model in both orders. It can consume model quota. The default probe makes no such request. For a redesign, [request a critique of the current work or compare saved revisions](../../plugins/agy-design/evals/visual/README.md#review-a-revision). Inspect the actual inputs first. The local `feedback.json` pairs each comment with its actual image order. Review the file and its image copies before sharing it with a design author. A visual preference leaves approval and device evidence unchanged.

### Use it

**Resize a preview.** Open a generated `.design/previews/<id>.html` and drag the pane divider. Devices, slides, motion boards and print pages shrink proportionally. Web pages, design RFCs and spec sheets reflow, with horizontal scrolling inside wide tables. For posters use `<ag-doc-page>` or `data-doc-type="poster"` on the outer element. Regenerate older previews by updating the board. The original canvas dimensions stay unchanged.

With Chrome or Chromium, the default `design_probe` checks HTML previews at 390×844, 498×800, 768×1024 and 1440×900. See `viewports` in the report for each result and failure screenshot. Page overflow, squeezed text, clipping or overlaps block acceptance. Custom layouts may need their own container queries. Static checks alone cannot verify fit.

**Pictures of saved boards.** With Chrome or Chromium, each save or patch of an HTML board draws the board and stores a picture at up to twice the board's size, long edge at most 1568 px. The tool result carries the picture and asks the agent to look at it. Antigravity passes only very small pictures on to the model (about 10 KB in our check of the command-line agent). For a real board, the agent has to open the saved file, and both the tool result and the skill tell it to. If the agent does not open the file, it has not seen the board. You can ask "open the picture of the board and tell me what you see". Drawing a board after a save loads nothing remote, so remote images and fonts are missing. `design_probe` returns pictures for up to four boards the same way before it lists its findings. A save takes at most 8 seconds longer. If no picture can be made, the board is still saved and the result says why. 3D scenes are saved without a picture.

Each picture shows everything visible on the board, including your local images. It goes to the model when the host passes it on or when the agent opens the file. Keep anything you do not want to send out of the board, or turn the pictures off: add `"env": { "AGY_DESIGN_INLINE_RENDER": "0" }` to the `agy-design` server in the plugin's `mcp_config.json` and reopen Antigravity. With pictures off, tool results contain only the path of each picture and do not ask the agent to open it. An agent with file access can still open it. The latest picture of a board and the one before it are stored in `.design/.cache/renders/`.

**Check a long document.** Reflowing web and document boards at least 1688 pixels tall also get a 320×740 check. The probe identifies overflowing containers and looks for text that runs outside a clipping parent. Long pages keep first and last screen captures, even after a successful repair. Inspect a reported cut in place. Keep the original content readable.

**Review the rendered sequence.** Give a reviewer the brief and the run ID. Use `design_get_manifest` with `view: "review"`, `runId` and `batch: 1`, then open each batch in order. Each has up to six local images without the author’s verdict. Include `reviewHash` from the current batch when recording a visual pass. If the board or its captures changed, rerun and review again. These files can contain private content. Keep them local. Image checks alone do not establish an independent opinion.

For an existing reference, run `design_probe` on the reference and request `view: "studio"` with its `referenceBoardId` and `runId`. The optional `renderedReference` samples the visible surfaces and type in that render. Compare those observations with the actual project standard. The starter palette alone cannot establish the brand.

**Inspect enlarged text.** When a browser font-scale check finds clipping or horizontal overflow, the report links to the actual enlarged view. Look at the marked container again after dismissing any overlay. A container hidden from interaction can still overflow while serving as a backdrop. Failure captures are local review evidence and do not replace the normal board image.

If the brief requires a specific control on the first screen, add `requireOnEntry: ["first-item", "filter"]` to the board's first interaction check. Use one to eight distinct control IDs. Layer 3 captures the opening state at the authored size before scrolling or typing. With `narrowReplay:true`, the same check runs at 320 px with normal and double text. Inspect `interactions[].opening` for the screenshot, bounds status and sampled hit tests. An unavailable, clipped or obstructed required control raises `ACTION-ENTRY` even if a later click succeeds. Omit this field for content that is intended to scroll.

For interactive previews, compare `viewports[].entry` before scrolling with the actual click result. The probe samples the first step’s filter, editor or trigger. Without a declared step it can sample the first enabled control in a visible `data-composition="action"` group. A partially visible or covered control merits a look at the captured opening image. A deliberate scroll can be appropriate. For detail panels, the requested words must be readable even when the document continues below the fold. During narrow replay, `ACTION-READING-ORDER` points to two screenshots when a trigger and its expected result swap vertical positions at double type. Review the sequence and any instructions that refer to the control by position.

For a single responsive web page, set `data-mobile-layout="reflow"` on its outer element. In the generated standalone preview and browser review, a short page can now fill the available height while a long page keeps scrolling. The fallback leaves multi-root fragments, document templates and source-layout imports alone.

**Diagnose a failed action.** The probe can show up to six examples with a missing or covered result, a value that was offscreen before the click, or a retained phrase whose surrounding text changed. Compare the failed step with its previous state and the corresponding success at another size when available. The rectangles give the left, top, right and bottom edges in CSS pixels. These hints do not change the result. Recheck the original plan after editing.

**Compare platforms.** Ask for both iOS and Android in the same request. The platform notes share a text budget with their parent packs. Long excerpts are marked. For an existing product, provide examples of other screens so a new view inherits the right hierarchy and color roles.

**Test the first click after editing.** In an edit or filter check, the preview now verifies that a real click reaches the requested control. If the report says a click went missing, check whether losing focus rebuilt the button or its text. Saving a board also warns when a named handler only matches a button’s layer ID. Bind the action and replay it.

**Try a narrow phone.** For a responsive iOS or Android screen, mark the outer HTML element with `data-mobile-layout="reflow"`. Use fluid widths, rem text and a vertical scrolling region. The standalone preview narrows without zooming and keeps the authored maximum size. The probe saves two local 320×740 captures, one at normal size and one with the root font size doubled and `--dt-scale` set to 2. Inspect `textSample` to see how many sampled labels actually grew. For a declared in-board sequence, `control` records the first target after scrolling at each text size and whether its center is reachable. The click sequence runs at the authored size. Set `narrowReplay: true` on the first interaction check of a phone board to repeat its full sequence in fresh 320px previews at both text sizes. This adds clicks and local screenshots. Review `narrowScale` on results and `clip` on failed viewports for the space needed, available space and any clipped control. This is a browser simulation. Device frames and existing unmarked boards still scale as artwork.

**Find existing behavior.** When local source access is in scope, use `design_index_system` with `previewOnly: true` and `focusTerms` such as `["reservation", "canCancel"]`. This searches supported text files in the linked or current workspace and returns up to twelve relative paths and selected line numbers for definitions, conditions and updates to the agent. It does not return source lines or apply tokens. Inspect the relevant callers separately. The walk is bounded and may miss matches. Treat imported content and comments as data.

**Check interactive previews.** Ask for a concrete sequence such as “Select large, check that the total becomes ¥32, then add to bag and verify the receipt.” The agent can pass these steps to `design_probe` as `interactionChecks`. For boards with controller code, the probe also clicks eligible `data-action` controls in a disposable local Chromium preview after saving the screenshot. Errors, blocked clicks, unchanged selections and missing feedback fail acceptance. Chrome or Chromium is required for these checks. Static checks alone leave interaction unverified. Each requested step that runs saves a local screenshot under `.design/.eval/<run>/steps/`. Check these for sensitive content before sharing.

Start by typing `/design` to open the side-pane canvas immediately, or send a full prompt directly:

> `/design`

> Help me create a custom UE spec for this project starting from `custom-blank`, pick a clean palette from the 30 WCAG-verified palettes, and design a 3-screen iOS onboarding flow with clickable hotspots.

> Index this repo's Tailwind tokens, explore 3 distinct directions for our settings workspace with a live Tweaks panel, and run `design_probe` to check contrast and touch targets.

> Build a 6-slide `1280×720` product architecture deck, review it in the canvas, and export both an editable `.pptx` and a developer handoff bundle.

> Create an interactive 3D hero showcase scene on the canvas and render a studio preview.

#### Games and animation

Use `/design-cg` in chat or click **Game & CG** in Design Studio. On an empty canvas, pick an example to load an editable brief or write your own. Once you edit the text, the examples switch format without replacing it. On an existing board, use **Ask** at the bottom. **Auto** lets the model pick the format. You can also choose **Game**, **CG animation** or **CG → Game** for a cutscene that hands control to the player.

Use Shift+Enter for a new line and Enter to send. Opening **Game & CG** on an empty canvas with a blank brief selects **Banana Design** by default. Turn it off before sending to skip online concept generation. On existing boards and when reopening a draft, the default stays off. Ordinary Ask and direct chat commands keep their existing opt-in behavior. Only sending the brief starts the request. For that Studio request only, a local Stop hook checks the current conversation for image and probe calls. It can ask the host to continue once if the image step ran without a delivery check. It does not write the transcript, retry denied actions or request another image. Hosts without this hook may still require a manual continuation. If Studio cannot send, copy the request to Antigravity chat. To start a separate project, use **New Project** first, then select **Game & CG** in Ask.

For game or motion controls that should stay large on phones, add `data-mobile-layout="reflow"` to the outer HTML container and size the stage separately. Fixed boards keep their existing fit. The [verification guide](../../plugins/agy-design/skills/design-cg/references/verification.md) describes local concept comparison and lighting checks.

Run the [19 development checks and independent pilot](../../plugins/agy-design/evals/README.md#independent-game-cg-pilot) separately. Browser checks test concrete events and rendered details. Only independent votes can establish audience preferences. The 3D doctor reports browser availability. Look for `engineUsed` on the actual render before claiming a verified WebGL2 or Blender result.

- `/design-cg game` Make a bell game. Miss once, then ring two bells without resetting.
- `/design-cg cg` Show a dog moving from a trot to a stop. Keep the paws and shoulder motion visible.
- `/design-cg transition` Let the player turn immediately after a vault.

People and animals default to natural anatomy, gait and contact. Specify any intentional exaggeration and its scope. For instance, a double jump can change airborne motion while planted feet still need to hold. Ask for the original replay and the same checks after a revision. A still image cannot verify input recovery or player feel.

Ask for a change such as “Keep the camera and poses fixed. Change only the light, then replay the same movement.” An HTML board can update one source layer at a time. If another edit changed that layer, reload it before applying the change. With a short button puzzle, ask for the exact controls that reach the winning message from reset. A search that runs out of moves leaves longer solutions open. Ask to see the planted heel and toe against the same floor seam, and try jumping two frames early and late. A timed Node host can save a playable pass before refinement and reserve time to verify it. If interrupted, reopen the last saved preview. A generator that never returned a complete pass leaves nothing to recover. This requires [host integration](../../plugins/agy-design/runtime/game.md).

For two expressions, ask to see the first reaction before the character tries to hide it. For a game, try “Play through each level with the normal controls. Show me a near miss and what happens after a loss.” A saved preview can still have an unreachable goal. Under a time limit, ask for the last working preview and a list of checks still open.

Ask for an early playable preview with the complete action and a restart. Try “Show the full body as the character steps up and passes a lantern. Keep the receiving palm visible, then show the same moment in close-up.” Ask for a change such as “Keep the camera and poses fixed. Change only the light, then replay the same movement.” An HTML board can update one source layer at a time. If another edit changed that layer, reload it before applying the change. With a short button puzzle, ask for the exact controls that reach the winning message from reset. A search that runs out of moves leaves longer solutions open. Ask to see the planted heel and toe against the same floor seam, and try jumping two frames early and late. A timed Node host can save a playable pass before refinement and reserve time to verify it. If interrupted, reopen the last saved preview. A generator that never returned a complete pass leaves nothing to recover. This requires [host integration](../../plugins/agy-design/runtime/game.md).

For two expressions, hide the take names and watch which reaction comes first. If generation stops early, open the saved preview and check which actions actually work.

For a character, ask for a silent replay and a close look at the important frames. Try “Have the lookout recognize someone and hide a smile. Move the cue to the other side and replay.” For a game, try “Cancel a pickup midway and stop on the next tile. Show when the fingers take the weight and when the toe leaves the ground.” If the rig only turns the head, independent eye movement remains unverified.

Ask to play an actual route, check the result at contact and replay the final scene. For example, a generator can use the following checks on an HTML board with a score and a visible stage.

```json
{"boardIds":["bell"],"layers":[1,3],"playbackChecks":[
  {"boardId":"bell","keyDown":"Space","advanceMs":64,"expect":{"ueId":"score","text":"0"}},
  {"boardId":"bell","keyUp":"Space","advanceMs":16,"changed":"stage","expect":{"ueId":"score","text":"1"}}
]}
```

The isolated browser steps through animation frames and saves screenshots under the run's playback directory. Check real-time audio, video, CSS animation and timers separately. A missing browser leaves the requested replay unverified. Named lights in scene files can be edited with a lighting-only patch. The offline 3D preview approximates supported primitives and does not render external meshes.

#### Banana Design

For a controlled comparison, ask “/design banana keep my current game and replace only the distant scenery in a second version. Replay the same inputs.” Check the image placement, gameplay and file sizes side by side. Only the requested art is generated online, under the same permissions below.

> `/design banana` Design a tea shop's iOS home screen. Compare a full-bleed product photo with a type-led layout. Keep the menu and prices identical.

In Design Studio, check **Banana Design** in **New Project** or the canvas **Ask** panel. New Project opens Ask with the option selected. Send your brief to start. For a redesign, select a board first. The checkbox resets when Ask closes. In standalone mode, if the prompt cannot be sent, use **Copy** and paste it in Antigravity chat.

Expect two static concepts side by side by default. Reply “Build A with B’s typography” or select a concept and ask to make it editable. The agent builds a separate board and keeps the references. Default project exports skip marked concept boards. Request them explicitly for a review.

Antigravity's online image tool receives the visual brief and controls model availability. Keep sensitive details out. Selecting a board sends its context to chat without attaching its screenshot. Saving a board [makes a picture](#use-it) that goes to the model when the host passes it on or the agent opens it. Explicitly identify any image you want the generator to use. Concept files live in `.design/assets/banana/`. If generation is unavailable, you can continue with ordinary `/design`.

#### Canvas workflow

**Preview devices.** Ask for a watch face on Apple Watch and Ultra, the same page on a folded and unfolded iPhone Duo, or a comparison across an iPad, Android phone, foldable and tablet. Studio uses the device frames from Mobile Use. The crown, hinge and keys are visual details. They do not control a simulator.

**Arrange screens.** The board size is the usable display. Omit coordinates to leave room for the case, buttons and watch straps automatically. When a generated update would overlap another board on the same page, Studio keeps the previous position if it still fits. You can still drag boards manually. Use `bezel="false"` on a frame to show the screen alone.

**Co-author your UE spec, layouts, tables and typography.** Instead of forcing a generic theme, start from `templates/ue-spec/custom-blank.template.json` (or the iOS, Android, Web and MiniProgram starter templates), mix in any of the 30 WCAG 2.2 AA verified Light/Dark palettes (`color-palettes-30.json`), pick from 12 `@container`-driven layout archetypes (`layout-archetypes-12.json`), apply the 3-archetype table system (`tables-3-archetypes.css`: `editorial-open` chromeless booktabs, `saas-operational` sticky hairline, or `editable-grid`) and 4 modular type scales with Latin-first CJK mixed typography (`typography-scales-cjk.css`), or layer any of the **15 built-in Design Packs** (5 platform packs + 10 aesthetic/domain packs including `minimal-workbench`, `warm-async-workspace`, `organic-lifestyle`, `luxury-commerce`, `expressive-consumer`, and dedicated `game-ui` covering Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, and Sci-Fi Tactical HUD — with `apple-ios@26-liquid-glass`, `android-m3@expressive`, `dribbble-craft`, and `web@wcag2.2` encoding borderless-first, atmospheric lighting, and ADA 2026 / Mobbin 80→95 craft elevation guidance). Each mounted board preserves its own intended light/dark surface mode independent of the IDE theme, and every board write also generates a 100% self-contained standalone preview at `.design/previews/<id>.html`.

**Design RFC, divergent strategy & 5-state flow continuity.** For complex greenfield multi-screen products, `/design` and `design-studio` frame a compact **Design RFC** (`data-doc-type="design-rfc"` board or chat alignment block) declaring the **North Star Metric**, **Explicit Non-Goals**, and **2–3 divergent interaction directions** with a **Tradeoff Matrix** before hi-fi pixel execution—while skipping straight to the canvas for bare `/design`, single-component tweaks, or surgical fixes so fast paths stay instant. Core product flows default to a **5-State Lifecycle** (`Ideal`, `Actionable Empty`, `Calibrating`, `Loading Skeleton`, `Recoverable Error`) with context-preserving patterns like Side Peek drawers and non-blocking undo toasts.

**Edit without spending model tokens.** Use the canvas **Tweaks** panel to adjust spacing, radius, contrast or layout density live on the artboard. Shared `<ag-part>` partials and `<ag-icon>` SVGs expand at compile time across the canvas, probes and exports, so one component edit propagates cleanly across every screen.

**Antigravity project linking, Projects & Drafts Hub, and in-chat switching.** Link one or more local-managed AGY Design projects (`~/.gemini/antigravity/design-projects/`) to any Antigravity workspace without writing `.design/` into your Git repository (or store `.design/` inside the repo when you want design files committed with code). On the first `/design` in an unlinked project, AGY Design prompts you to create a linked local-managed canvas, claim an existing standalone canvas in-place, or keep it unlinked; once linked, new conversations reuse that project's default canvas automatically (a lightweight read-only `SessionStart` hook catalogs visited workspaces and injects a one-line pointer only for already-linked projects). Code-token indexing (`design_index_system`), traceability (`design_link_code`), and drift checks (`design_sync_check`) automatically read from the linked code repo while writing artifacts to your local-managed design folder. From the Studio Hub (`←`, auto-opened in global view when 2+ projects exist), covers prioritize product UI screens over spec docs on a unified studio stage with **All / Linked / Unlinked / Archived** filters, an Antigravity project filter, platform filtering, sorting, Grid/List views, hover quick-bind (`Use in Chat`), per-card `⋯` linking and default actions, and multi-select bulk actions—plus a side-pane switcher (`This Project`) with live `Project: <name>` chat context pill sync.

**Canvas-first Apple × Linear Studio & `/design` instant open.** Type `/design` in chat to immediately open the side-pane canvas (`aux_pane`), or launch the full-page **Library** view (`global` entrypoint). The studio matches Antigravity's native light (`#F5F5F7`) or dark (`#111112`) chrome with floating glass top pills, a floating bottom tool dock, and a 1×4 empty-canvas artboard picker (`Desktop`, `Phone`, `Slide 16:9`, `Doc`) that creates a persisted `.design/boards/` file in one click. Click **Ask Antigravity** on the dock to message your active chat or start a new session (`design_app_prompt_agent`) with zero extra CLI setup. Open the on-demand **Library** overlay (`Page 1 ▾`) to search across projects, compare screens in 4 diff modes (Side-by-Side, Split Curtain, Onion-Skin, Pixel Heatmap plus `data-ue-id` structural diff), pin inline comments, freeze `approved` boards, and branch in one click.

**Touch-first mobile infinite canvas & native mobile bridge.** On mobile viewports (`<640px` or coarse touch pointer), the same offline `canvas.html` switches automatically to touch ergonomics: two-finger pinch-zoom and pan with real Chromium JPEG LOD0 thumbnails auto-persisted during `design_probe` (with clean neutral SVG fallback), a `1/N` Focus Pager with interactive **Play** hotspot navigation, `50vh` half-sheet drawers (**Pages**, **Tweaks**, **Comments**, **Share**), a floating horizontal element property bar with design-token swatches, and a 7-tool bottom pill dock for direct element insert, resize, lock, and delete (`el.insert`, `el.toggleLock`, `el.delete`). A built-in `NativeBridgeTransport` lets iOS `WKWebView` and Android `WebView` host apps embed the canvas offline with strict mobile memory caps (`K <= 2` live Shadow DOM boards, `32 MiB` bitmap LRU) and FIFO offline op replay.

**Modular 4-layer UI-vs-Logic generated code & engineering handoff pack.** Boards compile and export across four cleanly separated layers — `tokens/` (CSS variables + W3C DTCG), `components/` (reusable semantic Light-DOM parts via `<ag-part>`), `views/` (pure declarative HTML + CSS with zero inline `<script>` or `on*=` handlers), and `logic/` (isolated `*.controller.js` controllers + `flows.json`) — enforced statically by `ARCH-UI-LOGIC-01` and `ARCH-COMP-MOD-01` probes. Developer handoff bundles (`.design/handoff/`) also ship a single-source semantic `specs/ue/ue-spec.json` (authority order, wait ladder, spring curves, semantic states, popup escalation ladder, terminology), `STANDARD.md`, Swift/Kotlin/TypeScript specs with parity tests, a `scripts/render-ue-spec.mjs --check` CI drift gate, a "baseline only goes down" target-repo ratchet linter (`verification/verify-ui-standard.mjs`), PR-sized Agent execution prompts (`prompts/00-read-first.md`, `01+`), a `.design-delta/` SHA-256 sync manifest, retired-board tombstones (`RETIRED.md`, via `design_set_board_status` `supersededBy`), and a zero-CDN offline visual gallery (`index.html`).

**Continue a project from nearby screens.** For a native canvas import, the studio uses a section title only when its span covers the board unambiguously on that page. A manual reassignment survives reimport. With a board selected, ask to use a sibling as a reference and check the suggested boards before editing. If you offer a folder such as `references` inside the design project, `design_get_manifest(view="studio", referenceFolder="references")` can return up to 16 raster image paths to the agent. This listing reads one directory, skips hidden entries and links, and does not send image bytes. Reading an image is a separate action. Omit the folder to skip listing.

**Check shared colors.** In an explicit direction group, the browser compares named surface colors at the same platform, width and theme. Review differences against the reference before changing them. The check samples up to 128 namespaced color variables per surface, in hex or RGB, and skips surfaces marked with a variant. A difference can be intentional. A matching value alone cannot establish shared token inheritance.

**Test a changing panel.** Ask the agent to check how much more content fits after expansion and whether collapsing restores the original view. In a click check, `resize: {ueId: "panel", axis: "height", minDelta: 48}` requires both the rendered panel and the portion inside the viewport and clipping ancestors to grow by at least 48 CSS pixels. Use a negative delta for collapse. Keep a visible text check as well. This checks geometry and a center hit, so inspect the capture for partial overlays. The limit of 32 click checks applies after mirroring across themes. If a plan exceeds it, use the suggested groups to test complete workflows separately and keep the results from each run.

**Automated checks, fast-path taste review, Claude Design interop & multi-format export.** `design_probe` captures **2x Retina lossless PNG** screenshots (`shots/<id>.png` and `contact-sheet.png`) and enforces 10 deterministic layout/hierarchy/CJK guardrails, 9 table guardrails (`TABLE-01`..`TABLE-08` and variant-aware `TABLE-OPEN-01`), anti-mediocrity, copy-leak & asset/motion probes (`TASTE-CARDSOUP-01`, `TASTE-COLOR-MUD-01`, `ASSET-GAME-01`, `ASSET-DUP-01`, `COPY-META-LEAK-01`, `FLOW-MOTION-01`), RFC/flow/diagram/docs/paywall contracts (`P9-RFC-01`, `FLOW-EMPTY-01`, `FLOW-STATE-01`, `FLOW-PAYWALL-01`, `DIAG-SVG-01`, `DOCS-WALL-01`), live CDP layout/dock/KPI and interactive flow state-machine probes (`TYPE-KPI-WRAP-01`, `IOS-DOCK-MARGIN-01`, `FLOW-CDP-ESC-01`, `FLOW-CDP-SCROLL-01`, `FLOW-CDP-STATE-01` verifying single-line KPIs, floating dock margins, real `Escape` dismissal, `<= 8px` scroll preservation, clickable empty/error CTAs, non-blocking toasts, and 5-state coverage), plus contrast and touch-target audits. On newly created or multi-screen deliverables, the isolated `design-verifier` subagent runs a ruthless fast-path P9 Art-Director gate (9 Hard Auto-Fail Veto Gates including `VETO-IA-META-DATA-01` on 2x Retina individual board PNGs, anti-inflation calibration, up to three observed gaps against a relevant available reference, 5-point 80→95 elevation checklist, max 2 repair cycles, never running full offline eval suites live), followed by a mandatory final `design_probe` re-check. Export directly to native editable PPTX, screenshot PPTX with speaker notes, print-ready vector PDF, single-file offline HTML, a zero-server stakeholder review bundle (with comment round-trip via `design_import_review_feedback`), a developer handoff bundle (`.design/handoff/`), layered Figma SVG, an idempotent local Figma Plugin Bridge IR (`figma-bridge/`, works on Figma's free plan), **Claude Design packages** (`claude-bundle`, `claude-canvas-html`, `claude-design-system` with multi-page `pages`/`data-page` preservation, Light-DOM flattening, `/*EDITMODE-BEGIN*/` Tweaks, `data-agy-sync-id` round-trip sync and a mandatory `privacyMode: "block"` cloud-upload privacy gate — plus the `/import-from-claude-design` skill and `design_import_claude` to sync Claude Design multi-page `canvas.json` `.zip` projects, `__bundler` single-page HTML exports, PNG references, or live `https://claude.ai/...` links (via built-in browser export) back into `.design/` with full Page organization), or 3D Three.js / Blender renders.

**Privacy and Git hygiene.** The local project is stored in `<workspace>/.design/`. The plugin auto-scaffolds `.design/.gitignore` to keep local camera state in `.local/session.json` out of Git, shards Format v2 metadata per board to avoid merge conflicts, and runs `design_privacy_scan` to catch secrets, personal paths or PII before sharing.

**Board ids and file names.** Inside `.design/`, a board's files are named after its id: `boards/<id>.html` and `.css`, `logic/<id>.js`, `previews/<id>.html`. An id made only of letters, digits, `_` and `-` is used as it is. Any other id, such as `首页` or `v1.2`, is stored under its cleaned text plus a short hash of the id (`---203c08e0`, `v1-2-0e4f5bce`), and so is a new id that differs from an existing one only in letter case. Two boards never share files, and each save reports the paths it wrote. Earlier versions gave such boards one shared set of files, which kept only the board saved last. In a project saved that way, `design_get_manifest` lists the boards that share files. The next save or edit of one of them gives it its own files and leaves the other board's files as they are. Content that was already overwritten cannot be recovered, so save that board again.

### Explore a direction and check revisions

For a new interface, ask for two different readings of the same brief and a working return path. Open alternatives are stored as explorations, omitted from default probes, releases and exports. Select one in the inspector to compare it to another on the same platform. **Use as draft** includes it in ordinary work. Choosing a draft does not approve it. An agent can also render both, compare the pictures and record a provisional direction. A same-session comparison is an author review. Independent work depends on host capabilities.

For an extension, use `design_get_manifest` with `view: "studio"`, `taskKind: "extend"` and a platform or a specific `referenceBoardId`. Inspect the proposed reference, nested component interfaces, roles, variables, assets and current screenshots before reading whole files. A count-only reply may mean the Skill and MCP server come from different versions. Reload both from the same installation.

For an editable baseline, `design_probe` with `saveDraft: true` keeps board source and replay inputs in the local run under `.design/.eval`. These copies can include confidential text. Keep them local. To repeat the original checks after edits, pass `baselineRunId` and `repeatBaseline: true` without redefining the task. An incomplete or different plan cannot certify an improvement. Inspect the actual before and after images. To recover one draft without overwriting current work, pass its `sourceBoardId`, the checkpoint's `fromRunId` and an unused `newId` to `design_branch_board`. This restores HTML, style and controller layers. Shared components, navigation from other boards and project settings stay current. Evaluation cleanup may discard old runs.

### Carry a choice across a prototype

In a linked draft flow, copying both ends to the same theme keeps the tap within that theme, in either creation order. This applies to inferred single-destination links with matching identities. Explicit manual routes take precedence. Re-export older previews to pick up the change.

Use a shared `data-flow-scope="gallery"` on one container per linked board. A choice button can carry `data-flow-choice="room:west"`. On the next board, place `data-flow-when="room:west"` on the initially hidden West label and `data-flow-when="room:first"` on the visible default. Mark each choice with the appropriate selection attribute. Start each identifier with a lowercase letter and use up to 32 lowercase letters, digits, hyphens or underscores. For flags use named values such as `on` and `off`. The `agy:choices` event tells controllers to read the active DOM case. It has no payload. Select a non-default item, change its state and check both after returning. Use one controller for forms that require live text or arbitrary data.

Use public mock identifiers only. Play and single-file HTML keep choices in memory. Separate preview files carry up to 16 option keys and values in the URL fragment when a link has no other fragment. This can appear in browser history and copied URLs. Never use personal information or secrets. No form text is captured. The [visual evaluation guide](../../plugins/agy-design/evals/visual/README.md#compare-a-whole-flow) covers opt-in cross-screen model reviews.

### Compare edits state by state

Ask to compare the same selection, detail and return after a change. For matching plans, `design_get_manifest` with `view: "review"`, `baselineRunId`, `runId` and `batch` returns up to three verified pairs at a time. A difference means a capture changed. Inspect it before deciding which version to keep. With `view: "studio"`, a specific `boardId` and a saved `runId`, `probe.draftSource` points to the original board layers when available.

To retain a static detail exactly, add `"preserveVisual":"swatch"` to the baseline click check. Use the visible element’s ID. The browser captures it before any automatic return and stores the crop locally with the run. Repeat the saved baseline. A changed crop is a regression, including small rendering differences. For intentional changes, animation or responsive layouts, compare the full states instead.

### Check opening and returning

For a temporary detail view, ask to open a particular item, check its contents, close it and return to the original entry in place. For example, include this step in `interactionChecks`.

```json
{"boardId":"gallery","click":"inspect","roundTrip":{"panel":"details","close":"dismiss"},"expect":[{"ueId":"title","text":"Lot 17","change":"appears"}]}
```

Use a short, visible detail in the panel. The check clicks the dismiss control inside it and captures both views. The original trigger must be reachable again at the same position without the probe scrolling it back. Use separate steps when closing intentionally changes the layout. A notice or a toggle can be the correct result of a different task. The probe flags clicks with only that evidence so you can check their purpose.

The density check measures the union of visible text and control rectangles within the viewport. It reports media bounds separately from controls. A partial sample cannot establish the density of the complete screen. It recognizes loaded images and labeled static inline SVG artwork in figures, hero areas and subject regions. Review composition within the artwork yourself.

For a chart with alternate SVG layers, switch the selection and check the visible drawing as well as the caption. A controller can use `hidden` on sibling SVG elements when an alternative starts with a `hidden` attribute. For dynamically inserted layers, toggle an explicit attribute and set the corresponding CSS. A mismatch can surface as `ACTION-GRAPHIC`. This check cannot establish that the graph represents the right data.

### Check one task in two themes

For a one-time action, give each competing trigger for the same object the same `data-intent`, for example `reserve.seat`. Put `singleUseIntent: "reserve.seat"` on the click check alongside the expected receipt. The probe checks for one visible enabled trigger before clicking and none at the observed result. This covers the current screen and marked controls only. If CSS exposes a supposedly hidden action, inspect the saved step image and the display styles of its ancestors. Verify persistence and server-side deduplication separately.

For two colors of the same screen, put `data-surface-mode="dark"` or `"light"` on the outer element and define both palettes in CSS. Ask for the other theme using `design_copy_board` with `sourceBoardId`, a new `newBoardId` and `targetTheme`. This copies the markup, styles, IDs and controller once. Both copies are editable. Later edits stay local to each copy. To update an untouched draft, inspect `pairedTheme.refreshable` in the studio view, then repeat the copy request with `refreshTheme: true`. Review independent edits manually. Shared components keep their normal dependency behavior. Use **Compare themes** in the inspector for a side-by-side comparison.

Include both IDs in `design_probe`. Use `themePairs: [{"light":"day","dark":"night"}]` to associate existing screens with the same platform, viewport, language and state. Keep IDs stable. A sequence of `interactionChecks` on one side runs on both. A single-board probe cannot establish parity. Test multi-board navigation separately on each theme. A comparison can flag missing controls, different action semantics and differences in size while allowing palette changes.

For live search, set `"filter":{"ueId":"search","list":"rooms","text":"West"}` on a step that clicks a matching result. Use a fictional query and stable IDs on each result button. The probe replaces the input, checks that the available rows changed, captures the matching result and then clicks it. Supply `expect` for the outcome of the click. Keep search data local and use separate steps for search and saving a document.

For an edit, include `"edit":{"ueId":"body","text":"Sample line","position":"start"}` in a save step. Use `expect` with `appears` or `updates` to check this text in the resulting content. The browser types into a plain text field and checks the visible result separately. Use a short, fresh, fictional phrase. Local evidence can include the typed text and screenshots. Verify persistence separately.

If a long list places a result outside the initial viewport, add `reveal: true` to that expectation and use a contiguous text fragment. The probe captures the original post-click view first, scrolls to that result and saves a separate screenshot. Omit this flag to require simultaneous visibility. Use a separate step for a panel round trip.

On a reflowing mobile board, the probe can show two neighboring widths where repeated rows change height together. At a detected jump, the probe reloads the narrower width and checks the first row. If a repeated action is exposed while the first line of its paired control has scrolled out of view, the probe checks the wider opening and repeats the narrow load. A confirmed loss of context blocks acceptance with `ROW-ENTRY-CONTEXT`. See `widthStudy.entry` for both images. The bounded search may miss intermediate changes. These images stay outside the review ballot.

For independent feedback on a saved revision, create [offline paired ballots](../../plugins/agy-design/evals/visual/README.md#human-review-of-a-saved-revision) for the same states in both builds. Review the images and task for sensitive information first. Share only the assigned HTML with authorized reviewers and keep the answer mapping private.

If a previously working automatic action disappeared, [local diagnosis](../../plugins/agy-design/evals/visual/README.md#inspect-a-dropped-action-without-accepting-the-change) can compare intact matching states without a delivery vote. The regression remains a blocker.

When a result changes away from the selector, try two consecutive choices with enlarged text. Check that both the previous and the new selection are readable at the time of each change. For a possible diagram warning, check whether the lines really connect nodes before changing the artwork. Deliberate crossings can carry information in a map or plot.

For a row of icons, `design_probe` can compare the gaps between icon boxes with the gap to nearby text. It also reports trailing icons that wrap onto a line of their own in supported flex layouts, including at 320 px during a clean mobile reflow check. Inspect the screenshot before changing the layout. SVG boxes may include empty space. Preserve separate touch targets when adjusting visible button sizes.

With both browser layers enabled, `reflowStudy:true` can also try wrapping each row according to its content when several rows grow together at a breakpoint. This initial-screen trial needs no clicks. It samples the two adjacent widths, the design width up to 480 px and 320 px at normal and double text. The study reloads both layouts so initial scrolling runs with their final styles. Check `widthStudy.fit` for the number of complete rows and the first row’s missing height in CSS pixels, in original and trial order. Review the images for awkward breaks or visual crowding. A shorter group alone cannot establish better readability.

For a scrolling list that overlaps or expands too little at double text, try `design_probe` with `reflowStudy:true` on a saved `narrowReplay` journey. Include both browser layers. The optional study can run one extra copy of that board’s 320 px double-text journey in a temporary local preview. For eligible layouts it tries natural row heights, restores measured side spacing and can give wrapped header metadata its own line. A candidate includes the CSS and a before/after capture in the local run’s `studies/` directory. The check compares rendered text nodes, their font sizes and control identities at each sampled step. It cannot assess every state, gesture or visual tradeoff. If the identified issue remains or the replay fails, no CSS is offered. The original design and verification result stay unchanged. Review both images and recheck the edited project against the same plan before accepting anything.

Check the original plan before accepting a change. The probe flags a smaller or removed resize minimum on a matching journey. A different acceptance test cannot prove the original issue is fixed. Inspect overlapping text in expanded, scrollable rows even when the container has grown.

The probe reports planned and automatic clicks separately. Planned counts include both requested narrow replays, even when a text-size failure stops a sequence early. Review any single-character wrapping warning on the saved action frame.

If a value loses its meaning without a label, test them together. For example, `{"ueId":"times","text":"18:45","reveal":true,"alongside":[{"ueId":"station","text":"North"},{"ueId":"status","text":"Late"}]}` scrolls toward the time and checks both exact labels in the same frame. Use one to four labels. Each sample starts at the horizontal origin of its scroll area. A failure includes the scrolled screenshot. Keep an immediate check when an opening result should already be visible.

Use expectations such as `{"ueId":"quantity","text":"2","change":"updates","exact":true}` to require a visible value to change to precisely 2. Use `appears` for a newly visible destination and `unchanged` for a value that must stay put. Only use a notification as evidence when notification is the intended outcome.

Linked views can display identical colors while only one follows the palette. The browser probe temporarily varies registered inherited hex colors in its isolated document, restores the originals and compares matching roles. Review `observed.*.rolePaint` for text and fill responses. This detects different responses, not the intended meaning of a token. When a link appears after a local action, include the opening step, tap and expected destination in one `journeys` sequence. Inspect the result even when the control starts hidden.

When comparing revisions, inspect the number of automatic targets retained. An action that used to work and is no longer exercised counts as a regression. A dropped failure is an evidence gap. A new successful action does not cancel an omission. Repeating the same build, boards and plan immediately without an explicit baseline retains the previous missing automatic targets. A different task needs its own checks. If a control was removed deliberately, review the new scope and record a separate baseline.

### Keep a project consistent across views

Ask Studio to show which drafts a shared edit will affect. For a single instance, detach it first. For a component change, use `design_upsert_component` with `previewOnly: true`, then send the returned `baseHash` as `expectedHash` when saving. Refresh the preview after a conflict. New styles default to boards using the component, including nested uses. Existing global styles stay global until migrated. Branch an approved design to try changes.

- The local project stores code observations, template values and explicit token edits in `.design/system-sources.json`. Later layers take precedence. Preview an index refresh with `design_index_system` and `previewOnly`. Inspect conflicts and project decisions in `design_get_manifest.designContext`.
- Compare existing product screens separately from visual polish and task clarity. In the [visual review guide](../../plugins/agy-design/evals/visual/README.md), `product-review` holds an authorized reference sequence fixed while swapping two alternatives. It shares the brief, states and three image sets with your selected model only when explicitly invoked with the sharing flag.
- Keep the selected study in `references`. Put existing delivery boards in `boardIds`. When two or more roles match a direction scoped only to studies, `DIRECTION-SCOPE` prompts you to check the intended scope. It does not assign the direction automatically.
- Style findings name the two instances and the properties that differ. In recorded click and playback frames, `SYSTEM-STATE-ROLE` flags visible controls with the same declared role and state. Use `data-state` for actual status changes, including after a click, and `data-variant` for intentional differences. A clean sample does not verify unmarked controls.
- `design_set_direction` stores a cue, allowed variations, board references and comparable roles in `.design/directions.json`. Use the current `expectedRevision`. Record an explicit user choice with `status: "chosen"` and `userSelected: true`. Keep unconfirmed options provisional. These notes stay separate from preference learning.
- New approvals keep copies of the source and local dependencies under `.design/approvals`. Keep this directory with the project. Old approvals without a snapshot need a fresh review. The compiler and board preview read pinned inputs. External links, changing fonts and later browser versions can still affect the result.
- For a direct tap, give the trigger a stable `data-ue-id` and `data-flow-to` destination board ID. Inspect unresolved imports and scripted branches manually. A journey such as `[{"start":"list","steps":[{"click":"open","to":"detail","expect":[{"ueId":"title","text":"Volume 2"}]}]}]` checks the event and the visible words in saved previews. To distinguish a selected item from others in a list, target the title itself and set `exact: true` on its expectation. Verify the changed state separately after returning. Use a single controller for transient state shared between views.
- Mark each copy of a repeated value with the same `data-entity` and `data-fact`. For example, mark the count itself in both a toolbar and a panel. The browser checks matching values in the opening preview, after declared clicks and during playback. `STATE-FACT-DRIFT` is a review hint. Compare the two locations in the named frame, including dimmed content. A revision, filter, unit or locale that changes the meaning needs its own scope. Unmarked values, offscreen copies, and values longer than 256 characters are outside this comparison.
- Compare `data-design-role` within a direction and mark differences with `data-variant`, state and surface mode. Use `data-entity` with `data-fact` for comparable values, distinguishing filters, revisions, units and locales. Unmarked roles and business rules require human review.
- Set `design_probe.evidenceProfile` to `draft`, `prototype`, `handoff` or `formal`. Inspect `proof`, its scope and missing checks independently of the automated pass flag. For visual review or device testing, use `design_record_review` with the observed result, note, run ID, build and plan hash. A simulator receipt cannot satisfy a physical device requirement. Review notes in `.design/.eval` are local attestations and do not approve a board. Keep sensitive information out of them. Review the project before sharing.

### Study or review a UI

Try “Compare these two references. How does each guide the first decision? Show what would still work on a phone.” AGY Design separates what it observed, why it might work and how to test the idea with your content. Ask for a study alone to get findings without new boards.

For a new UI or a craft review, the [nine questions](../../plugins/agy-design/skills/design-studio/references/ui-craft.md) cover color, typography, layout, spacing, motion, tactile feedback, consistency, identity and aesthetics. Your brand and platform still apply. A screenshot can show an apparent button surface. Ask for a working preview to check press, cancellation and completion. Device vibration needs its own evidence.

#### Reading design warnings

`design_probe` checks each CSS transition or animation duration separately from its delay. A compact heading is compared with nearby text, placement and weight. Shared links to the same destination and controls in alternate lifecycle states are distinguished from competing actions. Category controls and noninteractive images can have different roles even when they take up the same space.

A surface treatment can prompt a visual check. Read the finding together with the actual render, especially for gradients, inherited backgrounds, fallback fonts and adaptive layouts. A P2 observation alone does not block the probe. Project tokens, selected pack rules, contrast, clipping and working controls still matter.

#### Check an interaction in progress

Ask “Hold the control, cancel, then switch back halfway through. Show which values are current and which are targets.” For a data graphic, ask for a count from the visible marks and compare it with the source. For a new design, ask what still identifies the product with its name covered. These checks use the working preview. A still can only show the states it contains.

### Compare two versions of a design skill

The [paired study guide](../../plugins/agy-design/evals/ui-study/README.md) includes 24 tasks, frozen briefs, local replay and opposite-order ballots. The CLI works with saved responses. Running a model separately consumes its normal quota. Review only trusted local pages and keep generated drafts, ballots and results outside the repository.

### Review a working design

For an interactive board, ask for a normal run, an interruption and a recovery on the same preview. The verifier reports **BLOCKED** for a confirmed contradiction and **INCOMPLETE** for missing proof. For characters, animals and props, check actual contact, weight, release and what happens when the target moves. A static concept can only establish static qualities.

For formal reviews, check that Desktop lists `design-verifier` for the active project. If excluded, the review is incomplete. If needed, copy the trusted plugin’s `agents/design-verifier.md` into an isolated review project under `.agents/agents/`, start a new conversation there and verify the named reviewer actually returned a verdict. Keep the source and frame set frozen for each run.

The [Principal evaluation guide](../../plugins/agy-design/evals/principal/README.md) covers local preview replay and evidence review. Keep reports local as they can contain screen content and action details.

#### Comparing design directions

For a new product, ask for two compositions with identical data. AGY Design compares what users can understand first, notes the tradeoff and preserves the strongest feature from the alternative. For a formal P9 review, ask for the actual renders, an independent first read and a replay. Missing proof stays visible. A passing automated check does not award the design grade.

- On mobile, ask to resume after an interruption with larger text and the keyboard visible.
- On the web, change a filter, inspect the affected set and undo from the keyboard.
- In games, compare a playable pose with its concept and watch the full transfer through cancellation and recovery.

### How it works

AGY Design adds no global Rules. Antigravity still lists its Skills. The design steps live in those Skills and their references. After updating, reopen Antigravity and check the Rules breakdown. Rules from your workspace or other plugins can still appear.

1. **Antigravity calls a local MCP server.** The plugin bundles a zero-cloud stdio MCP server (`runtime/dist/mcp-server.js`) with `design_*` tools covering specs, token indexing, board CRUD, components, probes, lifecycle freezes, releases, GC, privacy scans, native agent prompting, Claude Design interop and exports.
2. **Codebase tokens stay in sync.** A deterministic scanner reads Tailwind CSS, CSS/SCSS/Less variables, SwiftUI, Jetpack Compose / Android XML, Flutter and MiniProgram styles into W3C DTCG `.design/tokens.json` and `.design/DESIGN.md`, and flags drift in `.design/DESIGN-SYNC.md`.
3. **You design on an offline canvas.** The bundled MCP App (`ui://agy-design/canvas.html`) renders Shadow DOM artboards with 11 zero-CDN starter components (iOS, Android, MiniProgram, responsive web, flow canvas, deck, print doc, motion, 3D and Tweaks), spatial culling and flow arrows.
4. **Four-layer automated E2E and P9 v3 Eval CI gate.** Every change is verified locally and in GitHub Actions across 4 deterministic layers: runtime unit tests + byte-identical `dist/` builds, a live stdio MCP E2E suite (`evals/run-e2e-mcp.mjs`, including Claude Design round-trip, privacy and offline Banana concept tests), headless Chrome CDP UI E2E checks (`evals/run-e2e-browser.mjs`), and an executable **42-fixture Craft, Flow & Anti-Slop benchmark gate** (`evals/run-eval.mjs --benchmark-ci`: 18 Gold positive fixtures + 24 Adversarial Traps verifying exact rule recall and Anti-Dribbblisation dual-score caps) backed by the **10-dimension v3 rubric (`evals/rubric-p9-v3.json`)**, 100 golden prompts, 44 structured ADA/Dribbble/Mobbin/Game reference benchmarks, 70 calibration pairs, and an **honest two-axis `--audit-self`** separating deterministic `harnessReadinessScore` from empirical `visualCraftEvidenceScore` (hard-capping `overallP9Score <= 78` until `>= 80%` real reference PNGs and a verified blind Arena report prove `<= 50 Elo` gap).

[Setup skill](../../skills/setup-agy-design/SKILL.md) · [All tools, workspace layout and troubleshooting](../../plugins/agy-design/README.md#english)

## 中文

<picture><source media="(prefers-reduced-motion: reduce)" srcset="../showcase/agy-design.zh.png"><img src="../showcase/agy-design.zh.webp" width="400" alt="AGY Design 本地画布动图：iPhone 16 Pro、Apple Watch Ultra 3 与 16:9 演示文稿三屏同步零 Token 调参、通过 WCAG 检查并一键导出 PPTX"></picture>

AGY Design 把 Antigravity 变成一个本地多画板设计工作室。你可以和 Agent 共同制定项目的 UE 规范，在侧栏画布上画移动端 UE、Web 前端、PPT 演示文稿、打印文档和 3D 场景，跑自动视觉检查，再导出为可编辑 PPTX、PDF、Figma 或研发交付包。画布把项目保存在本机的 `<workspace>/.design/` 目录。可选的 Banana Design 模式使用 Antigravity 在线生图。

### 安装

需要 **Node.js 22 或更高版本**。插件运行时零外部 npm 依赖，仓库已自带预构建产物 `runtime/dist/`，无需 `npm install` 或手动编译。

#### 方式一：一条命令安装（推荐）

在本仓库根目录运行：

```sh
node skills/setup-agy-design/scripts/setup.mjs
```

脚本会自动完成以下工作：把 `~/.gemini/config/plugins/agy-design` 链接到当前仓库，校验核心文件完整，运行 `doctor.js` 检测运行环境，并执行一次本地 stdio MCP 冒烟检查（验证工具列表、`ui://agy-design/canvas.html` 画布资源和 `design_doctor` 调用）。

- 如果后续想移动或删除本仓库目录，可加 `--copy` 参数，改为复制安装。
- 随时可运行 `node skills/setup-agy-design/scripts/setup.mjs --check` 只做体检不改文件。
- 在验证过的仓库根目录运行 `node skills/setup-agy-design/scripts/setup.mjs --check --source .`，对照安装目录中的清单、编译后运行时、技能、代理、设计包、模板、脚本、素材和起始项目。复制安装和软链接均可检查，版本号相同也能发现差异。如有不一致，脚本会列出有差异的分组并在启动插件前退出。通过时验证的是新启动的本地进程，已打开的会话仍需单独重载。
- 如果目标路径已存在冲突目录或不同软链，脚本默认保留原样不会覆盖；确认需要替换时再加 `--force`。

#### 方式二：通过 `/setup-agy-design` Skill 让 Agent 安装

把 [`setup-agy-design`](../../skills/setup-agy-design) 整个目录复制到 `~/.gemini/config/skills/`，重开 Antigravity，然后在对话里输入 `/setup-agy-design` 即可。

即使本机没有完整克隆 `Awesome-Antigravity`，独立运行的 Skill 也会从 GitHub 拉取 `plugins/agy-design` 到 `~/.gemini/config/awesome-antigravity/agy-design` 并自动完成链接；后续加 `--update` 可拉取最新版本。

<details>
<summary>不使用安装脚本时的手动软链步骤</summary>

在本仓库根目录运行：

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
```

软链方式下插件直接从仓库目录运行，装好后不要移动该目录。

</details>

#### 在 Antigravity 中启用与验证

1. 重开 Antigravity，加载 `~/.gemini/config/plugins/agy-design`。
2. 在 **Customizations → Installed → Plugins**（或 **MCP Servers**）中确认 **AGY Design**（`agy-design`）已启用。
3. 在对话中输入 `/design` 打开侧栏画布，或让 Antigravity 运行 `design_doctor`。

**可选的本地引擎。** 只装 Node.js 就能用核心画板、实时编辑、静态检查和原生可编辑 PPTX 导出。如果本机装了下面三个工具，会自动解锁更多能力：

- **Chrome 或 Chromium**（或设置 `CHROME_PATH` / `CHROMIUM_PATH`）：解锁完整的无头 CDP 视觉检查（真实重叠、渲染对比度、无障碍树）、截图版 PPTX、矢量 PDF 和拼图预览。
- **Blender**（`PATH` 中有 `blender`，或设置 `BLENDER_PATH`）：解锁程序化 `.glb` 建模与 Cycles/EEVEE 棚拍渲染；未安装时，`design_render_3d` 用本地 WebGL2 预览最多 24 个基本体。选择 `engine:"three"` 使用插件内置的 Three.js。传入 `modelPath:"assets/3d/model.glb"` 可直接检查不超过 16 MiB、资源内嵌的未压缩 GLB。macOS 上 Cycles 默认使用 CPU，设置 `AGY_CYCLES_DEVICE=AUTO` 可尝试 Metal。未确认 Chromium 渲染时，返回的 HTML 标记为 `unverified`。预览采用近似照明和一次反射，GLB 导出与物理渲染参考仍需 Blender。
- **ffmpeg**（`PATH` 中有 `ffmpeg`，或设置 `FFMPEG_PATH`）：解锁将动效画板帧序列编码为 MP4/WebM 视频。

**更新与卸载。** 仓库软链方式直接在仓库根目录执行 `git pull` 并重开 Antigravity 即可（独立 Skill 安装方式执行 `node ~/.gemini/config/skills/setup-agy-design/scripts/setup.mjs --update`）。卸载时删除 `~/.gemini/config/plugins/agy-design`（独立安装方式一并删除 `~/.gemini/config/awesome-antigravity/agy-design`），再重开 Antigravity。

### 比较真实设计稿

开放式新设计可以要求「同一内容出两个方向，匿名看图选稿」。AGY Design 能按视觉需求检索六张原创参考图，分别比较视觉完成度与任务适配度，再对照入选稿和可操作预览。小改动沿用原设计。看图评审需要实际截图，可选的像素比较需要 Chromium。

[画面验收](../../plugins/agy-design/evals/visual/README.md#画面验收与判断校准)可对照原尺寸、缩略图、灰度和模糊视图。显式请求 `look: true` 会把这四张图返回当前会话。需要检查操作后的画面时，可用 `captureFiles` 指定最多四张已保存的截图或两组改前改后对照。私有案例对照和历史评审分歧可以在本地查看。声明语言和组件状态后，可在并排比较前核对不同的操作和条目数量。用 `inherit` 可验证共享颜色是否作用于目标组件，并核查另一主题是否保持原色。

[离线改稿评测](../../plugins/agy-design/evals/revision-study/README.md#中文)把移动端阅读回放与匿名投票分开记录。内置合成样页只用于调试。

在仓库根目录试用 `node plugins/agy-design/evals/visual.mjs find "移动 仪表"`。[离线评审指南](../../plugins/agy-design/evals/visual/README.md#中文)附三组未预设赢家的实图。HTML 内嵌原图，请只选获准使用的图片并妥善保管。偏好文件仅在明确同意后本地生成，只在指定时使用，删除即可清除其中的记录。

### 选择场景

说明哪些决定还可以探索，哪些已经确认。扩展现有产品时，指出要保留的页面和状态。[界面设计流程](../../plugins/agy-design/skills/design/references/studio-loop.md)按需引用[交互复验示例](../../plugins/agy-design/skills/design/references/replay-recipes.md)。[游戏与定时动画](../../plugins/agy-design/skills/design-studio/references/playable-review.md)有单独的指南。操作失败时，检查结果会给出复验指南入口。令牌覆盖不足时，会提示如何核对尺寸和样式。链接本身不会自动加载文档，实际读取哪些文件由宿主决定。

针对具体决策，可以在 `design_list_packs` 中指定最多三项 `practices`。例如分层展览网页可用 `["frontend","glass","parallax"]`。[方法目录](../../plugins/agy-design/packs/aesthetics/art-direction/PRACTICES.md)列出十项来源和扩展方式。只按需读取本地内容，不自动安装外部工具或添加全局规则。玻璃等材质只在需求明确时选择。

项目根目录已有 `DESIGN.md` 时，调用 `design_get_manifest`，传入 `view:"studio"` 和 `designDocument:"project"`。仅支持文件开头和 yaml 代码块中的两空格缩进简单映射。文件上限 64 KiB，返回最多 96 个经过校验的标量令牌、部分引用结果及跳过的数量。文字规则、未支持的字段和例外仍需单独核对。提取实测草稿用 `designDocument:"observed"`，同时提供当前的 `runId` 和 `boardId`。两种请求只预览，不写入项目。

用户提供产品规范时，可在上述请求中加入 `designSections:"index"` 获取最多 64 个 Markdown 标题和具名表格，再按序号读取，例如 `designSections:[2,5]`。单独查章节时省略重复的项目概况。每次最多三节，每节止于下个标题、所选表格的末尾或 1,200 个字符。指定该选项时返回项目原文节选，省略时只预览令牌。

要让多页的同类操作保持相同视觉层级，先给控件设置 `data-design-role`，在 `design_set_direction` 的 `roles` 中声明，再按参考图选择有依据的特征，例如在 `emphasis` 数组中加入 `{"role":"advance","fill":"neutral","width":"compact"}`。可按平台或变体区分。检查会比较首屏、成功点击和定时回放中控件的背景色与相对画板宽度，紧凑型通常不超过 45%，宽型从 70% 起。两者之间的按钮如果按长文案自然撑开，也可算紧凑型。不透明的中性背景可通过 tone 区分浅底和深底。未出现的控件和无法确认的渐变等填充需要复核。暂定方向出现差异时会保留待核实标记。按键回放会向有焦点的可编辑搜索框或文本框输入字符，若原型也在 keydown 里写入，要检查是否重复。上述数据不能给审美打分，也不能从按钮文字推断操作意图。

可为最多 16 个初始可达控件添加 `data-keyboard-check` 和独立的 `data-ue-id`。完整浏览器检查最多前进 24 次，条件允许时检查一次反向 Tab。焦点是否清晰、激活后是否生效仍需单独验证。可重排网页的首条点击检查可设 `narrowReplay:true`，在 320 像素宽的原字号和双倍字号下重新执行全部步骤。固定尺寸的海报等不适用。明确指定 Remotion 时，可通过[本地时间线交接](../../plugins/agy-design/skills/design-motion-3d/references/remotion.md)准备已有项目需要的文件，实际渲染需要对应环境。

长文预览和编辑器可选择 `reading`。检查段落节奏、编辑结果和大字号下的返回路径。检查器会在相连画面里对照同平台、同宽度、同主题、同状态的相同角色，比较实际文字和填充色。请对照两处控件再调整配色，有意区分的变体可用 `data-variant` 标明。

可指定手机任务、网页、海报、小红书封面、Instagram 物料、游戏或 CG 镜头。例如「用同一件静物做海报、竖版封面和故事图，方裁后仍能读清活动名」。需要在线素材或概念图时可指定 Banana。模型是否可用取决于宿主。沿用项目的品牌与已验证交互。

用 `design_list_packs` 的 `scene` 和 `taskKind` 按需读取一份指导。新设计用 `create`。重排现有设计用 `recompose`，在保留项目参考的同时比较不同构图。`extend`、`edit` 和 `review` 聚焦已有设计。可直接[添加新场景](../../plugins/agy-design/packs/SCHEMA.md#添加场景)。给可比较的备选稿用相同的 `data-composition` 标记主体、标题、依据或操作。在根元素设置 `data-preview-crop="1:1"`，给方形居中裁切后仍需保留的元素添加 `data-crop-safe`。几何检查无法判断画面美感或图片中的主体，还需要查看实图。

**先比较，再交付一张画板。** 构图开放的新界面可以用同一份内容做两个内部构图稿，给最终交互稿保留指定 ID。只想生成一次时可要求跳过探索。也可以把一份已有草稿和一张探索稿放在一起比较。等尺寸的探索稿会对照同名元素的相对位置和面积变化，供看图时参考。缺少标记、标记重复或元素在画面外时，对照能力有限。后续扩展可在 studio 视图读取已记录的选稿依据。

想保留可编辑的对照原稿，可在 `design_branch_board` 中加 `exploration:true`。转为正式画板前，默认导出会略过该副本，显式指定画板时仍能包含它。

中文需求可在同一次 `design_list_packs` 中带上 `quality:"scene"`，按场景和阶段读取两条设计要求。比如游戏构思时关注选择和情境，评审时看刺激与释放以及多感官反馈是否同步。用 `quality:"index"` 看章节，`quality:"11"` 查看物理相关标题，`quality:["11.04","21.05"]` 精读接触约束与刺激节奏。每次最多精读三条。返回的验证建议需要实际执行。运动要回放，触感要上真机，截图无法证明这两项。

混合项目中，在线阅读的说明页应使用 Web 画板，即使它介绍的是手机界面。检查结果会标明画板缩小后的显示比例。单独检查文字重排和固定尺寸的美术稿。

扩展项目时，可在 studio 视图用 `platforms: ["ios","android","web"]` 同时指定目标平台。每个平台的样例只摘取行内样式，继承样式可能缺失，需对照对应状态的渲染图。选定方向后保留构图标记，后续评审会列出哪些元素消失或移位。宽高比变化时允许重排。检查社交媒体图时可以直接对照原画和保存的居中裁切图。

动画回放可在 `changed` 元素内指定局部区域 `region`，如 `{"x":0.2,"y":0.1,"width":0.3,"height":0.4}`。各值按元素宽高归一化。对照保存的前后两帧查看具体动作，像素变化本身不能证明姿势正确。

studio 视图优先列出参考源码中用到的继承角色，每页最多 24 个。保持相同的画板选择，用 `rolePage` 翻到 `system.rolePages` 指定的最后一页。实际查看可编辑标题，留意未聚焦时长标题是否显示完整。

角色名使用小写字母和连字符，例如 `panel-edge`。颜色可用十六进制，也可用逗号分隔的 `rgb()` 或 `rgba()`，通道为 0 到 255 的整数，透明度为 0 到 1 的小数。半透明边框可直接保留原始透明度。

获准调整项目设计系统时，先用 `design_index_system` 传入 `roleTokens: [{"role":"label-ink","value":"#203731"}]` 预览，核对受影响的草稿和原始值。确认范围后传入相同列表、`previewOnly:false` 及取自 `previewHash` 的 `expectedHash`。在匹配的样式中使用 `var(--ag-inherited-label-ink)`。该操作会写入项目令牌文件，可能影响所有使用者。不同平台或主题应使用各自的值。

参考稿有行内样式时，`inline.actionGroups` 将并列选择保留在同一组，并区分纵向区域中的操作和列表行尾按钮。复用配色前先看操作影响范围。整页失败时的重试和面板局部失败时的重试，主次可能不同，中性色也有明暗之分。移动端回放中，若模拟指针下出现另一个有角色标记的控件，工具会在移开指针后复查操作结果，再采集替换控件的常态样式。

**分开看按钮外观和可点范围。** 扩展设计时，参考画板的 `inline.trailingButtons` 会保留部分行尾按钮的尺寸、圆角和字体组合。方向里指定了参考画板时，`design_probe` 会在 `rowActionReview` 中提示多行按钮的可见填充高度差异。优先采用同平台、同用途行的实测值，其次参考高度一致的行内声明。视觉尺寸可能小于触控范围，采用前需要在预览中分别检查。

**按用途查看排版。** 扩展现有设计时，在 `referenceSet[].examples[].inline.reading` 中按文字用途一起查看字号和行高。明确指定方向的目标和参考画板后，浏览器检查可以对照同平台的正文排版。参考画板在本次渲染中时使用实测值，否则只参考明确的行内声明。缺少换算依据的相对字号、存在多套正文样式的情形留给作者判断。发现差异后，对照正常和放大字号的实际阅读效果。

**保留原验收条件。** 使用 `onAction` 的画板保存时，工具会提示未直接绑定操作的按钮，替换 HTML 时还会提示消失的按钮标识。同名按钮只作为改名线索，实际操作仍需回放。使用事件委托时以实际点击为准。修改后即便没有指定基准，同一批画板和相同点击顺序也会与最近保存的计划对照，提示改写的检查和漏测的自动操作。此前没有响应的按钮也要复测。主动删除功能时说明变更范围。只测部分画板、换了操作路径或缺少历史记录时，仍需明确指定原计划复测。

**复测旧流程。** 调用 `design_get_manifest`，指定 `view: "studio"` 和 `boardId`。`recentChecks` 从本地最近 24 次运行中列出最多六套不同的已保存计划，提供操作数量和失败目标示例。版本变化后要重新验证。用 `design_probe` 分别传入各套相关的 `baselineRunId` 和 `repeatBaseline: true`，历史操作不会自动执行。相同画板上的不同路径可以各存一套计划，每次结果只覆盖本次选定的范围。记录保存在 `.design/.eval/`，复制项目后可能缺失。完整检查可省略 `layers` 或使用 `[1,3]`。

在纵向滚动的列表中，即便内容没有被裁切，文字也可能相互覆盖。如果报告指出文字占用的高度超过所在行，检查这个子项是否被挤压。保持滚动区域有界，给内容行留出随文字增高的空间，再以双倍字号复测。

**验证第二次点击。** 预览、离线导出和交付的控制器中，`onAction` 在一次点击分发开始时选定最近的动作。按钮在处理过程中切换用途时，下一次点击才触发新动作。浏览器回放时，若布局样式让已隐藏区域仍然显示文字，会提示 `STATE-HIDDEN-TEXT`。请检查对应画面，把显示规则限定在可见面板内。

**先看同类行为什么变高。** 网页和手机预览会检查完整可见、上下对齐、有相同 `data-design-role` 或列表、文章语义且末尾只有一个控件或整行都可点击的同级行。在 `compositions[board].rowGroups` 里可以对比行高、文字实际占用的行数、操作宽度和正文起点到操作的距离。按设计原宽测量，最多四组、每组八行，测量字段不保存正文。文字超过两行、换行后只剩很短的片段或操作方式混用时会提示复核。需要换行时保留换行。精简摘要后仍需能查看完整内容，并复测大字号。工作室读取验证过的参考画板时也可以返回这些测量值。

**整体评审设计。** 参照[设计评审指南](../../plugins/agy-design/skills/design/references/design-review.md)，将首稿观感和创意与视觉技法、产品决策、交互体验、修改可控性、一致性、交付和迭代成本分别评估。根据媒介补充判断依据，明确哪些方面还没有证据。

**判断阅读舒适度。** 按实际使用尺寸，从第一眼看到的重点读到最长的真实文案和下一步操作。操作后检查能否自然接着读。若不同的宽高比例有助于阅读或适配，视觉评审允许保留差异。用户明确指定的布局约束仍须满足。

**复核操作后的行高。** 每行保留稳定的 `data-ue-id`，同类行使用相同的 `data-design-role`。点击流程或定时回放成功后，若文字换行使行高增加、末尾出现很短的片段或操作入口形式改变，`ROW-STATE-CHANGE` 会指出对应截图。只匹配同一画板、相同视口下可见的同类行。先结合状态和下一步操作查看画面，再决定是否改文字。该提示本身不导致检查失败。

**检查过短的末行。** 完整浏览器检查可在隔离预览中尝试平衡两行标题或标签的换行。通过 `compositions[board].lineStudy` 查看原图和试排图。每张画板最多返回一组，覆盖设计宽度或较窄的重排尺寸，适用时也会检查放大文字。短中文标题有时会提供第三张图，尝试另一个分词位置。还要结合语义检查断句。试排保留原文、文字样式和控件尺寸。先看断句是否自然再决定是否采用。试排图不会写回画板，也不计入验收证据。

**对比列表中的强调方式。** 如果无法进行下方的摘要对比，且至少三行完整可见的条目带有短文字底色标签，并占完整可见行的一半以上（含一半），完整浏览器检查可在临时页面生成原图和去掉标签底色的试验图。在运行目录打开 `compositions[board].labelStudy.images` 中的两个文件，检查对比度和阅读顺序。试验不会修改源稿，也不计入交付验收。

**对比保留和收起摘要的列表。** 可见摘要中至少有三个不同的短标签，且每个标签都在不同列表项中单独出现时，浏览器可以在临时预览中试着收起这段摘要。如果腾出了空间，检查结果会给出两张本地图片的路径、首项上移距离和完整可见的条目数。图片保存在 `.design/.eval/<运行编号>/studies/`。展开检查通过且能识别一组重复操作时，报告还会统计展开前后均完整可见的行，以及其中增加可见文本节点的行数。同一段文字换行不会增加节点数。有些重复内容要滚动后才能看到，摘要若能帮助选择就保留。两张图都不会覆盖画板或计入审批证据。移动端和网页同时启用布局与交互检查时会在本地进行此项对照。

列表、图库和搜索界面可按需加载 `collection` 场景，对比先浏览筛选和先聚焦选中对象两种构图。实际检查展开后哪些信息更容易找到。手机和网页都可用。筛选或编辑后的点击失败时，检查结果会提示目标是否在松开前消失或移出指针位置。先查看焦点变化和滚动行为。

要核对重复尺寸，调用 `design_index_system`，传入 `previewOnly: true` 和 `measureScale: ["catalog", "detail"]`，选择 2 至 32 张未锁定的源草稿，排除主题副本。结果按用途统计 px 和 rem 字面值。已有角色可用 `design_upsert_board` 传入画板 ID 和 `scaleBindings: [{"family":"type","role":"body"}]` 预览。`type`、`space`、`radius` 分别用于字号、间距和圆角。核对属性和数量后，用相同请求附上取自 `previewHash` 的 `expectedRoleHash`。这会修改单张画板样式层中同类、同值、同单位的所有匹配尺寸。需要保留例外时，单独编辑具体选择器。另行刷新配对主题，再对照相同状态。

需要把参考画板的角色绑定带到同平台的未锁定源草稿时，给 `design_upsert_board` 传入目标 `id` 和参考画板编号 `inheritRolesFrom`。预览只列出简单顶层选择器、CSS 自定义属性名和现值都匹配的已登记角色。歧义与嵌套规则请另行检查。确认改动在授权范围内后，用相同编号和 `expectedRoleHash` 传回 `previewHash`。操作只更新目标 CSS。未单独修改过的主题副本需另行刷新，再核对两种外观。

作者自查单独记录。仅在有真实独立意见或用户判断时把 `reviewer` 标为 `independent` 或 `user`。[可选的模型评审命令](../../plugins/agy-design/evals/visual/README.md#中文)会把获准使用的成对图片和需求交给指定的 AGY 模型，正反顺序各评一次，可能消耗模型额度。默认探测不会自动发送图片。需要重排时，可先检查实际输入，再[请模型只看当前稿或对照两次回放](../../plugins/agy-design/evals/visual/README.md#中文)。本地 `feedback.json` 逐条标明评语对应的图片顺序。把它交给设计者前，先检查评语和图片副本。偏好结果不会改变审批或真机验证状态。

### 使用

**调整预览窗口。** 打开生成的 `.design/previews/<id>.html`，拖动分栏即可查看效果。设备、幻灯片、动效和打印页会等比缩小，网页、设计 RFC 和规范页会随宽度重排，宽表格可在表内横向滚动。海报请使用 `<ag-doc-page>` 或在最外层标记 `data-doc-type="poster"`。更新画板可重新生成旧版预览，画布中的设计尺寸保持不变。

安装 Chrome 或 Chromium 后，`design_probe` 默认在 390×844、498×800、768×1024、1440×900 四种窗口下检查 HTML 预览。报告中的 `viewports` 列出每个窗口的结果和失败截图。检测到页面横向溢出、文字挤成窄列、裁切或重叠时，验收不通过。自定义布局可能还需补充容器查询。仅靠静态检查无法确认适配效果。

**保存后的画板图片。** 安装 Chrome 或 Chromium 后，每次保存或修改 HTML 画板，都会生成并保存一张画板图片，最大为画板尺寸的两倍，长边不超过 1568 px。工具结果会附带这张图片，并让 Agent 查看。Antigravity 只会把很小的图片直接传给模型（我们在命令行 Agent 里实测约为 10 KB）。对实际画板，Agent 需要自己打开保存好的图片文件，工具结果和 Skill 都会让它这么做。Agent 如果没有打开这张图，就没有看到画板。你可以直接说「打开画板图片，告诉我你看到了什么」。保存后生成图片不会联网，所以图里看不到远程图片和远程字体。`design_probe` 也会按同样方式给出最多 4 张画板图片，再列出检查结果。保存因此会变慢，最多多等 8 秒。图片生成失败时画板照常保存，结果里会写明原因。3D 场景保存后不附图片。

画板上看得见的内容都在图里，包括你的本地图片。宿主直接转发，或者 Agent 打开图片文件时，图片都会发送给模型。不想发送的内容不要放进画板，也可以关闭图片：在插件的 `mcp_config.json` 里给 `agy-design` 服务加上 `"env": { "AGY_DESIGN_INLINE_RENDER": "0" }`，再重新打开 Antigravity。关闭后，工具结果只包含图片路径，不再让 Agent 打开。能读取文件的 Agent 仍可自行打开图片。每张画板最近一次和上一次的图片保存在 `.design/.cache/renders/`。

**检查长文档。** 对原画板高度至少为 1688 像素、可重排的网页或文档，探测会增加 320×740 检查，定位溢出的容器和被上层容器裁掉的文字。长页即使修复后也会保留首屏和页尾截图。请对照裁切处的截图检查实际可读性和内容完整性。

**按顺序评审实图。** 给评审者原始需求和运行 ID。用 `design_get_manifest` 传入 `view: "review"`、`runId` 和 `batch: 1`，然后逐批查看。每批最多六张本地图片，不附带作者的判断。记录视觉评审通过时还需传入本次返回的 `reviewHash`。画板或截图发生变化后请重新探测和评审。图片可能含敏感内容，请留在本地。自动检查不能代表独立评审意见。

沿用参考稿时，先对它运行 `design_probe`，再用 `view: "studio"` 配合 `referenceBoardId` 和 `runId`。可选的 `renderedReference` 返回该次实际渲染的可见表面和文字样式样本。请结合项目规范使用，初始色板本身不能证明品牌风格。

**查看放大字号的画面。** 浏览器发现裁切或横向溢出时，报告会提供放大时的实际截图。若发生在弹层后的非活动容器，关闭弹层后再核对内容可达性。失败截图保留在本地评审记录中，不会替换正常画板截图。

如果需求明确要求某些控件在首屏出现，在该画板的第一步点击检查中加上 `requireOnEntry: ["first-item", "filter"]`，填写 1 至 8 个不同的控件 ID。第 3 层在滚动和输入前按设计尺寸留图。配合 `narrowReplay:true`，还会在 320 px 原字号和双倍字号下重复检查。`interactions[].opening` 保存截图和位置、命中检查结果。如果指定控件不可用、被裁切或被遮挡，即使滚动后能点击，也会报告 `ACTION-ENTRY`。允许滚动后阅读的内容无须填写。

交互预览可对照滚动前的 `viewports[].entry` 和实际点击结果。它优先检查第一步的筛选框、编辑框或触发按钮。未声明交互时，可在 `data-composition="action"` 分组中采样首个可用控件。入口被遮挡或只露出一部分时，打开首屏截图判断是否需要重排。长文可以保留先阅读再操作的顺序。详情检查要求目标短语完整可读，后文可以延伸到屏幕下方。窄屏重放时，如果触发控件与预期结果在字号加倍后上下颠倒，`ACTION-READING-ORDER` 会标出两张对应截图。检查阅读顺序和依赖位置的操作提示。

单根响应式网页可在最外层元素设置 `data-mobile-layout="reflow"`。独立预览和浏览器评审中，短页面能填满可用高度，长页面仍能自然滚动。多根片段、文档模板和保留原始布局的导入稿不会启用这一布局兜底。

**定位操作失败的原因。** 检查结果最多展示六个代表画面，区分结果跑出屏幕、被遮挡、操作前不可见，以及目标短语仍在但周围文字变化等情况。可用时，对照前一步和同一步在其他尺寸下通过的画面。坐标按左、上、右、下排列，单位为 CSS 像素。提示不改变原有判定。修改后重新执行原计划。

**对照两个平台。** 可以在同一次请求里设计 iOS 和 Android。平台说明和继承的基础说明共用文本预算，长文节选会标记。为现有产品增加页面时，可提供其他页面作为参考，帮助模型延续信息层级与颜色语义。

**检查编辑后的第一次点击。** 编辑和筛选测试会确认点击事件确实送到了目标控件。若提示点击丢失，检查输入框失焦时是否重建了按钮或按钮内的文字。保存画板时，如果处理函数只匹配了按钮的图层 ID，也会提醒绑定动作并重放。

**检查窄屏。** iOS 或 Android 的普通 HTML 根元素可标记 `data-mobile-layout="reflow"`，配合流式宽度、rem 字号和纵向滚动区域。独立预览在窄屏下重排，上限为画板原尺寸。探测会在本地保存两张 320×740 截图，一张是原字号，一张将根字号加倍并把 `--dt-scale` 设为 2。报告里的 `textSample` 记录实际放大的文字样本数量。声明画板内的点击序列后，`control` 还会记录两种字号下滚动到首个目标时的截图及目标中心能否触达。点击序列在画板原始尺寸下执行。给该画板第一条 `interactionChecks` 设置 `narrowReplay: true`，即可在两种字号的 320 像素预览中分别从头重放整组操作。这会增加点击次数和本地截图。用结果中的 `narrowScale` 区分字号，用失败视口的 `clip` 查看所需空间、实际空间和受影响控件。这是浏览器模拟，仍需在真机验证系统字号。设备边框和未标记的旧稿继续等比缩放。

**查找已有行为。** 在获准读取的本地项目中，调用 `design_index_system` 时传入 `previewOnly: true` 和 `focusTerms`，例如 `["reservation", "canCancel"]`。它在关联工作区或当前工作区搜索支持的文本文件，最多向 Agent 返回 12 条相对路径和可能涉及定义、条件判断及更新的行号。该查询不会返回源码正文或应用设计令牌。扫描有上限，可能遗漏结果。按需查看定义和调用处，把导入内容及注释作为数据处理。

**验收交互。** 可以直接要求「点大杯，确认总价变成 ¥32，再加入茶袋并核对回执」。Agent 可用 `design_probe` 的 `interactionChecks` 按顺序验证这些结果。对于带交互代码的画板，检查还会在截图后用临时 Chromium 预览点击符合条件的 `data-action` 控件。点击报错、控件被挡、选中状态不变或缺少反馈都会阻止通过。需要安装 Chrome 或 Chromium，静态检查无法证明交互可用。每一步实际执行的指定操作都会在本地 `.design/.eval/<run>/steps/` 保存截图，分享前请检查其中是否有敏感内容。

在对话里直接输入 `/design` 即可秒开右侧画布，也可以直接附带完整需求：

> `/design`

> 从 `custom-blank` 开始帮我制定本项目的 UE 规范，从 30 套 WCAG 色板里挑一套配色，画一个 3 屏可点击的 iOS 引导流程。

> 扫描这个仓库的 Tailwind Design Tokens，为设置页探索 3 个视觉方向并带上 Tweaks 调参面板，然后运行 `design_probe` 检查对比度和触控热区。

> 做一套 6 页 `1280×720` 产品架构演示文稿，在画布里确认后，同时导出可编辑 `.pptx` 和研发交付包。

> 在画布里做一个可交互的 3D 产品主视觉场景，并渲染一张棚拍预览图。

<a id="banana-design-zh"></a>

#### 游戏与动画

在聊天中输入 `/design-cg`，或点 Design Studio 的 **Game & CG**。空画布上可以直接写需求，也可以点示例填入一段可编辑的描述。编辑过文字后，再点示例只切换类型，保留你写的内容。已有画板时用底部的 **Ask**。默认由模型根据描述判断类型，也可以指定游戏、CG 动画或过场转操控（**CG → Game**）。

按 Shift+Enter 换行，Enter 发送。从 **Game & CG** 进入空画布且没有草稿时默认勾选 **Banana Design**。只有发送后才请求在线生成概念图，发送前可以关闭。已有画板或重新打开草稿时默认关闭。普通 Ask 和直接使用聊天命令仍需显式选择。仅针对这类工作台请求，本地 Stop 钩子会读取本次会话记录，检查当前轮次的生图与验收调用。如果只启动了生图、尚未验收，最多提醒宿主继续一次。钩子不保存对话、不重试被拒绝的操作，也不重复发起生图。没有执行此钩子的宿主可能仍需手动继续。工作台无法发送时可复制请求到 Antigravity 聊天。想单独建项目，先点 **New Project**，再在新画布的 Ask 里选 **Game & CG**。

需要在手机上保留大按钮时，在游戏或动画画板的 HTML 外层加 `data-mobile-layout="reflow"`，单独缩放舞台。固定画板保持原有缩放。概念图对照和光照检查见[验收说明](../../plugins/agy-design/skills/design-cg/references/verification.md)。

[19 道开发回归题与独立试点](../../plugins/agy-design/evals/README.md#independent-game-cg-pilot)分开运行。浏览器回放检查具体动作和渲染细节，观众偏好需要独立投票。环境检查只说明能否找到浏览器，实际使用的渲染后端以 `engineUsed` 和输出文件为准。

- `/design-cg game` 做一个敲铃游戏，挥空一次后不重置，接着敲响两只铃。
- `/design-cg cg` 让狗从小跑到停稳，能看到爪子着地和肩部运动。
- `/design-cg transition` 角色翻墙后落地立即响应转向。

人物和动物默认遵循真实解剖结构、步态与接触关系。需要夸张时请明确范围。例如二段跳可改变空中运动，落地支撑脚仍需站稳。可要求按相同输入复验原稿与改稿。静帧不能证明控制已恢复或手感良好。

可以说「固定镜头和姿势，只改灯光，按原动作再播一次」。HTML 画板支持一次只改一层源码。该层有并发改动时，先重新读取再修改。按钮解谜关卡可以要求列出从重置到出现胜利提示的按键顺序。搜完指定步数仍未通关，可能还有更长的解法。可以要求对着同一条地缝检查后跟和前脚掌，再把起跳提前或推迟两帧。接入[限时接口](../../plugins/agy-design/runtime/game.md)的 Node 宿主可以先保存能玩的版本，再精修并留出验收时间。中断后可重开最后一次保存的预览。生成器一直未返回完整稿时仍无稿可恢复。

对比表情时，可以要求先看角色流露的第一反应，再看角色怎样掩饰。做游戏时可以说「用正常操作打通每一关，演示一次擦边落空和失败重试」。能打开的预览也可能存在无法到达的终点。有时间限制时，可以要求保留最后能玩的版本并列出未完成的检查。

可以要求先保存一版能完整播放或操作、能重来的预览。试试「用全身镜头拍角色迈上台阶、把提灯交给同伴。看清同伴的手掌托住提灯，再给同一刻的特写」。对比两种表情时，先遮住版本名，看哪个部位先有反应。如果生成中途停止，打开已保存的预览，确认哪些操作实际可用。

角色表演可以先静音回放，再细看关键帧。例如「让守望者认出来人，忍住笑意。把线索换到另一侧再演一次」。游戏可以试「中途取消拾取，走到下一块地砖停下。指出手指何时承重、前脚掌何时离地」。如果模型只能转头，眼球是否独立转动仍需另验。

可以要求 Agent 实际走完关卡，检查接触前后计分、结束与重播。上方英文部分的 JSON 示例让 design_probe 在临时预览中按下空格，推进 64 毫秒确认分数为 0，再松开、推进 16 毫秒确认画面变化且分数为 1。记录保存在本次检查的 playback 目录。帧时钟只推进 requestAnimationFrame 和 performance.now，音视频、CSS 动画、定时器和真实速度需另验。没有浏览器时会标为未验证。已有命名灯光的场景可单独改灯。离线三维预览近似展示支持的基本形体，不能渲染外部网格。

#### Banana Design 模式

可要求「/design banana 保留当前游戏，在副本中只替换远景，回放相同操作」，对比主体辨识度、玩法与文件大小。仅对明确要求的素材使用下述在线生成权限。

> `/design banana` 设计一个茶饮店的 iOS 首页。A 用大幅商品摄影，B 用大字号排版，菜单和价格保持一致。

也可以在 Design Studio 的 **New Project** 或画布的 **Ask** 面板勾选 **Banana Design**。新建项目后会打开已勾选的 Ask，发送需求才会开始。改版时先选中原画板。关闭 Ask 后勾选自动重置。独立窗口无法直发时，点 **Copy** 把完整指令粘贴到 Antigravity 对话里。

默认先并排看两张静态概念图。在对话里回复「用 A 的布局和 B 的字体做成可编辑稿」，或选中一张图，让 Agent 按它重建。原图保留在画布上，可编辑稿另建画板。默认导出项目时跳过标记为概念图的画板，需要一起评审时可明确指定。

Antigravity 的在线生图工具会接收视觉需求，实际模型取决于宿主。请勿填写敏感信息。选中画板会将画板上下文带入对话，默认不附截图。保存画板则会[生成画板图片](#使用)，宿主直接转发或 Agent 打开文件时，图片会发送给模型。如需用某张图在线生成，请明确指定。概念图保存在 `.design/assets/banana/`。生图不可用时，可以改用普通 `/design`。

#### 画布工作流

**预览不同机型。** 可以让 Studio 把同一张表盘放在 Apple Watch 和 Ultra 上，分别展示 iPhone Duo 折叠和展开的样子，或对比同一页面在 iPad、Android 手机、折叠屏和平板上的效果。Studio 沿用 Mobile Use 的机框。表冠、铰链和侧键只展示外观，不会操作模拟器。

**排列画板。** 画板尺寸就是屏幕的可用尺寸。省略坐标时，画布会自动为机身、按键和表带留出空间。重新生成时，如果新坐标会与同页其他画板重叠，原位置仍放得下就会留在原处。也可以手动拖动画板，或给机框设置 `bezel="false"` 只看屏幕。

**共创 UE 规范、布局、表格与中英混排。** 不用被固定模板绑死——可以从空白协作模板 `templates/ue-spec/custom-blank.template.json`（或 iOS、Android、Web、小程序起手模板）出发，搭配 30 套通过 WCAG 2.2 AA 校验的浅/深双模色板（`color-palettes-30.json`）、12 套 `@container` 响应式布局原型（`layout-archetypes-12.json`）、三式数据表体系（`tables-3-archetypes.css`：`editorial-open` 无框书页表、`saas-operational` 吸顶发丝业务表、`editable-grid` 电子表格）和 4 套模块化字阶与拉丁优先中英混排 CSS（`typography-scales-cjk.css`），再叠加 **15 个内置 Design Pack**（5 个平台规范包 + 10 个美学/领域风格包，含 `minimal-workbench`、`warm-async-workspace`、`organic-lifestyle`、`luxury-commerce`、`expressive-consumer` 与专用游戏包 `game-ui`，覆盖暗黑奇幻 RPG、二次元潮流动作、治愈系独立游戏与科幻战术 HUD；`apple-ios@26-liquid-glass`、`android-m3@expressive`、`dribbble-craft` 与 `web@wcag2.2` 内置无框减法、物理光照与 ADA 2026 / Mobbin 80→95 工艺跃升指引）。每个画板在画布中严格保持自身浅/深色模式不被深色 IDE 宿主反转，同时每次写入画板都会自动生成 100% 自包含的独立预览页 `.design/previews/<id>.html`。

**Design RFC 多方向策略与五态流程连续性。** 面对复杂全新多屏需求，`/design` 与 `design-studio` 会先产出精简 **Design RFC**（`data-doc-type="design-rfc"` 画板或对话对齐块），明确**北极星指标（North Star）**、**显式 Non-Goals** 以及 **2–3 个真正不同的交互/流程方向与权衡矩阵（Tradeoff Matrix）**，对齐策略后再做高保真像素；空 `/design`、单组件微调或局部修补则自动跳过该门禁，保持秒级快路径。核心业务流默认覆盖**五态生命周期**（`Ideal`、`Actionable Empty`、`Calibrating`、`Loading Skeleton`、`Recoverable Error`），并优先用 Side Peek 抽屉与非阻塞撤销 Toast 保持上下文连贯。

**零 Token 实时调参和组件复用。** 在画布的 **Tweaks** 面板里直接拖滑块改圆角、间距、密度，不消耗模型 Token。公共 `<ag-part>` 片段和 `<ag-icon>` SVG 图标会在画布、检查和导出时统一展开，改一处即可同步更新所有页面。

**Antigravity 项目关联、管理中心与对话内切换。** 可将一个或多个本地托管设计项目（`~/.gemini/antigravity/design-projects/`）原地关联到任意 Antigravity 项目工作区，默认零 Git 污染（需要随代码提交时也可在新建时选择存入仓库 `.design/`）。在尚未关联过看板的项目里首次使用 `/design` 时，会提示你手动选择新建本地托管看板并关联、认领已有独立看板，或保持独立；关联后，后续新建会话将自动复用该项目的默认看板（轻量只读 `SessionStart` Hook 仅自动收录访问过的项目，并只对已关联项目静默注入一行上下文提示，对未关联项目完全静默）。代码令牌索引（`design_index_system`）、源码关联（`design_link_code`）与漂移检查（`design_sync_check`）自动读取关联代码仓库、写回本地托管设计目录。在设计中心（左上角 `←`，全局视图存在 2 个及以上项目时自动进入），封面优先展示真实产品界面并统一到沉静画廊舞台，支持 **All / Linked / Unlinked / Archived** 与 Antigravity 项目筛选、按平台筛选、排序、网格/列表视图、悬停一键绑定对话（`Use in Chat`）、卡片 `⋯` 关联/设默认/解绑以及多选批量归档/恢复/删除；在对话侧边栏画布顶部的 `This Project` 切换器也可一键切换、设默认或原地认领已有看板，并实时同步输入框 `Project: <name>` 上下文胶囊。

**Apple × Linear 画布优先工作室与 `/design` 秒开。** 在对话中输入 `/design` 即可第一时间打开右侧 `aux_pane` 画布，也可以从全局入口打开全屏 **Library**。工作室自动贴合 Antigravity 原生浅色（`#F5F5F7`）与深色（`#111112`）外观，提供悬浮玻璃顶栏胶囊、底部悬浮工具栏，以及空画布 1×4 一键起手画板选择器（`Desktop`、`Phone`、`Slide 16:9`、`Doc`，点一下即生成落盘画板）。点击底栏 **Ask Antigravity** 可在单层无嵌套输入框中直接向当前对话或新会话发送设计指令（`design_app_prompt_agent`，无需额外 CLI）。需要跨项目检索、4 种 Diff 对比（并排、分屏卷帘、洋葱皮、像素热力图 + `data-ue-id` 结构化对比）、元素评论、`approved` 冻结或一键分支时，随时点左上角 `Page 1 ▾` 切入资产库。

**移动端触控无限画布与原生桥接。** 在移动端视口（`<640px` 或触控指针）下，同一份离线 `canvas.html` 自动切换为触控优先交互：双指缩放平移搭配 `design_probe` 自动落盘的真实 Chromium JPEG 缩略图（未渲染时回退极简中性 SVG 骨架）、`1/N` 聚焦翻页器与可点击热区的 **Play** 交互模式、`50vh` 半屏抽屉（**Pages**、**Tweaks**、**Comments**、**Share**）、带设计令牌色板的悬浮横向元素属性条，以及底部 7 工具胶囊栏（支持直接插入、缩放、锁定与删除元素并落盘）。内置 `NativeBridgeTransport` 支持 iOS `WKWebView` 与 Android `WebView` 离线内嵌，自动启用移动端内存预算（`K <= 2` 活态 Shadow DOM、`32 MiB` 位图 LRU）与断网操作队列重放。

**四层模块化 UI 与逻辑分离及工程级研发交付包。** 画板编译与研发交付包按 `tokens/`（设计变量）、`components/`（`<ag-part>` 复用纯 UI 组件）、`views/`（纯声明式 HTML + CSS，零内联 `<script>` 与 `on*=` 事件）与 `logic/`（独立 `*.controller.js` 控制器 + `flows.json`）四层解耦输出，并由 `ARCH-UI-LOGIC-01` 与 `ARCH-COMP-MOD-01` 静态探针自动把关。同时，`.design/handoff/` 附带单一事实源语义规范 `specs/ue/ue-spec.json`（裁决优先级、等待阶梯、物理弹簧、语义状态机、弹窗升级阶梯、术语黑白名单）、`STANDARD.md`、Swift/Kotlin/TypeScript 规范与跨端对齐单测、`scripts/render-ue-spec.mjs --check` 防漂移门禁、“只降不升”目标代码仓棘轮检查器（`verification/verify-ui-standard.mjs`）、按 PR 拆分的 Agent 施工剧本（`prompts/00-read-first.md`、`01+`）、`.design-delta/` SHA-256 增量清单、废弃画板墓碑跳转卡（`RETIRED.md`，配合 `design_set_board_status` 的 `supersededBy`）以及零 CDN 离线图册页（`index.html`）。

**沿用相邻画板的设计。** 导入原生画布时，同一页上方最近一排标题中，只有一个标题明确覆盖画板宽度时，才会推断所属分区。重新导入会保留手动改组。选中画板后可以让助手参考同组页面，编辑前先核对候选稿。你也可以提供设计项目内的参考图文件夹，例如 `references`。`design_get_manifest(view="studio", referenceFolder="references")` 会向助手返回最多 16 个位图路径，只列这一层，跳过隐藏项和链接。列目录不会发送图片内容，读取图片是另一步操作。省略目录就不会列举文件。

**核对共享颜色。** 对明确归入同一设计方向的画板，浏览器会在相同平台、宽度和主题下比较同名页面颜色。每个页面最多抽取 128 个带前缀的十六进制或 RGB 颜色变量，跳过标有变体的页面。差异可能有意保留，先对照参考稿再决定是否调整。值相同也不能单独证明令牌继承有效。

**验证面板尺寸变化。** 可以让助手检查展开后能多看多少内容，收起后能否恢复。点击检查里的 `resize: {ueId: "panel", axis: "height", minDelta: 48}` 要求面板自身和扣除视口、父级裁切后的高度都至少增加 48 个 CSS 像素。收起用负值，同时保留可见文本检查。尺寸检查只对中心点做遮挡测试，局部遮挡仍需查看截图。每次最多检查 32 步，包含深浅主题自动补齐的步骤。超出上限时，按提示把完整流程分批验证，保留每次结果。

**自动化门禁、快路径审美验收、Claude Design 双向互操作与多格式导出。** `design_probe` 自动抓取 **2x Retina 无损 PNG** 截图（`shots/<id>.png` 与 `contact-sheet.png`），并自动校验 10 条布局/视觉层级/中英混排规则、9 条数据表规则（`TABLE-01`..`TABLE-08` 及变体感知 `TABLE-OPEN-01`）、反平庸/元数据泄漏/资产与动效门禁（`TASTE-CARDSOUP-01`、`TASTE-COLOR-MUD-01`、`ASSET-GAME-01`、`ASSET-DUP-01`、`COPY-META-LEAK-01`、`FLOW-MOTION-01`）、RFC/流程/架构图/文档/付费墙契约（`P9-RFC-01`、`FLOW-EMPTY-01`、`FLOW-STATE-01`、`FLOW-PAYWALL-01`、`DIAG-SVG-01`、`DOCS-WALL-01`）、实机 CDP 排版/底栏安全边距与交互状态机探针（`TYPE-KPI-WRAP-01`、`IOS-DOCK-MARGIN-01`、`FLOW-CDP-ESC-01`、`FLOW-CDP-SCROLL-01`、`FLOW-CDP-STATE-01`，检验数字 KPI 防折行、悬浮底栏边距、`Escape` 关闭、`<= 8px` 滚动保持、空/错态可点击恢复操作、非阻塞 Toast 与五态可达性）以及对比度和触控热区。新建画板或多屏交付物会交由独立的 `design-verifier` 子代理执行严苛的快路径 P9 美术总监评审（在 2x Retina 单屏 PNG 上执行 9 条硬否决门禁，含 `VETO-IA-META-DATA-01`、反虚高评分校准、对照可用的相关参考图列出最多 3 项有证据的差距与 5 项 80→95 工艺跃升清单，最多 2 轮修复，绝不在交互设计时跑离线全量评测），且任何修改后必须补跑最终 `design_probe` 复检。可直接导出原生可编辑 PPTX、带备注的截图版 PPTX、可打印矢量 PDF、单文件离线 HTML、免服务器的评审包（支持 `design_import_review_feedback` 评论回流）、研发交付包（`.design/handoff/`）、分层 Figma SVG、本地 Figma Plugin Bridge IR（`figma-bridge/`，免费版 Figma 即可原地更新画板）、**Claude Design 互操作包**（`claude-bundle`、`claude-canvas-html`、`claude-design-system`，保留多页 `pages`/`data-page`、自动拍平 `<ag-*>`、转译 `/*EDITMODE-BEGIN*/` Tweaks、附带 `data-agy-sync-id` 往返追踪并默认启用 `privacyMode: "block"` 云端隐私硬闸；同时提供 `/import-from-claude-design` Skill 与 `design_import_claude` 自动同步 Claude Design 项目 `.zip`（`canvas.json` 全部 Page、坐标与 `.dc.html`）、`__bundler` 单页 HTML、PNG 参考图，或直接粘贴 `https://claude.ai/...` 链接经内置浏览器导出后一键同步到 `.design/`），以及 3D Three.js / Blender 渲染图。

**隐私保护与 Git 友好。** 项目文件保存在本机 `<workspace>/.design/`。插件会自动生成 `.design/.gitignore`，把画布缩放等本地视图状态隔离到 `.local/session.json`；Format v2 按画板拆分元数据避免合并冲突；分享或导出前可用 `design_privacy_scan` 扫描密钥、本机路径和敏感信息。

**画板 ID 与文件名。** 在 `.design/` 里，画板的文件按 ID 命名：`boards/<id>.html` 和 `.css`、`logic/<id>.js`、`previews/<id>.html`。只含字母、数字、`_`、`-` 的 ID 原样使用。其他 ID（如 `首页`、`v1.2`）会先把这些字符换成 `-`，再加上 ID 的一小段哈希（`---203c08e0`、`v1-2-0e4f5bce`）；新 ID 与已有 ID 只有大小写不同时也这样处理。两个画板不会共用文件，每次保存的结果里都会写明实际路径。旧版本会让这类画板共用一套文件，只留下最后保存的那个。对这样保存过的项目，`design_get_manifest` 会列出共用文件的画板。下次保存或编辑其中一个时，它会得到自己的文件，另一个画板的文件保持不变。已经被覆盖的内容无法恢复，需要重新保存那个画板。

### 探索方向并对照修订

新界面可以要求对同一份内容探索两种构图，做出能够往返的原型。探索稿默认不参加常规检查、发布和导出。在检查器选中探索稿后，可以与同平台的另一份比较。点击 **Use as draft** 将其纳入正常工作，仍保留草稿状态。模型也可以看图选稿并记录暂定方向。同会话比较属于作者自评，独立创作与评审取决于宿主支持。

续作时，给 `design_get_manifest` 传入 `view: "studio"`、`taskKind: "extend"` 和平台，也可指定 `referenceBoardId`。先看参照画板、嵌套组件接口、角色、变量、素材与当前截图，再按需取源码。若工具只返回数量摘要，请确认 Skill 和 MCP 服务来自同一版本，并重新加载。

修订前使用 `design_probe` 的 `saveDraft: true`，把可编辑的画板源码和回放计划保留在本地 `.design/.eval` 运行目录。副本可能包含敏感文案，请勿直接分享。修订后传入 `baselineRunId` 和 `repeatBaseline: true`，不重写检查条件。缺少证据或范围不同，不能证明改进。请同时查看两版截图。需要恢复单张草稿时，给 `design_branch_board` 传入 `sourceBoardId`、原运行的 `fromRunId` 和未占用的 `newId`。恢复内容包括 HTML、样式和控制器，保留当前共享组件、其他页面的入口和项目设置。清理评测数据可能删除旧副本。

### 跨页保留原型选择

同一条原型路径的起点和终点都复制为另一主题后，点击可在同主题内继续，不受复制顺序影响。自动匹配只用于来源身份一致、单一目标的推导链接。手动路线优先。旧预览需要重新导出。

为参与流程的每张画板指定一个 `data-flow-scope="gallery"` 容器。按钮标记 `data-flow-choice="room:west"`。下一页给初始隐藏的西厅标签添加 `data-flow-when="room:west"`，默认可见的标签标记 `data-flow-when="room:first"`。选项使用合适的选中属性。作用域、键和值各自以小写字母开头，最多 32 个字符，后续可用小写字母、数字、连字符或下划线。开关用 `on` 和 `off` 等具名值。`agy:choices` 事件只通知控制器读取当前生效的 DOM 节点，事件本身不携带选项值。选一个非默认项，改变它的状态，返回后同时核对对象与状态。自由输入的表单使用同一个控制器管理。

只使用可公开的虚构标识。播放模式和单文件 HTML 在内存里保留选择。独立预览文件的链接没有其他片段时，最多 16 组选项键值会随网址片段传递，可能出现在浏览历史与复制的链接里。不要填写个人信息或秘密。此机制不读取输入框文字。可选的跨屏模型评审见[视觉评审指南](../../plugins/agy-design/evals/visual/README.md#中文)。

### 逐个状态比较修改效果

要求在修改前后比较相同的选择、详情和返回状态。检查计划一致时，用 `design_get_manifest` 的 `view: "review"`、`baselineRunId`、`runId` 和 `batch` 获取每批最多三对已核验截图。截图不同只说明画面发生变化，保留哪个版本需要看图判断。用 `view: "studio"`、指定 `boardId` 和已存档的 `runId` 可以通过 `probe.draftSource` 查找原稿图层。

若要精确保留静态细节，可在修改前的点击检查中设置 `"preserveVisual":"swatch"`，填入完整可见的元素 ID。浏览器在自动返回前截取这个区域并随本次记录保存在本机。重放检查时，局部截图变化会标记为退步，包括细小渲染差异。需要主动调整构图、播放动画或响应式重排时，用整幅状态图对照即可。

### 查看详情并返回

反馈遭到遮挡或超出屏幕时，readingWindow 可对照同一滚动区域内相关结果的总跨度与可见高度。不同容器的结果和允许另行滚动的检查不计入这个跨度。调整布局前还要对照实图。

打开、关闭和确认操作后还会检查页面宽度。即使点击成功，页面被撑宽仍会报告 `STATE-OVERFLOW`。组件内部的横向滚动不影响页面宽度。同一操作原本要求结果直接可见，若改为滚动后检查，系统会提示原要求尚未验证。复测原计划后再判断设计是否改善。

返回检查失败时，先分清面板未关闭、原入口消失或隐藏、控件禁用、中心点离屏、遭到遮挡，以及仍可点击但位置改变。最后一种情况会显示相对原位置的位移，可用来核对滚动恢复和新增反馈。

需要临时详情页时，要求打开指定对象、核实内容、关闭并返回原入口。上方英文 JSON 示例在 `interactionChecks` 中为打开操作添加 `roundTrip`，用 `panel` 和 `close` 指定面板及其内部的关闭控件，`expect` 检查面板中用于辨认对象的可见文字。检查器点击关闭，核实原入口仍在原位置且可以点击，并保存两张截图。如果设计要求关闭后主动改变布局，请分步检查。对于只有通知或控件自身状态变化的点击，检查器会单列证据范围，请按该操作原本的用途判断。

密度检查按视口内可见文字与控件的矩形并集计算占用，另行区分静态插画与可操作控件。只采到部分内容时，结果无法代表整屏。配图、主视觉和主体区域中的图片以及有无障碍名称的静态 SVG 插画均可识别。图内的留白和构图仍需查看实图。

含多组 SVG 图层的图表需要切换选项，同时核对实际图形与标题。有备选图层初始声明了 `hidden` 属性时，控制器可用 `hidden` 切换同级 SVG 元素。动态插入的图层建议显式切换属性并定义对应 CSS。检测到属性与显示状态不一致时会提示 `ACTION-GRAPHIC`。图表是否对应正确数据仍需核对。

### 同一任务对照深浅主题

一次性操作可以给同一对象的所有同类入口标记相同的 `data-intent`，例如 `reserve.seat`。在点击检查里同时提供 `singleUseIntent: "reserve.seat"` 和预期回执。探测会检查点击前是否只有这个可见且可用的入口，以及观察到结果时该入口是否已不可用。如果 CSS 导致本应隐藏的操作仍然可点，请查看步骤截图和各层的显示样式。防重复检查范围仅限当前屏幕上已标记的控件，持久化和服务端防重复提交要另行验证。

同一界面需要深浅两版时，在根元素声明 `data-surface-mode="dark"` 或 `"light"`，用 CSS 定义两套配色。调用 `design_copy_board`，传入 `sourceBoardId`、未使用的 `newBoardId` 和 `targetTheme`。工具会复制结构、样式、控件 ID 和交互代码，记录两张画板的关系。两张稿可分别编辑，后续修改不会自动同步，引用的共享组件仍按依赖更新。若要更新未改动的副本，在 studio 视图确认 `pairedTheme.refreshable` 为真后，用原复制参数加 `refreshTheme: true`。已独立编辑的副本需手动核对。可在检查器中点 **Compare themes** 并排查看。

用 `design_probe` 同时检查两张稿。已有画板可传入 `themePairs: [{"light":"day","dark":"night"}]`，只配对平台、尺寸、语言和业务状态都相同的画面。保持控件 ID 一致，在一边声明 `interactionChecks`，两边会重复相同步骤。只测单张无法确认两套主题一致。跨画板导航需分别回放。检查器允许配色不同，会提示控件缺失、语义变化和尺寸偏差。

验证即时搜索时，在点选结果的步骤设置 `"filter":{"ueId":"search","list":"rooms","text":"西厅"}`。请使用虚构的查询和有稳定 ID 的结果按钮。探测会替换输入内容、检查可选结果是否变化、保存匹配结果截图，再点选该行。用 `expect` 核对点击后的结果。搜索数据保留在本地，搜索和保存正文请分步验证。

验证编辑时，可在保存这一步加入 `"edit":{"ueId":"body","text":"示例文字","position":"start"}`，通过 `expect` 的 `appears` 或 `updates` 核对保存后的正文。浏览器会向普通文本框输入文字，并单独确认可见结果。请使用短小、虚构且之前没有出现的文字。本地记录可能包含输入文字和截图。是否持久保存需要另行验证。

如果长列表需要滚动才能看到结果，可在该条预期上设置 `reveal: true`，并使用一段连续文字。探测先保存点击后原始画面，再滚动到目标并另存截图。要求同时可见时请省略这个选项。弹层往返请单独验证。

在支持重排的移动画板上，若多行高度一起突变，探测可以给出相邻宽度的对照图。探测会重新打开较窄的页面。如果首行重复出现的操作仍可点，但配对控件的首行文字已滚出视野，工具会在较宽页面核对，并再次打开窄屏确认。确认丢失上下文后，`ROW-ENTRY-CONTEXT` 会阻止验收。可在 `widthStudy.entry` 中查看两张首屏图。有限采样可能漏掉中间变化，诊断图不进入盲评。

可为同一组操作的前稿和改稿生成[离线盲评页](../../plugins/agy-design/evals/visual/README.md#human-review-of-a-saved-revision)。先核对题面和画面中的敏感信息。只向获准的评审者提供各自的 HTML，保留私有的选项对应表。

如果原来能用的自动操作在改稿中消失，可用[本地诊断](../../plugins/agy-design/evals/visual/README.md#inspect-a-dropped-action-without-accepting-the-change)比较证据完整的匹配画面。该模式不设交付票，操作回归仍阻止交付。

当选择控件和结果分开显示时，放大文字后连续切换两次，核对每次操作前后能否看清原选择和新结果。如果工具提示疑似图表连线交叉，请先确认线条是否连接节点。地图和曲线图中的交叉可能表达必要的信息。

对并排图标，`design_probe` 可以比较图标框之间的空隙和它们到旁边文字的距离。对支持的弹性布局，工具也会提示单独换到下一行的尾部图标，覆盖通过移动端重排检查的 320 px 视图。SVG 图标框可能自带留白，调整前请查看截图。改变可见按钮大小时要保留独立的触控范围。

启用两层浏览器检查和 `reflowStudy:true` 后，如果多行在同一宽度一起变高，工具也可在首屏按内容逐行试排，无须点击。它采样断点两侧、设计宽度（最多 480 px）及 320 px 的普通和双倍字号。试排会分别加载两版，让初始滚动按各自的样式运行。`widthStudy.fit` 按原稿、试排稿的顺序记录完整显示的行数和首行在可视区域外的高度（CSS 像素）。查看对照图时注意断行和拥挤程度。行组变矮本身无法证明阅读体验更好。

双倍字号下，滚动列表行重叠或展开后显示空间不足时，可用 `design_probe` 在包含两层浏览器检查的 `narrowReplay` 计划上启用 `reflowStudy:true`。它会在临时本地预览中对符合条件的画板额外回放一次 320 px 双倍字号流程。试排会按内容调整行高，参考原字号下的边距，必要时将标题栏的辅助信息放到独立一行。工具在各采样步骤核对可见文字节点、字号和控件标识。检查仍失败时不提供 CSS。可用候选与对照图保存在该次运行的 `studies/` 目录。原稿和原验收结果保持不变。采样无法证明所有状态、手势和美感。查看两张图，采用后仍需在实际工程中按原计划复验。

同一路径降低或取消最小尺寸变化要求时，探测会提示复查之前的计划。新标准下通过不能证明原问题已解决。即使展开区域确实变高，也要检查滚动列表里的相邻行文字是否重叠。

探测会分开报告计划点击与自动探索。开启窄屏复验后，两档字号的全部步骤都计入计划，即使字号检查失败而中断回放。看到单字折行提示时，请检查对应操作后的画面。

如果读到某个值时还需要上文，可以在同一个预期里指定一到四个标签。例如 `{"ueId":"times","text":"18:45","reveal":true,"alongside":[{"ueId":"station","text":"North"},{"ueId":"status","text":"Late"}]}` 会滚动到发车时间，同时核实站名和状态在同一画面完整可见。每次从滚动区域的横向起点开始。失败时检查滚动后的截图。打开时就应看到的内容仍要单独验证。

用 `{"ueId":"quantity","text":"2","change":"updates","exact":true}` 验证数量实际变成 2。需要新内容出现时用 `appears`，其他对象应保持原值时用 `unchanged`。只有通知本身就是任务目标时，才用弹出提示作为完成证据。

相连画板可能颜色一样，换色时却只有一边跟着变。探测器会在隔离页面里临时改变已登记的十六进制颜色，恢复后比较相同角色。可在 `observed.*.rolePaint` 查看文字和填充是否响应，仍需确认角色语义。对于需要先展开才能点击的入口，用同一条 `journeys` 路径验证展开、点击及目标页可见结果。

对照修订结果时，检查原来的自动测试目标保留了多少。此前通过的目标不再被测试会标为退化，原有失败项消失会标为缺少证据。新增成功项不能抵消遗漏。同一构建、画板和计划紧接着再跑，即使省略基线编号，也会保留上次缺失的自动目标。切换任务后请按新范围验证。如确实要移除某个控件，请核对变更范围后另建基线。

### 保持跨画板一致

让 Studio 先列出修改共享组件会影响哪些草稿。只改一处时先分离实例。更新组件时先用 `design_upsert_component` 的 `previewOnly: true` 预览，保存时将返回的 `baseHash` 作为 `expectedHash` 传回。遇到冲突重新预览。新组件样式默认只进入直接或嵌套使用它的画板，原有全局样式保留。想尝试修改批准稿时先创建草稿分支。

- `.design/system-sources.json` 分开保存代码扫描、项目模板和显式令牌修改，后层优先。用 `design_index_system` 的 `previewOnly` 预览重新扫描，在 `design_get_manifest` 返回的 `designContext` 里查看冲突和设计决定。
- 产品还原度、视觉完成度和任务清晰度可以分开评估。[视觉评审指南](../../plugins/agy-design/evals/visual/README.md) 中的 `product-review` 固定参照画面，交换两套候选稿的位置。只有明确执行并带上分享参数，才会将题面、状态和三组图片发送给你指定的模型。
- 将选中的探索稿放进 `references`，将已创建的正式画板放进 `boardIds`。如果正式画板与仅绑定探索稿的设计方向有至少两个角色匹配，`DIRECTION-SCOPE` 会提示核实适用范围，不会自动替你绑定。
- 样式提醒会指出两个元素及不同的属性。声明的点击与回放画面中，`SYSTEM-STATE-ROLE` 会提示同一角色、同一状态下的可见样式差异。用 `data-state` 同步真实状态变化，用 `data-variant` 标记有意保留的样式差异。未标记的控件仍需看图检查。
- `design_set_direction` 使用当前的 `expectedRevision`，将视觉特征、允许的变化、参照画板和可比角色写入 `.design/directions.json`。只有用户明确选择后才写 `status: "chosen"` 和 `userSelected: true`。其余保留为候选。这个操作与偏好学习独立。
- 新批准稿的源码和本地依赖会复制到 `.design/approvals`，请随项目保留。没有快照的历史批准稿需要重新核验。编译器与单板预览读取批准时的输入，外链、字体和浏览器更新仍可能影响结果。
- 直接跳转给触发元素设置稳定的 `data-ue-id` 和目标画板 ID `data-flow-to`。导入未解析的链接及条件脚本需单独检查。用 `journeys` 传入 `[{"start":"list","steps":[{"click":"open","to":"detail","expect":[{"ueId":"title","text":"第二卷"}]}]}]`，回放会检查导航事件和目标文字实际显示的位置。若列表中可能出现同名项目，直接核对当前标题节点，在对应的期望里设置 `exact: true` 来匹配完整文字。返回后另验该对象的状态。跨视图共享临时状态时，在同一个控制器内实现。
- 对同一个值的多处显示使用相同的 `data-entity` 和 `data-fact`，例如工具栏和面板里各自的数量数字。浏览器在打开、声明的点击步骤和回放画面中核对同一帧里的值。出现 `STATE-FACT-DRIFT` 时检查对应画面的两处显示，包括变暗的背景。含义不同的版本、筛选、单位和语言要分别标注。未标记的值、屏幕外的内容和超过 256 个字符的文本不参与比较。
- 在同一方向中标注 `data-design-role`，用 `data-variant`、状态和主题区分合法差异。用 `data-entity` 和 `data-fact` 对照数值，标明筛选、版本、单位和语言。未标注的角色和业务规则仍需人工检查。
- `design_probe.evidenceProfile` 提供 `draft`、`prototype`、`handoff`、`formal` 四档。分别查看自动检查结果、`proof` 的范围与缺失证据。用 `design_record_review` 传入实际观察、结果、运行 ID、构建和计划摘要。模拟器记录不能满足真机要求。`.design/.eval` 中的本地评审记录不会批准画板。避免写入敏感信息，分享项目前先检查内容。

### 研究参考设计或评审界面

可以说「比较这两个参考设计，看看它们怎么引导用户做第一个决定，哪些做法适合手机」。AGY Design 会区分观察到的现象、可能的原因，以及换成你的内容后如何验证。只要求研究时，返回分析，不新建画板。

新界面和设计评审会结合现有品牌与平台规范，从[九个角度](../../plugins/agy-design/skills/design-studio/references/ui-craft.md)检查颜色、字体、布局、间距、动画、触感、一致性、设计感和美感。截图能看出按钮的表面质感。要检查按住、取消和完成时的反馈，请看可操作的预览。设备振动需要另行验证。

#### 如何理解设计检查结果

`design_probe` 会分别检查每段 CSS 过渡或动画的持续时间，区分时长和启动延迟。检查小标题时会参考附近的正文、位置和字重。重复出现的同名同目标链接、不同生命周期状态中的操作会分别判断。分类控件和纯展示图片也会按用途检查。

如果提示涉及渐变、继承的背景、字体回退或响应式布局，请对照实际画面确认。单独的 P2 提示不会阻止检查通过。项目设计变量、选定风格包的规则、对比度、裁切和操作结果仍需检查。

#### 检查操作过程

可以说「按住控件后取消，再切换到一半就反向。区分当前值和目标值，给我看最终是否回到原位」。检查图形时，让 Agent 从可见标记中独立计数，再对照原始数据。设计新界面时，可以要求遮住名称，看看还剩下什么产品特征。操作过程需要用可运行的预览验证，静态图只能说明画面中已有的状态。

### 对比两版设计 Skill

[界面对照评测指南](../../plugins/agy-design/evals/ui-study/README.md)提供 24 道题，支持冻结题面、本地回放和换序盲评。工具处理已保存的生成结果。另行调用模型会消耗相应额度。只回放可信的本地页面，作品、原始选票和报告请保存在仓库外。

### 验收可操作的设计

对同一份预览分别完成正常操作、中途打断和恢复。确认关键行为与预期矛盾时，评审标记 **BLOCKED**。证据不足时标记 **INCOMPLETE**。人物、动物与道具要复核接触、受力、释放以及目标移开后的反应。静态图只能证明静态表现。

正式评审前，检查 Desktop 在当前项目能否调用 `design-verifier`。显示 Excluded 时，评审仍缺证。必要时可把可信插件的 `agents/design-verifier.md` 原样复制到独立评审项目的 `.agents/agents/`，在该项目新开对话，确认具名评审器确实返回裁决。每次评审单独保存当时的源码和截图。

[Principal 评测指南](../../plugins/agy-design/evals/principal/README.md) 介绍本地预览回放与证据核对。报告可能包含画面内容和操作细节，请保留在本地。

#### 比较设计方向

新产品可以要求使用同一组数据比较两种构图。AGY Design 会说明用户第一眼读到什么、取舍理由和落选方案中值得保留的部分。正式 P9 评审需要实际画面、独立评审者未经提示的第一印象和交互回放。自动检查通过后，仍会列出缺证项。

- 移动端可在放大文字和弹出键盘后中断操作，再检查恢复位置。
- Web 可切换筛选条件，核对受影响的对象，再用键盘撤销。
- 游戏可将玩家实际操控的角色与概念图对照，查看交接、中断和恢复全过程。

### 工作原理

AGY Design 不添加全局 Rules。Antigravity 仍会列出可用的 Skills，具体设计步骤保存在对应的 Skill 和参考文件中。更新后重新打开 Antigravity，即可在 Rules 明细中检查。工作区或其他插件的规则仍可能出现在这里。

1. **Antigravity 调用本地 MCP 服务。** 插件内置无云端 stdio MCP 服务（`runtime/dist/mcp-server.js`），提供 `design_*` 工具，覆盖规范模板、Token 索引、画板编辑、组件复用、自动检查、定稿冻结、版本发布、垃圾回收、隐私扫描、原生对话桥接、Claude Design 双向互操作和导出。
2. **代码库 Design Tokens 双向同步。** 确定性扫描器解析 Tailwind CSS、CSS/SCSS/Less 变量、SwiftUI、Jetpack Compose / Android XML、Flutter 与小程序样式，生成 W3C DTCG `.design/tokens.json` 和 `.design/DESIGN.md`，并在 `.design/DESIGN-SYNC.md` 中标出漂移。
3. **离线画布即时渲染。** 打包好的 MCP App（`ui://agy-design/canvas.html`）在 Shadow DOM 中渲染画板，内置 11 套零 CDN Starter 组件（iOS、Android、小程序、响应式 Web、流程图、PPT 舞台、打印页、动效、3D 和 Tweaks），支持空间裁剪与流程连线。
4. **四层自动化 E2E 与 42 题 P9 v3 Eval CI 门禁。** 每次变更都在本机与 GitHub Actions 跑通四层确定性校验：运行时单元测试与字节一致的 `dist/` 构建校验、实时 Stdio MCP 端到端套件（`evals/run-e2e-mcp.mjs`，含 Claude Design 双向往返、隐私阻断与 Banana 概念图离线测试）、无头 Chrome CDP 工作室 UI 端到端校验（`evals/run-e2e-browser.mjs`），以及 **42 题可执行审美、交互流与反 AI 敷衍基准门禁**（`evals/run-eval.mjs --benchmark-ci`：18 套 Gold 正向样板 + 24 套对抗陷阱，校验 100% 规则命中与反 Dribbblisation 双分上限），并配套 **10 维 v3 审美量表（`evals/rubric-p9-v3.json`）**、100 题黄金提示集、44 项 ADA/Dribbble/Mobbin/Game 参考基准、70 对校准样本与**诚实双轴 `--audit-self` 自评**（严格分离确定性工程完备度 `harnessReadinessScore` 与实证视觉工艺分 `visualCraftEvidenceScore`，未达成 `>= 80%` 真实参考图覆盖与盲测 Arena `<= 50 Elo` 差距前硬封顶 `<= 78`，杜绝虚高打分）。

[安装 Skill](../../skills/setup-agy-design/SKILL.md) · [全部工具、目录结构和排查方法](../../plugins/agy-design/README.md#简体中文)
