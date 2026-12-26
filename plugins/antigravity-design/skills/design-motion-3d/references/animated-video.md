# Timeline Animation & Animated Video Playbook

Use `<ag-motion-stage>` and `<ag-sprite>` to build crisp, timeline-driven motion graphics, kinetic typography, and UI walkthrough videos without hand-writing playback loops or scrubbers.

## 1. Declarative Scene Composition

```html
<ag-motion-stage width="1280" height="720" duration="9000" fps="60" loop="true">
  <ag-sprite data-ue-id="beat-1-title" start="0" end="3200" enter="slide-up" enter-ms="450" exit="fade" exit-ms="280" easing="spring-snappy">
    <!-- Beat 1 content -->
  </ag-sprite>
  <ag-sprite data-ue-id="beat-2-ui" start="2900" end="9000" enter="scale" enter-ms="500" easing="ease-out-cubic">
    <!-- Beat 2 product reveal -->
  </ag-sprite>
</ag-motion-stage>
```

## 2. Choreography & Pacing Principles

1. **Plan Beats Before Coding**: Divide a 6–15s piece into 3–4 rhythmic beats (Hook `0–2.5s` -> Core Product Moment `2.5–6.5s` -> Proof/Detail `6.5–10s` -> Clean Closing Mark `10–12s`). Overlap exit/enter by `150–300ms` so transitions feel continuous rather than dead-stopped.
2. **Physics-Grounded Easing**: Prefer spring curves (`spring-snappy`, `spring-smooth`) or crisp `ease-out-cubic` for entrances and quick `ease-in` for exits. Never use raw `linear` for UI elements (reserve `linear` strictly for progress bars or continuous camera rotation).
3. **One Focal Motion at a Time**: Stagger sibling elements by `40–80ms` rather than animating 10 objects simultaneously from different directions.
4. **Legibility Hold Time**: Hold every readable headline or stat on screen for at least `1.8–2.5s` after its entrance settles; keep slide-scale type `>= 24px` at `1280×720`.
5. **No Web Page Titles or Chrome Bleed**: Let `<ag-motion-stage>` fill the artboard cleanly—do not add outer HTML headings or scrollbars around the stage.

## 3. Deterministic Verification & Accessibility

- **Zero `localStorage`**: Scrub position persists through MCP App view state, never `localStorage`.
- **Deterministic Seek**: Any custom per-frame animation hook MUST be a pure function of `timeMs` (`f(timeMs) -> style`), never accumulating `+= delta` across ticks, so scrubbing backward or calling `stage.seek(ms)` during verification/export produces identical frames.
- **Reduced Motion**: Ensure `t = 0` or the designated poster timestamp shows a complete, balanced hero frame when `prefers-reduced-motion: reduce` is active.
