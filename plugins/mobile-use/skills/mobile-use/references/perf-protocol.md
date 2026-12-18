# Performance & Rendering Verification Protocol

This reference defines the dual-channel scroll smoothness and rendering protocol implemented by `mobile_perf_scroll_bench`.

## Default Swipe Sequence

Unless overridden by `swipes[]` or `.agents/mobile-use.json`, the benchmark executes four representative gestures in normalized `[0.0, 1.0]` coordinates:

1. **Slow browse** (`from: [0.5, 0.78]`, `to: [0.5, 0.28]`, `durationMs: 600`)
2. **Fast fling** (`from: [0.5, 0.80]`, `to: [0.5, 0.20]`, `durationMs: 160`)
3. **Reverse fling** (`from: [0.5, 0.25]`, `to: [0.5, 0.78]`, `durationMs: 200`)
4. **Top pull / settle** (`from: [0.5, 0.30]`, `to: [0.5, 0.70]`, `durationMs: 300`)

## Android Channel (`dumpsys gfxinfo framestats`)

1. Reset frame counters: `adb -s <id> shell dumpsys gfxinfo <pkg> reset`
2. Capture baseline screenshot + UI tree snapshot.
3. Execute swipe sequence, capturing a mid-sequence screenshot.
4. Capture post-sequence screenshot + UI tree snapshot.
5. Collect raw framestats: `adb -s <id> shell dumpsys gfxinfo <pkg> framestats`
6. Parse structured metrics:
   - `totalFrames`, `jankyFrames`, `jankyPercent`
   - `p50Ms`, `p90Ms`, `p95Ms`, `p99Ms`
   - `slowUiThreadCount`, `slowBitmapUploads`, `slowIssueDrawCommands`

### Android Thresholds (Defaults)

| Metric | 60 Hz Target | 120 Hz Target | Meaning |
| --- | --- | --- | --- |
| Frame budget | `16.67 ms` | `8.33 ms` | Single-frame deadline |
| `jankyPercent` | `< 5.0%` | `< 5.0%` | Percentage of frames exceeding budget |
| `p95Ms` | `<= 16.67 ms` | `<= 8.33 ms` | Tail frame latency |
| `minPixelDiffRatio` | `>= 0.02` | `>= 0.02` | Confirms real scroll occurred |
| `blankFrameMaxRatio` | `<= 0.94` | `<= 0.94` | Catches blank/white/skeleton freeze |

### Bottleneck Triage

- High `slowUiThreadCount`: main-thread work (layout thrashing, synchronous I/O, heavy diffing/formatting on UI thread).
- High `slowBitmapUploads`: oversized unscaled bitmaps, missing image caching/downsampling.
- High `slowIssueDrawCommands`: overdraw, expensive shadows/blur layers, unclipped offscreen passes.

## iOS Channel (Fast + Deep Modes)

### Fast Mode (Default, Seconds)

1. Capture before, mid, and after screenshots plus before/after `ui_tree` snapshots.
2. Verify three objective gates:
   - **Real scroll occurred**: `pixelDiffRatio(before, after) >= minPixelDiffRatio` or visible top/bottom UI tree items changed.
   - **No blank/skeleton stall**: all captured frames stay below `blankFrameMaxRatio` and above minimum luminance `stdDev`.
   - **Visual integrity**: inspect before/mid/after screenshots for overlapping sticky headers, clipped text, or detached input bars.

### Deep Mode (`mode: "deep"`)

Runs `xcrun xctrace record --template "Animation Hitches" --device <udid> --time-limit 5s` while executing the swipe sequence, then exports the trace table to extract `hitchTimeRatioMsPerSec` (default pass threshold: `<= 5.0 ms/s`).
