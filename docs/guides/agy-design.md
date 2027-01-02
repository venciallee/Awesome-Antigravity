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
- **Blender** (`blender` in `PATH`, or set `BLENDER_PATH`): unlocks procedural `.glb` meshes and Cycles/EEVEE studio renders. Without Blender, 3D scenes fall back automatically to pure Three.js previews inside the canvas.
- **ffmpeg** (`ffmpeg` in `PATH`, or set `FFMPEG_PATH`): unlocks encoding motion-stage frame sequences into MP4/WebM videos.

**Update or uninstall.** For a repository symlink, run `git pull` in the repository and reopen Antigravity (for a standalone skill install, run `node ~/.gemini/config/skills/setup-agy-design/scripts/setup.mjs --update`). To uninstall, remove `~/.gemini/config/plugins/agy-design` (and `~/.gemini/config/awesome-antigravity/agy-design` if created by standalone mode) and reopen Antigravity.

### Compare real designs

For a new open brief, ask for two directions with the same content and a blind review. AGY Design can search six original PNG studies by visual need, keep visual craft and task fit separate, and compare the chosen screenshot with the working preview. Small edits keep the current design. A visual comparison needs actual screenshots. The optional pixel comparison needs Chromium.

Try `node plugins/agy-design/evals/visual.mjs find "mobile focus"` from the repository root. The [offline review guide](../../plugins/agy-design/evals/visual/README.md) includes three unlabeled pairs. The HTML embeds the source screenshots. Use approved images and keep the panel private. Only explicit opt-in creates a local feedback file, used only when supplied. Delete it to forget its votes.

### Use it

**Resize a preview.** Open a generated `.design/previews/<id>.html` and drag the pane divider. Devices, slides, motion boards and print pages shrink proportionally. Web pages, design RFCs and spec sheets reflow, with horizontal scrolling inside wide tables. For posters use `<ag-doc-page>` or `data-doc-type="poster"` on the outer element. Regenerate older previews by updating the board. The original canvas dimensions stay unchanged.

With Chrome or Chromium, the default `design_probe` checks HTML previews at 390×844, 498×800, 768×1024 and 1440×900. See `viewports` in the report for each result and failure screenshot. Page overflow, squeezed text, clipping or overlaps block acceptance. Custom layouts may need their own container queries. Static checks alone cannot verify fit.

**Pictures of saved boards.** With Chrome or Chromium, each save or patch of an HTML board draws the board and stores a picture at up to twice the board's size, long edge at most 1568 px. The tool result carries the picture and asks the agent to look at it. Antigravity passes only very small pictures on to the model (about 10 KB in our check of the command-line agent). For a real board, the agent has to open the saved file, and both the tool result and the skill tell it to. If the agent does not open the file, it has not seen the board. You can ask "open the picture of the board and tell me what you see". Drawing a board after a save loads nothing remote, so remote images and fonts are missing. `design_probe` returns pictures for up to four boards the same way before it lists its findings. A save takes at most 8 seconds longer. If no picture can be made, the board is still saved and the result says why. 3D scenes are saved without a picture.

Each picture shows everything visible on the board, including your local images. It goes to the model when the host passes it on or when the agent opens the file. Keep anything you do not want to send out of the board, or turn the pictures off: add `"env": { "AGY_DESIGN_INLINE_RENDER": "0" }` to the `agy-design` server in the plugin's `mcp_config.json` and reopen Antigravity. With pictures off, tool results contain only the path of each picture and do not ask the agent to open it. An agent with file access can still open it. The latest picture of a board and the one before it are stored in `.design/.cache/renders/`.

**Motion over time.** A saved picture shows one moment, and it is taken after entrance animations have ended. To check motion, the agent calls `design_look`. It takes frames of one HTML board at set times (0, 1, 2 and 4 seconds by default) and after up to six clicks or drags, puts them side by side in one picture, and gives the share of pixels that changed between frames. If nothing changes between the timed frames, the result says so. You can ask "look at the loading board over two seconds and tell me whether the spinner turns". Saving a board that declares an animation also takes three frames in its first second and says in the result whether anything moved, so the agent learns it without another step. Such a save takes about two seconds longer. The share says how much changed, not whether the motion looks good. Limits: HTML boards only, Chrome or Chromium required, times up to 10 seconds. The strip is stored with the other pictures and reaches the model the same way. With pictures turned off, the result gives only its path.

