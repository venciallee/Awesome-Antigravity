# Fault, Exception & Resilience Verification Protocol

Use `mobile_fault_inject` together with `mobile_assert` and `mobile_get_logs` to verify that mobile apps degrade gracefully under adverse runtime conditions.

## Standard Fault Matrix

| Fault | Parameters | What to Verify |
| --- | --- | --- |
| `network_profile` | `profile: "offline" \| "3g" \| "lossy" \| "online"` | Offline banner/toast appears, pending requests do not hang infinitely, retry recovers cleanly after returning to `"online"`. |
| `permission` | `permission: "camera" \| "microphone" \| "photos" \| "location" \| "notifications" \| "contacts"`, `state: "grant" \| "revoke" \| "reset"` | App explains why permission is needed and offers Settings fallback instead of crashing or showing an empty screen. |
| `memory_warning` | `level?: "moderate" \| "critical"` | Caches release cleanly without crashing; visible screen remains intact (`screen_not_blank`, `app_running`). |
| `background_resume` | `durationMs?: number` (default `2500`) | App resumes to the expected screen/state without losing form input or crashing. |
| `orientation` | `orientation: "portrait" \| "landscape_left" \| "landscape_right"` | Layout adapts without clipping, overflow, or blank frames. |
| `kill_process` | `relaunch?: boolean` | Cold start restores session cleanly with zero crash logs. |
| `reset_all` | none | Restores online network and portrait orientation after fault testing. |

## Log & Exception Classification (`mobile_get_logs`)

`mobile_get_logs` automatically scans retrieved logs and classifies high-severity signals:

- **Android**: `FATAL EXCEPTION`, `AndroidRuntime`, `ANR in`, `SIGSEGV`, `SIGABRT`, `OutOfMemoryError`, `StrictMode`.
- **iOS**: `EXC_BAD_ACCESS`, `EXC_CRASH`, `SIGABRT`, `Fatal error:`, `NSInternalInconsistencyException`, `Watchdog`, `Terminating app due to uncaught exception`.

`mobile_get_logs` and `no_crash_logs` read the last 60 seconds. If the test took longer, pass a `sinceSec` that covers it, because an older crash is not found. On Android, `packageOrBundleId` selects the lines of all processes of the app, also of those that ended, and what the system reports about it, such as an ANR. The app must be installed.

A fault verification scenario passes only when:
1. Expected fallback UI is verified via `mobile_assert`.
2. `mobile_assert({ type: "no_crash_logs" })` reports `crashCount === 0` and `anrCount === 0`.
3. Recovery succeeds after `fault: "reset_all"`.
