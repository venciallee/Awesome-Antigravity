# Game UI — 2025–2026 Genre-Native HUD, Lighting & Tactile Craft (`game-ui`)

Dedicated **2025–2026 contemporary** aesthetic pack for game interfaces, lobbies, battle passes, inventories, cozy sims, and tactical HUDs. **NEVER mount `editorial-paper`, `minimal-workbench`, or generic utility app chrome onto Game UI**, and **NEVER fall back to 2012–2016 HTML5 / Web 2.0 casual-game clichés** (glossy linear-gradient bevel buttons, hard dark bottom borders, white bordered web cards, Android `⋮` kebab menus, or flat iOS tab bars).

For interactive scenes, follow [world and motion checks](../../skills/design-studio/references/game-direction.md). Define what the player changes and how the world shows it. Prefer the supplied direction or an original one that fits the world. The examples below are optional.

## Four examples of game art direction

1. **Dark Fantasy RPG (2025–2026 Craft — Elden Ring / Diablo IV / Baldur's Gate 3 / Black Myth):**
   - Atmospheric obsidian-slate or weathered parchment staging (`#0D111C`) with sculpted `1px` antique-gold/bronze hairlines, high-contrast serif display titles in luminous alabaster (`>= 90%` lightness, never dim gray H1s), and unmistakable rarity tiers (Common / Rare / Epic / Legendary).
   - Anchor character sheets and inventories around richly lit illustrated portraits and metallic/cloth PBR item renders — never stacked gray rounded cards or spreadsheets.
2. **Stylized Anime / Urban Action (2025–2026 Craft — Zenless Zone Zero / Persona 5 / Reverse: 1999):**
   - High-contrast kinetic silhouettes, asymmetric editorial/poster color blocking, oversized display typography (`56–96px` chapter/rank numerals), sharp angled cuts, and charismatic character focal art that breaks cleanly over panel edges.
   - Zero corporate soft-gray rounded boxes or timid body-sized titles.
3. **Cozy Tactile Indie (2025–2026 Craft — Heartopia / Animal Crossing: NH / AFK Journey / Hello Kitty Island Adventure / Sky):**
   - **Full-Bleed Living World Canvas (NOT a 180px Top Banner + White Webpage):** Keep the sunlit harbor, meadow, or cozy village visible across the entire screen behind floating translucent/diegetic layers so the player stays inside the world.
   - **Matte Handmade Materiality (Ban 2013 Glossy Web-2.0 Bevels):** Use **low-saturation matte tactile surfaces** — warm linen/kraft paper tickets (`#F9F4E8`), brushed wood plaques, soft ceramic/clay pills, subtle woven/paper grain, and soft warm ambient shadows. **STRICTLY BAN** 2013–2016 glossy top-highlight linear-gradient buttons (`inset 0 2px` white shine + heavy dark `0 4px 0` bottom bevel lip), white `#FFFFFF` web cards with colored `2px` borders, Android `⋮` three-dot menus, and flat iOS/WeChat wireframe bottom tab bars.
   - **Playful Typography & Diegetic Navigation:** Pair rounded friendly display headers with soft organic sticker/stamp/ribbon grouping and floating corner pictorial dock badges over the live scene.
4. **Sci-Fi Tactical HUD (2025–2026 Craft — Armored Core VI / Destiny 2 / Apex Legends / Cyberpunk / Titanfall):**
   - Preserve **`>= 60%` unobstructed live viewport** anchored by a single coherent, atmospheric battlefield, cockpit, or world render.
   - Place crisp razor-thin reticles, `tabular-nums` tactical counters (ammo, shields, objectives), and edge-anchored telemetry without crowding center sightlines.
   - **Weapon Display Craft (Zero Cropped Plastic Thumbnails):** Render weapon HUD readouts either as **crisp high-precision vector/monochrome tactical silhouettes** (Apex / Destiny / Titanfall standard) OR as **100% uncropped (`object-fit: contain`, generous horizontal padding) hard-surface metallic PBR renders** showing stock-to-muzzle in full — NEVER clip the gun stock or barrel, and NEVER paste a blurry matte-gray plastic 3D preview box.

## Non-Negotiable 2025–2026 Lighting, PBR Materiality, Asset & Motion Rules

- **Unified Light Rig & Atmospheric Perspective (Zero Cutout-Sticker Lighting):** Every scene background, character/mech subject, and HUD portrait MUST share a physically coherent key-light direction and color temperature:
  - When strong overcast sky light or backlight sits behind a distant subject (e.g., rain/fog pier, `> 50m`), the subject MUST show matching **top/back rim light**, **atmospheric distance haze** (lifting deep blacks into scene-fog tones so distant units never read darker/sharper than closer structures), and **wet-surface specular highlights + vertical ground reflections** on rain-slicked floors.
  - Reject lifeless dead-black subjects that look pasted onto a bright foggy backdrop, and reject studio-lit portraits whose hard rim color clashes blatantly with the ambient world.
- **Real PBR Materiality & Uncropped Assets (Zero Crude Wireframe SVGs or Plastic Gray Renders):**
  - NEVER hand-code crude inline `<svg>` wireframes to fake character portraits, RPG gear, weapons, pets, or cozy item sprites. Generate real art with `image-generator` into `.design/assets/` (prefer `../assets/<file>` and `object-fit: contain` for weapons/items so zero edges are clipped), or embed `<ag-three-stage>` for real-time 3D PBR + HDRI lighting.
  - Metallic weapons, armor, and machinery MUST read as real PBR metal (deep low-diffuse shadow values, sharp specular bevel highlights, distinct roughness separation between anodized metal, brushed steel, and matte polymer grips) — never flat, blurry, washed-out gray plastic.
  - Reserve inline SVG strictly for crisp geometric UI icons, tactical reticles, weapon silhouettes, and progress rings.
- **Typographic Drama & Radical Simplicity:** Anchor screens with bold hero scale contrast (`56–104px` tight-tracking display numerals/titles against crisp `12–13px` secondary captions) and borderless or diegetic spatial framing so the artwork and primary action command instant focus.
- **Tactile Feel & Living Micro-Motion (Honest Copy Only):** Use real spring-physics CSS curves (`cubic-bezier(0.22, 1, 0.36, 1)`), tangible press feedback (`transform: scale(0.97)` + crisp highlight/shadow shift), and staggered entrance reveals (`@keyframes`, `<video>`, `<ag-motion-stage>`, or `<ag-three-stage>`) — always respecting `prefers-reduced-motion: reduce`. Never write copy claiming live entrance animations, breathing glow, or `360°` spin (`入场动画`, `360° 旋览`, `live animation`, `待机呼吸光效`, `呼吸光效`, `粒子特效`, `骨骼动画`, `实时光追`) unless real motion/3D/video is actually built (`FLOW-MOTION-01`).
- **Zero Debug Leakage, Zero Asset Reuse & Organic Framing:**
  - **Ban Leaked Prototype/Viewport Copy (`COPY-META-LEAK-01`):** NEVER print viewport dimensions (`1440×900`, `393×852`), prototype captions (`离线整备`, `对照: 主手武器槽`), or internal design-system jargon inside a game screen.
  - **Ban Repeated Item Sprites (`ASSET-DUP-01`):** NEVER reuse the exact same raster item image `src` `>= 3×` across inventory slots or battle-pass tiers — generate distinct item silhouettes/sprites and avoid ragged half-empty inventory rows.
  - **Ban Hard Rectangular Portrait Boxes:** Never trap hero portraits, NPC busts, or god-ray scenes inside rigid `1px` CSS-bordered rectangles that slice off lighting — use full-bleed atmospheric sanctuaries, organic circular/arch medallions, or dynamic frame-breaking character cutouts.
  - **Mobile Game Dock Clearance & Contrast Scrims:** Keep floating mobile game docks `>= 16px` from left/right viewport edges (`IOS-DOCK-MARGIN-01`) and `>= 28–34px` above the bottom safe zone, and back translucent frosted sheets with clean scrims so background rafters/art never reduce item count legibility below `4.5:1`.
- **Ergonomic Play Targets & Contrast:** Keep touch/gamepad interactive targets `>= 48×48px`, HUD text `>= 12px` with WCAG AA contrast (`>= 4.5:1` via subtle localized scrims behind HUD text over art), and `tabular-nums` on every timer, currency, HP/MP, and score readout.

## Principal Designer Standards: Interactive Physicality, State & Replay Proof

- **Real Player Inputs & Coherent State:** Drive interactive scenes from real player inputs (pointer drag, click/hold/release, keyboard, or gamepad)—never scripted auto-play illusions. Keep every HUD readout, inventory slot, and diegetic cue strictly synchronized with live game state while keeping HUD layout anchored and stable across world, lighting, and camera shifts.
- **Human Grasp, Contact Before Transfer & Failure Paths:** Align hands and limbs around held objects with believable human grasp (no floating props, magnetic teleports, or clipped wrists). Establish physical reach and contact *before* transferring carry, pickup, or equip state. Always support mid-action interruption, out-of-range or failed reach feedback, and deliberate release/drop with recovery—never trap players in uninterruptible rails or silently succeed on impossible reaches.
- **Species-Specific Gait, Mass, Hinges & Wind Settle:** Animate animals and creatures with species-specific gait cycles and grounded ground-plane contact (stride cadence, weight transfer, contact shadows—never sliding static sprites or copied human walks). Give moving props and articulated parts honest mass, inertia, and hinge/pivot limits (e.g., a lantern or wooden gate swinging around its true hinge). Handle wind-direction reversal smoothly with a damped natural settle rather than abrupt snaps.
- **Independent Lighting & Camera Changes:** Allow lighting updates (key-light angle, time-of-day, local light) and camera updates (pan, zoom, orbit) to change independently without breaking shadow coherence, rim highlights, parallax, or HUD contrast (`>= 4.5:1`).
- **Same-Build Replay Proof & Controller Contract:** A static still is never sufficient proof for interactive craft. Verify the actual preview task flow in the **same build** by replaying real player inputs, failure/interruption, and recovery. In `.design/logic/<id>.js`, register controller handlers at the top level using `onAction(action, (event, element) => ...)`—the first argument is `event` and the second is the target `element` (e.g., `onAction('release-crate', (event, element) => ...)`).

## Player view and test instruments

Deliver the playable scene first. Keep diagnostic telemetry, joint markers, input scripts, task IDs and measurement controls out of the default player view. Expose them separately for verification. Capture the same scene with instruments off and on. Check silhouette, anatomy, articulation, material response, readable controls and visual finish at the actual display size. A moving test rig or a primitive mannequin only demonstrates the tested mechanics. A final character needs authored shapes, believable joints, hands that can hold the prop, and consistent identity across poses. Verify the complete interaction including cancellation, release and recovery.

### Visual evidence for handoffs and moving props

- Check the approach, first contact, shared load, interrupted return, release and separation at full resolution. Capture the worst clearance across all frames. Move the old support away after delivery. The entire object must stay on the new support without duplication or a jump.
- Verify visible hoof positions relative to terrain through each stance phase. Recomputing the target of the same limb solver cannot establish a planted foot. Inspect joints under changing light and at maximum flexion.
- For wind, record the world vector and camera basis. Name the direction consistently. Check both sides of loose cloth, reverse flow, stop and compare against a still-air run. Inspect the shoulder anchor, fringe and occlusion boundary separately.