**Check interactive previews.** Ask for a concrete sequence such as “Select large, check that the total becomes ¥32, then add to bag and verify the receipt.” The agent can pass these steps to `design_probe` as `interactionChecks`. For boards with controller code, the probe also clicks eligible `data-action` controls in a disposable local Chromium preview after saving the screenshot. Errors, blocked clicks, unchanged selections and missing feedback fail acceptance. Chrome or Chromium is required for these checks. Static checks alone leave interaction unverified. Each requested step that runs saves a local screenshot under `.design/.eval/<run>/steps/`. Check these for sensitive content before sharing.

Start by typing `/design` to open the side-pane canvas immediately, or send a full prompt directly:

> `/design`

> Help me create a custom UE spec for this project starting from `custom-blank`, pick a clean palette from the 30 WCAG-verified palettes, and design a 3-screen iOS onboarding flow with clickable hotspots.

> Index this repo's Tailwind tokens, explore 3 distinct directions for our settings workspace with a live Tweaks panel, and run `design_probe` to check contrast and touch targets.

> Build a 6-slide `1280×720` product architecture deck, review it in the canvas, and export both an editable `.pptx` and a developer handoff bundle.

> Create an interactive 3D hero showcase scene on the canvas and render a studio preview.

#### Games and animation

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

**Co-author your UE spec, layouts, tables and typography.** Instead of forcing a generic theme, start from `templates/ue-spec/custom-blank.template.json` (or the iOS, Android, Web and MiniProgram starter templates), mix in any of the 30 WCAG 2.2 AA verified Light/Dark palettes (`color-palettes-30.json`), pick from 12 `@container`-driven layout archetypes (`layout-archetypes-12.json`), apply the 3-archetype table system (`tables-3-archetypes.css`: `editorial-open` chromeless booktabs, `saas-operational` sticky hairline, or `editable-grid`) and 4 modular type scales with Latin-first CJK mixed typography (`typography-scales-cjk.css`), or layer any of the **14 built-in Design Packs** (5 platform packs + 9 aesthetic/domain packs including `minimal-workbench`, `warm-async-workspace`, `organic-lifestyle`, `luxury-commerce`, `expressive-consumer`, and dedicated `game-ui` covering Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, and Sci-Fi Tactical HUD — with `apple-ios@26-liquid-glass`, `android-m3@expressive`, `dribbble-craft`, and `web@wcag2.2` encoding borderless-first, atmospheric lighting, and ADA 2026 / Mobbin 80→95 craft elevation guidance). Each mounted board preserves its own intended light/dark surface mode independent of the IDE theme, and every board write also generates a 100% self-contained standalone preview at `.design/previews/<id>.html`.

**Design RFC, divergent strategy & 5-state flow continuity.** For complex greenfield multi-screen products, `/design` and `design-studio` frame a compact **Design RFC** (`data-doc-type="design-rfc"` board or chat alignment block) declaring the **North Star Metric**, **Explicit Non-Goals**, and **2–3 divergent interaction directions** with a **Tradeoff Matrix** before hi-fi pixel execution—while skipping straight to the canvas for bare `/design`, single-component tweaks, or surgical fixes so fast paths stay instant. Core product flows default to a **5-State Lifecycle** (`Ideal`, `Actionable Empty`, `Calibrating`, `Loading Skeleton`, `Recoverable Error`) with context-preserving patterns like Side Peek drawers and non-blocking undo toasts.

**Edit without spending model tokens.** Use the canvas **Tweaks** panel to adjust spacing, radius, contrast or layout density live on the artboard. Shared `<ag-part>` partials and `<ag-icon>` SVGs expand at compile time across the canvas, probes and exports, so one component edit propagates cleanly across every screen.

