---
name: design-cg
description: >-
  Start or revise a playable game, CG animation or transition from a cutscene
  to player control with /design-cg. Use this workflow for Game & CG briefs
  sent from Design Studio, including human and animal locomotion.
---

# Game & CG Designer

Call `design_open_canvas` first, passing the active `antigravityWorkspace` when
available. Reuse the selected project and its returned `workspaceRoot` for
every tool. For an unlinked project follow [project selection](../design/SKILL.md).
On bare `/design-cg` offer Game, CG animation or Cutscene to gameplay and wait
for the brief. Do not submit another chat request when Studio already sent it.

## Finish in the same turn

For a build with Banana Design, make **one** native blocking `generate_image`
call for the requested subject unless the user requested several directions.
Follow [Banana sharing rules](../design/references/banana-design.md) for the
visual brief. Never send project files, board screenshots, paths or private
copy by default. Read the actual returned image, save it locally, and put it
on a separate concept board marked with `data-banana-concept` on the image.
When only an asynchronous image tool exists, prepare the input and timing
plan while the job runs. Inspect the actual image before the first visual
board write. Establish silhouette, materials, light sources and exclusions.
Never schedule a later reminder, or end the turn to wait.
Use native image inspection. Avoid chaining file copies with shell utilities.
Never treat a job ID as a returned image.
Do not submit a second generation while the first is pending.

The request already includes implementation. Unless the user explicitly
asked to choose first, continue directly to an editable, playable or
replayable board with a different ID. If artwork cannot be obtained, disclose
the gap, respect denials and continue the local build if permitted. Without
a request for online art, start the build immediately.

Save the first working board **before** polish. Run `design_probe` with
the actual input or timed journey. Inspect the rendered subject beside the
concept, including a native-size crop of its weakest area. Correct the most
important reproducible issue and replay the same sequence. Finish with the
board ID, tested outcome and remaining limitations. If the build or replay
is missing, explicitly report incomplete. Never end with a waiting notice
while work can continue. A concept image, task status or static preview
alone cannot fulfill a game or animation request.

## Choose the work

Use the first word after the command if it is `game`, `cg` or `transition`.
Otherwise infer the medium from the request. An existing board is context for
an edit. Keep the original and any user edits. Follow the [board workflow](../design-studio/references/boards.md).

- **Game** — follow [game direction](../design-studio/references/game-direction.md).
  Save a controllable loop, a real loss or miss, and a way to retry before adding polish.
- **CG** — follow [motion and 3D](../design-motion-3d/SKILL.md). Block the
  complete shot first. Check the actual renderer and preserve an editable, replayable take.
- **Transition** — keep one world state across camera changes and input handoff.
  Test early, buffered and late input, including a reversal immediately after landing.

## Direct and verify

1. Default to real anatomy, species-specific gait, contact, inertia, gravity
   and light transport. Before blocking, identify any **explicit** exaggeration
   required by the brief, approved direction or gameplay. Name the rule, affected
   object and interval. Keep all other constraints. Never explain a failed check
   after the fact by inventing a style exception.
2. For people or animals, use [locomotion](references/locomotion.md) and
   [performance](../design-studio/references/character-performance.md).
   For materials and lighting, use [render checks](references/render.md).
   Check the silhouette, material response, light direction, depth and motion
   against the selected artwork. Explain any loss of detail. Inspect nearby
   geometry in reflections separately from bright stripes painted on a surface.
3. Watch at normal speed before reading the technical findings. When available,
   keep a single native browser agent on the isolated preview for exploration.
   Ask for a short action sequence, the first unexpected result and the relevant
   frames. Recheck the scene identity after a pause. Do not assume a new
   workflow can attach to that tab.
4. Reproduce the decisive path separately with [timed board checks](../design-studio/references/boards.md#games-and-animation).
   Use one bounded `design_probe` plan per journey. Include the miss and the
   **next** hit without resetting between them. Inspect the actual actor or
   object, not just the HUD. For a scene file use `design_render_3d` and
   inspect its returned views. A fallback preview cannot certify optical accuracy.
5. For an ambiguous planted contact or moving highlight, use the optional
   [local frame measurements](../../evals/game-cg/measure.md) when the host
   permits local execution. Missing coordinates are unknown, never inferred
   from the controller alone.
6. Report the build, input or time, object, observed effect and evidence for the
   most important issue. Keep aesthetic preference, reproduced behavior and
   player experience separate. Retest the same plan on the revision. Missing
   frames, unplayed controls, sound and physical sensation remain unverified.
   Mark actual contradictory behavior as a failure. Keep automated retries bounded
   by the shared board workflow. For a revision or a concept comparison
   follow [the scene verification recipe](references/verification.md).
