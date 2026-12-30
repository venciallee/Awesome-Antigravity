# Frame handoff

Use only for a requested Remotion project. Check the local project and its license before rendering. In a host that provides the official Remotion skills, select remotion-best-practices for composition, remotion-studio for inspection or remotion-render for export. Follow the user's existing package manager. Do not install a package or contact an external service on the strength of a guide.

Keep a local JSON timeline with width, height, fps, durationInFrames and an ordered shots array. Each shot needs a stable id, start frame and durationInFrames. Select only assets the user can use, keep the text separate and specify overlaps intentionally. Start at frame zero. A shot ending at frame 90 has frame 89 as its last image.

From the plugin folder, run `node evals/frame-handoff.mjs path/to/timeline.json` when local command execution is in scope. It validates coverage and prints a silent composition skeleton plus review frame numbers. Connect each shot to an editable component. Inspect the suggested frames and test seeks at the same frame twice before rendering. Report the renderer, output file and unverified parts. A skeleton cannot establish that a video was produced.