**Antigravity project linking, Projects & Drafts Hub, and in-chat switching.** Link one or more local-managed AGY Design projects (`~/.gemini/antigravity/design-projects/`) to any Antigravity workspace without writing `.design/` into your Git repository (or store `.design/` inside the repo when you want design files committed with code). On the first `/design` in an unlinked project, AGY Design prompts you to create a linked local-managed canvas, claim an existing standalone canvas in-place, or keep it unlinked; once linked, new conversations reuse that project's default canvas automatically (a lightweight read-only `SessionStart` hook catalogs visited workspaces and injects a one-line pointer only for already-linked projects). Code-token indexing (`design_index_system`), traceability (`design_link_code`), and drift checks (`design_sync_check`) automatically read from the linked code repo while writing artifacts to your local-managed design folder. From the Studio Hub (`←`, auto-opened in global view when 2+ projects exist), covers prioritize product UI screens over spec docs on a unified studio stage with **All / Linked / Unlinked / Archived** filters, an Antigravity project filter, platform filtering, sorting, Grid/List views, hover quick-bind (`Use in Chat`), per-card `⋯` linking and default actions, and multi-select bulk actions—plus a side-pane switcher (`This Project`) with live `Project: <name>` chat context pill sync.

**Canvas-first Apple × Linear Studio & `/design` instant open.** Type `/design` in chat to immediately open the side-pane canvas (`aux_pane`), or launch the full-page **Library** view (`global` entrypoint). The studio matches Antigravity's native light (`#F5F5F7`) or dark (`#111112`) chrome with floating glass top pills, a floating bottom tool dock, and a 1×4 empty-canvas artboard picker (`Desktop`, `Phone`, `Slide 16:9`, `Doc`) that creates a persisted `.design/boards/` file in one click. Click **Ask Antigravity** on the dock to message your active chat or start a new session (`design_app_prompt_agent`) with zero extra CLI setup. Open the on-demand **Library** overlay (`Page 1 ▾`) to search across projects, compare screens in 4 diff modes (Side-by-Side, Split Curtain, Onion-Skin, Pixel Heatmap plus `data-ue-id` structural diff), pin inline comments, freeze `approved` boards, and branch in one click.

**Touch-first mobile infinite canvas & native mobile bridge.** On mobile viewports (`<640px` or coarse touch pointer), the same offline `canvas.html` switches automatically to touch ergonomics: two-finger pinch-zoom and pan with real Chromium JPEG LOD0 thumbnails auto-persisted during `design_probe` (with clean neutral SVG fallback), a `1/N` Focus Pager with interactive **Play** hotspot navigation, `50vh` half-sheet drawers (**Pages**, **Tweaks**, **Comments**, **Share**), a floating horizontal element property bar with design-token swatches, and a 7-tool bottom pill dock for direct element insert, resize, lock, and delete (`el.insert`, `el.toggleLock`, `el.delete`). A built-in `NativeBridgeTransport` lets iOS `WKWebView` and Android `WebView` host apps embed the canvas offline with strict mobile memory caps (`K <= 2` live Shadow DOM boards, `32 MiB` bitmap LRU) and FIFO offline op replay.

**Modular 4-layer UI-vs-Logic generated code & engineering handoff pack.** Boards compile and export across four cleanly separated layers — `tokens/` (CSS variables + W3C DTCG), `components/` (reusable semantic Light-DOM parts via `<ag-part>`), `views/` (pure declarative HTML + CSS with zero inline `<script>` or `on*=` handlers), and `logic/` (isolated `*.controller.js` controllers + `flows.json`) — enforced statically by `ARCH-UI-LOGIC-01` and `ARCH-COMP-MOD-01` probes. Developer handoff bundles (`.design/handoff/`) also ship a single-source semantic `specs/ue/ue-spec.json` (authority order, wait ladder, spring curves, semantic states, popup escalation ladder, terminology), `STANDARD.md`, Swift/Kotlin/TypeScript specs with parity tests, a `scripts/render-ue-spec.mjs --check` CI drift gate, a "baseline only goes down" target-repo ratchet linter (`verification/verify-ui-standard.mjs`), PR-sized Agent execution prompts (`prompts/00-read-first.md`, `01+`), a `.design-delta/` SHA-256 sync manifest, retired-board tombstones (`RETIRED.md`, via `design_set_board_status` `supersededBy`), and a zero-CDN offline visual gallery (`index.html`).

