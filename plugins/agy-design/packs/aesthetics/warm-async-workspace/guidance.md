# Warm Async Workspace — Channels, Inbox & Contextual Tinting (`warm-async-workspace`)

Human-warm async collaboration aesthetic built for multi-channel AI teammates, task inboxes, and creation galleries. Anchors three distinct workspace modes to one stable left channel rail while using soft pastel surface washes to orient context without visual noise.

## Core Layout & Craft Invariants

1. **Fixed `17.4%` Slim Channel Rail Driving 3 Morph Layouts:** Keep the slim left rail constant across views while morphing the right workspace by mode (`.ag-waw-shell`):
   - **Channel Chat (`17.4% | 51.7% | 30.9%`):** Slim channel list + conversational stream + persistent artifact/context side pane.
   - **Master-Detail Task Inbox (`17.4% | 26.6% | 56.0%`):** Slim rail + compact scannable triage list + spacious detail & step-timeline canvas.
   - **Creation Gallery (`17.4% | 82.5%`):** Slim rail + full-width gallery led by a warm `#FDF5E0` cream hero banner (`.ag-waw-gallery-hero`) above a clean **4-column thumbnail grid** (`.ag-waw-gallery-grid`).
2. **Contextual Pastel Tinting (Surface Only — Ink Stays Neutral):** Orient active channels, project headers, or featured blocks using calm pastel washes (`#F2D0DE` Blush, `#DBC8D2` Mauve, `#F9D8C9` Peach, `#FDF5E0` Cream; muted dark equivalents in dark mode). Always pair pastel fills with deep `--waw-ink` (`#1A1918`) — never render pale pastel text on white.
3. **Sequential IM Bubbles & Stacked-Paper Artifacts:** Use compact `#F3F3F3` rounded bubbles (`.ag-waw-bubble`) intentionally for short sequential chat turns, and lift shared outputs (e.g., `Design Spec`, `Launch Plan`) into crisp **stacked-paper artifact cards** (`.ag-waw-stacked-card`) whose subtle double-sheet lower edge signals multi-page depth without blurred shadows.
4. **Warm Tactile Dividers, Green-Ring Task Refs & Step Timelines:**
   - Separate async thread epochs or summaries with terracotta wavy dividers (`~~~`, `.ag-waw-wavy-divider`).
   - Embed clickable task mentions inline via **green-ring pills** (`.ag-waw-task-ref`, hollow `2px` `--waw-task-ring` circle + crisp title).
   - Render multi-step agent or workflow history along a quiet **vertical thin-gray step timeline** (`.ag-waw-timeline`, `1px` `#D6D3CE` rail + `7px` hollow nodes).