**Automated checks, fast-path taste review, Claude Design interop & multi-format export.** `design_probe` captures **2x Retina lossless PNG** screenshots (`shots/<id>.png` and `contact-sheet.png`) and enforces 10 deterministic layout/hierarchy/CJK guardrails, 9 table guardrails (`TABLE-01`..`TABLE-08` and variant-aware `TABLE-OPEN-01`), anti-mediocrity, copy-leak & asset/motion probes (`TASTE-CARDSOUP-01`, `TASTE-COLOR-MUD-01`, `ASSET-GAME-01`, `ASSET-DUP-01`, `COPY-META-LEAK-01`, `FLOW-MOTION-01`), RFC/flow/diagram/docs/paywall contracts (`P9-RFC-01`, `FLOW-EMPTY-01`, `FLOW-STATE-01`, `FLOW-PAYWALL-01`, `DIAG-SVG-01`, `DOCS-WALL-01`), live CDP layout/dock/KPI and interactive flow state-machine probes (`TYPE-KPI-WRAP-01`, `IOS-DOCK-MARGIN-01`, `FLOW-CDP-ESC-01`, `FLOW-CDP-SCROLL-01`, `FLOW-CDP-STATE-01` verifying single-line KPIs, floating dock margins, real `Escape` dismissal, `<= 8px` scroll preservation, clickable empty/error CTAs, non-blocking toasts, and 5-state coverage), plus contrast and touch-target audits. On newly created or multi-screen deliverables, the isolated `design-verifier` subagent runs a ruthless fast-path P9 Art-Director gate (9 Hard Auto-Fail Veto Gates including `VETO-IA-META-DATA-01` on 2x Retina individual board PNGs, anti-inflation calibration, up to three observed gaps against a relevant available reference, 5-point 80→95 elevation checklist, max 2 repair cycles, never running full offline eval suites live), followed by a mandatory final `design_probe` re-check. Export directly to native editable PPTX, screenshot PPTX with speaker notes, print-ready vector PDF, single-file offline HTML, a zero-server stakeholder review bundle (with comment round-trip via `design_import_review_feedback`), a developer handoff bundle (`.design/handoff/`), layered Figma SVG, an idempotent local Figma Plugin Bridge IR (`figma-bridge/`, works on Figma's free plan), **Claude Design packages** (`claude-bundle`, `claude-canvas-html`, `claude-design-system` with multi-page `pages`/`data-page` preservation, Light-DOM flattening, `/*EDITMODE-BEGIN*/` Tweaks, `data-agy-sync-id` round-trip sync and a mandatory `privacyMode: "block"` cloud-upload privacy gate — plus the `/import-from-claude-design` skill and `design_import_claude` to sync Claude Design multi-page `canvas.json` `.zip` projects, `__bundler` single-page HTML exports, PNG references, or live `https://claude.ai/...` links (via built-in browser export) back into `.design/` with full Page organization), or 3D Three.js / Blender renders.

**Privacy and Git hygiene.** The local project is stored in `<workspace>/.design/`. The plugin auto-scaffolds `.design/.gitignore` to keep local camera state in `.local/session.json` out of Git, shards Format v2 metadata per board to avoid merge conflicts, and runs `design_privacy_scan` to catch secrets, personal paths or PII before sharing.

**Board ids and file names.** Inside `.design/`, a board's files are named after its id: `boards/<id>.html` and `.css`, `logic/<id>.js`, `previews/<id>.html`. An id made only of letters, digits, `_` and `-` is used as it is. Any other id, such as `首页` or `v1.2`, is stored under its cleaned text plus a short hash of the id (`---203c08e0`, `v1-2-0e4f5bce`), and so is a new id that differs from an existing one only in letter case. Two boards never share files, and each save reports the paths it wrote. Earlier versions gave such boards one shared set of files, which kept only the board saved last. In a project saved that way, `design_get_manifest` lists the boards that share files. The next save or edit of one of them gives it its own files and leaves the other board's files as they are. Content that was already overwritten cannot be recovered, so save that board again.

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
- **Blender**（`PATH` 中有 `blender`，或设置 `BLENDER_PATH`）：解锁程序化 `.glb` 建模与 Cycles/EEVEE 棚拍渲染；未安装时 3D 场景会自动降级为画布内纯 Three.js 预览。
- **ffmpeg**（`PATH` 中有 `ffmpeg`，或设置 `FFMPEG_PATH`）：解锁将动效画板帧序列编码为 MP4/WebM 视频。

**更新与卸载。** 仓库软链方式直接在仓库根目录执行 `git pull` 并重开 Antigravity 即可（独立 Skill 安装方式执行 `node ~/.gemini/config/skills/setup-agy-design/scripts/setup.mjs --update`）。卸载时删除 `~/.gemini/config/plugins/agy-design`（独立安装方式一并删除 `~/.gemini/config/awesome-antigravity/agy-design`），再重开 Antigravity。

### 比较真实设计稿

开放式新设计可以要求「同一内容出两个方向，匿名看图选稿」。AGY Design 能按视觉需求检索六张原创参考图，分别比较视觉完成度与任务适配度，再对照入选稿和可操作预览。小改动沿用原设计。看图评审需要实际截图，可选的像素比较需要 Chromium。

在仓库根目录试用 `node plugins/agy-design/evals/visual.mjs find "移动 仪表"`。[离线评审指南](../../plugins/agy-design/evals/visual/README.md#中文)附三组未预设赢家的实图。HTML 内嵌原图，请只选获准使用的图片并妥善保管。偏好文件仅在明确同意后本地生成，只在指定时使用，删除即可清除其中的记录。

### 使用

**调整预览窗口。** 打开生成的 `.design/previews/<id>.html`，拖动分栏即可查看效果。设备、幻灯片、动效和打印页会等比缩小，网页、设计 RFC 和规范页会随宽度重排，宽表格可在表内横向滚动。海报请使用 `<ag-doc-page>` 或在最外层标记 `data-doc-type="poster"`。更新画板可重新生成旧版预览，画布中的设计尺寸保持不变。

安装 Chrome 或 Chromium 后，`design_probe` 默认在 390×844、498×800、768×1024、1440×900 四种窗口下检查 HTML 预览。报告中的 `viewports` 列出每个窗口的结果和失败截图。检测到页面横向溢出、文字挤成窄列、裁切或重叠时，验收不通过。自定义布局可能还需补充容器查询。仅靠静态检查无法确认适配效果。

**保存后的画板图片。** 安装 Chrome 或 Chromium 后，每次保存或修改 HTML 画板，都会生成并保存一张画板图片，最大为画板尺寸的两倍，长边不超过 1568 px。工具结果会附带这张图片，并让 Agent 查看。Antigravity 只会把很小的图片直接传给模型（我们在命令行 Agent 里实测约为 10 KB）。对实际画板，Agent 需要自己打开保存好的图片文件，工具结果和 Skill 都会让它这么做。Agent 如果没有打开这张图，就没有看到画板。你可以直接说「打开画板图片，告诉我你看到了什么」。保存后生成图片不会联网，所以图里看不到远程图片和远程字体。`design_probe` 也会按同样方式给出最多 4 张画板图片，再列出检查结果。保存因此会变慢，最多多等 8 秒。图片生成失败时画板照常保存，结果里会写明原因。3D 场景保存后不附图片。

画板上看得见的内容都在图里，包括你的本地图片。宿主直接转发，或者 Agent 打开图片文件时，图片都会发送给模型。不想发送的内容不要放进画板，也可以关闭图片：在插件的 `mcp_config.json` 里给 `agy-design` 服务加上 `"env": { "AGY_DESIGN_INLINE_RENDER": "0" }`，再重新打开 Antigravity。关闭后，工具结果只包含图片路径，不再让 Agent 打开。能读取文件的 Agent 仍可自行打开图片。每张画板最近一次和上一次的图片保存在 `.design/.cache/renders/`。

**看动起来的样子。** 保存后的图片只有一个瞬间，而且是入场动画结束之后的样子。要检查动效，Agent 会调用 `design_look`。它在指定时刻（默认第 0、1、2、4 秒）以及最多 6 次点击或拖动之后各取一帧，拼成一张图，并给出相邻两帧之间变化的像素占比。几个时刻之间画面完全没变时，结果会直接写明。你可以说「看一下 loading 画板两秒内的样子，告诉我加载图标有没有在转」。保存带动画的画板时，还会在第一秒内取三帧，并在结果里写明画面有没有动，Agent 不用多做一步就能知道。这类保存会因此多花约两秒。占比只说明变了多少，不说明动效好不好看。限制：只支持 HTML 画板，需要 Chrome 或 Chromium，时刻最长 10 秒。这张图和其他画板图片存在同一处，发给模型的方式也相同。关闭图片后，结果里只有它的路径。

**验收交互。** 可以直接要求「点大杯，确认总价变成 ¥32，再加入茶袋并核对回执」。Agent 可用 `design_probe` 的 `interactionChecks` 按顺序验证这些结果。对于带交互代码的画板，检查还会在截图后用临时 Chromium 预览点击符合条件的 `data-action` 控件。点击报错、控件被挡、选中状态不变或缺少反馈都会阻止通过。需要安装 Chrome 或 Chromium，静态检查无法证明交互可用。每一步实际执行的指定操作都会在本地 `.design/.eval/<run>/steps/` 保存截图，分享前请检查其中是否有敏感内容。

在对话里直接输入 `/design` 即可秒开右侧画布，也可以直接附带完整需求：

> `/design`

> 从 `custom-blank` 开始帮我制定本项目的 UE 规范，从 30 套 WCAG 色板里挑一套配色，画一个 3 屏可点击的 iOS 引导流程。

> 扫描这个仓库的 Tailwind Design Tokens，为设置页探索 3 个视觉方向并带上 Tweaks 调参面板，然后运行 `design_probe` 检查对比度和触控热区。

> 做一套 6 页 `1280×720` 产品架构演示文稿，在画布里确认后，同时导出可编辑 `.pptx` 和研发交付包。

> 在画布里做一个可交互的 3D 产品主视觉场景，并渲染一张棚拍预览图。

<a id="banana-design-zh"></a>

#### 游戏与动画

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

**共创 UE 规范、布局、表格与中英混排。** 不用被固定模板绑死——可以从空白协作模板 `templates/ue-spec/custom-blank.template.json`（或 iOS、Android、Web、小程序起手模板）出发，搭配 30 套通过 WCAG 2.2 AA 校验的浅/深双模色板（`color-palettes-30.json`）、12 套 `@container` 响应式布局原型（`layout-archetypes-12.json`）、三式数据表体系（`tables-3-archetypes.css`：`editorial-open` 无框书页表、`saas-operational` 吸顶发丝业务表、`editable-grid` 电子表格）和 4 套模块化字阶与拉丁优先中英混排 CSS（`typography-scales-cjk.css`），再叠加 **14 个内置 Design Pack**（5 个平台规范包 + 9 个美学/领域风格包，含 `minimal-workbench`、`warm-async-workspace`、`organic-lifestyle`、`luxury-commerce`、`expressive-consumer` 与专用游戏包 `game-ui`，覆盖暗黑奇幻 RPG、二次元潮流动作、治愈系独立游戏与科幻战术 HUD；`apple-ios@26-liquid-glass`、`android-m3@expressive`、`dribbble-craft` 与 `web@wcag2.2` 内置无框减法、物理光照与 ADA 2026 / Mobbin 80→95 工艺跃升指引）。每个画板在画布中严格保持自身浅/深色模式不被深色 IDE 宿主反转，同时每次写入画板都会自动生成 100% 自包含的独立预览页 `.design/previews/<id>.html`。

**Design RFC 多方向策略与五态流程连续性。** 面对复杂全新多屏需求，`/design` 与 `design-studio` 会先产出精简 **Design RFC**（`data-doc-type="design-rfc"` 画板或对话对齐块），明确**北极星指标（North Star）**、**显式 Non-Goals** 以及 **2–3 个真正不同的交互/流程方向与权衡矩阵（Tradeoff Matrix）**，对齐策略后再做高保真像素；空 `/design`、单组件微调或局部修补则自动跳过该门禁，保持秒级快路径。核心业务流默认覆盖**五态生命周期**（`Ideal`、`Actionable Empty`、`Calibrating`、`Loading Skeleton`、`Recoverable Error`），并优先用 Side Peek 抽屉与非阻塞撤销 Toast 保持上下文连贯。

**零 Token 实时调参和组件复用。** 在画布的 **Tweaks** 面板里直接拖滑块改圆角、间距、密度，不消耗模型 Token。公共 `<ag-part>` 片段和 `<ag-icon>` SVG 图标会在画布、检查和导出时统一展开，改一处即可同步更新所有页面。

**Antigravity 项目关联、管理中心与对话内切换。** 可将一个或多个本地托管设计项目（`~/.gemini/antigravity/design-projects/`）原地关联到任意 Antigravity 项目工作区，默认零 Git 污染（需要随代码提交时也可在新建时选择存入仓库 `.design/`）。在尚未关联过看板的项目里首次使用 `/design` 时，会提示你手动选择新建本地托管看板并关联、认领已有独立看板，或保持独立；关联后，后续新建会话将自动复用该项目的默认看板（轻量只读 `SessionStart` Hook 仅自动收录访问过的项目，并只对已关联项目静默注入一行上下文提示，对未关联项目完全静默）。代码令牌索引（`design_index_system`）、源码关联（`design_link_code`）与漂移检查（`design_sync_check`）自动读取关联代码仓库、写回本地托管设计目录。在设计中心（左上角 `←`，全局视图存在 2 个及以上项目时自动进入），封面优先展示真实产品界面并统一到沉静画廊舞台，支持 **All / Linked / Unlinked / Archived** 与 Antigravity 项目筛选、按平台筛选、排序、网格/列表视图、悬停一键绑定对话（`Use in Chat`）、卡片 `⋯` 关联/设默认/解绑以及多选批量归档/恢复/删除；在对话侧边栏画布顶部的 `This Project` 切换器也可一键切换、设默认或原地认领已有看板，并实时同步输入框 `Project: <name>` 上下文胶囊。

**Apple × Linear 画布优先工作室与 `/design` 秒开。** 在对话中输入 `/design` 即可第一时间打开右侧 `aux_pane` 画布，也可以从全局入口打开全屏 **Library**。工作室自动贴合 Antigravity 原生浅色（`#F5F5F7`）与深色（`#111112`）外观，提供悬浮玻璃顶栏胶囊、底部悬浮工具栏，以及空画布 1×4 一键起手画板选择器（`Desktop`、`Phone`、`Slide 16:9`、`Doc`，点一下即生成落盘画板）。点击底栏 **Ask Antigravity** 可在单层无嵌套输入框中直接向当前对话或新会话发送设计指令（`design_app_prompt_agent`，无需额外 CLI）。需要跨项目检索、4 种 Diff 对比（并排、分屏卷帘、洋葱皮、像素热力图 + `data-ue-id` 结构化对比）、元素评论、`approved` 冻结或一键分支时，随时点左上角 `Page 1 ▾` 切入资产库。

**移动端触控无限画布与原生桥接。** 在移动端视口（`<640px` 或触控指针）下，同一份离线 `canvas.html` 自动切换为触控优先交互：双指缩放平移搭配 `design_probe` 自动落盘的真实 Chromium JPEG 缩略图（未渲染时回退极简中性 SVG 骨架）、`1/N` 聚焦翻页器与可点击热区的 **Play** 交互模式、`50vh` 半屏抽屉（**Pages**、**Tweaks**、**Comments**、**Share**）、带设计令牌色板的悬浮横向元素属性条，以及底部 7 工具胶囊栏（支持直接插入、缩放、锁定与删除元素并落盘）。内置 `NativeBridgeTransport` 支持 iOS `WKWebView` 与 Android `WebView` 离线内嵌，自动启用移动端内存预算（`K <= 2` 活态 Shadow DOM、`32 MiB` 位图 LRU）与断网操作队列重放。

**四层模块化 UI 与逻辑分离及工程级研发交付包。** 画板编译与研发交付包按 `tokens/`（设计变量）、`components/`（`<ag-part>` 复用纯 UI 组件）、`views/`（纯声明式 HTML + CSS，零内联 `<script>` 与 `on*=` 事件）与 `logic/`（独立 `*.controller.js` 控制器 + `flows.json`）四层解耦输出，并由 `ARCH-UI-LOGIC-01` 与 `ARCH-COMP-MOD-01` 静态探针自动把关。同时，`.design/handoff/` 附带单一事实源语义规范 `specs/ue/ue-spec.json`（裁决优先级、等待阶梯、物理弹簧、语义状态机、弹窗升级阶梯、术语黑白名单）、`STANDARD.md`、Swift/Kotlin/TypeScript 规范与跨端对齐单测、`scripts/render-ue-spec.mjs --check` 防漂移门禁、“只降不升”目标代码仓棘轮检查器（`verification/verify-ui-standard.mjs`）、按 PR 拆分的 Agent 施工剧本（`prompts/00-read-first.md`、`01+`）、`.design-delta/` SHA-256 增量清单、废弃画板墓碑跳转卡（`RETIRED.md`，配合 `design_set_board_status` 的 `supersededBy`）以及零 CDN 离线图册页（`index.html`）。

**自动化门禁、快路径审美验收、Claude Design 双向互操作与多格式导出。** `design_probe` 自动抓取 **2x Retina 无损 PNG** 截图（`shots/<id>.png` 与 `contact-sheet.png`），并自动校验 10 条布局/视觉层级/中英混排规则、9 条数据表规则（`TABLE-01`..`TABLE-08` 及变体感知 `TABLE-OPEN-01`）、反平庸/元数据泄漏/资产与动效门禁（`TASTE-CARDSOUP-01`、`TASTE-COLOR-MUD-01`、`ASSET-GAME-01`、`ASSET-DUP-01`、`COPY-META-LEAK-01`、`FLOW-MOTION-01`）、RFC/流程/架构图/文档/付费墙契约（`P9-RFC-01`、`FLOW-EMPTY-01`、`FLOW-STATE-01`、`FLOW-PAYWALL-01`、`DIAG-SVG-01`、`DOCS-WALL-01`）、实机 CDP 排版/底栏安全边距与交互状态机探针（`TYPE-KPI-WRAP-01`、`IOS-DOCK-MARGIN-01`、`FLOW-CDP-ESC-01`、`FLOW-CDP-SCROLL-01`、`FLOW-CDP-STATE-01`，检验数字 KPI 防折行、悬浮底栏边距、`Escape` 关闭、`<= 8px` 滚动保持、空/错态可点击恢复操作、非阻塞 Toast 与五态可达性）以及对比度和触控热区。新建画板或多屏交付物会交由独立的 `design-verifier` 子代理执行严苛的快路径 P9 美术总监评审（在 2x Retina 单屏 PNG 上执行 9 条硬否决门禁，含 `VETO-IA-META-DATA-01`、反虚高评分校准、对照可用的相关参考图列出最多 3 项有证据的差距与 5 项 80→95 工艺跃升清单，最多 2 轮修复，绝不在交互设计时跑离线全量评测），且任何修改后必须补跑最终 `design_probe` 复检。可直接导出原生可编辑 PPTX、带备注的截图版 PPTX、可打印矢量 PDF、单文件离线 HTML、免服务器的评审包（支持 `design_import_review_feedback` 评论回流）、研发交付包（`.design/handoff/`）、分层 Figma SVG、本地 Figma Plugin Bridge IR（`figma-bridge/`，免费版 Figma 即可原地更新画板）、**Claude Design 互操作包**（`claude-bundle`、`claude-canvas-html`、`claude-design-system`，保留多页 `pages`/`data-page`、自动拍平 `<ag-*>`、转译 `/*EDITMODE-BEGIN*/` Tweaks、附带 `data-agy-sync-id` 往返追踪并默认启用 `privacyMode: "block"` 云端隐私硬闸；同时提供 `/import-from-claude-design` Skill 与 `design_import_claude` 自动同步 Claude Design 项目 `.zip`（`canvas.json` 全部 Page、坐标与 `.dc.html`）、`__bundler` 单页 HTML、PNG 参考图，或直接粘贴 `https://claude.ai/...` 链接经内置浏览器导出后一键同步到 `.design/`），以及 3D Three.js / Blender 渲染图。

**隐私保护与 Git 友好。** 项目文件保存在本机 `<workspace>/.design/`。插件会自动生成 `.design/.gitignore`，把画布缩放等本地视图状态隔离到 `.local/session.json`；Format v2 按画板拆分元数据避免合并冲突；分享或导出前可用 `design_privacy_scan` 扫描密钥、本机路径和敏感信息。

**画板 ID 与文件名。** 在 `.design/` 里，画板的文件按 ID 命名：`boards/<id>.html` 和 `.css`、`logic/<id>.js`、`previews/<id>.html`。只含字母、数字、`_`、`-` 的 ID 原样使用。其他 ID（如 `首页`、`v1.2`）会先把这些字符换成 `-`，再加上 ID 的一小段哈希（`---203c08e0`、`v1-2-0e4f5bce`）；新 ID 与已有 ID 只有大小写不同时也这样处理。两个画板不会共用文件，每次保存的结果里都会写明实际路径。旧版本会让这类画板共用一套文件，只留下最后保存的那个。对这样保存过的项目，`design_get_manifest` 会列出共用文件的画板。下次保存或编辑其中一个时，它会得到自己的文件，另一个画板的文件保持不变。已经被覆盖的内容无法恢复，需要重新保存那个画板。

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
