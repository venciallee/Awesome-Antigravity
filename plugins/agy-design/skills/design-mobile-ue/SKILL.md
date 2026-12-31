---
name: design-mobile-ue
description: >-
  Resolve mobile-specific UE decisions for iOS, Android, wearables or MiniPrograms. Use for platform questions, native prototypes and mobile interaction reviews.
---

# Mobile UE

When the [studio loop](../design/references/studio-loop.md) is already active, resolve the missing platform detail here and return to it. For a direct invocation, open the canvas and follow that workflow once. Use design_list_packs with the matching active packIds. Preserve the existing product's conventions and read only what the decision needs.

For an unresolved composition use design_list_packs with scene mobile. During loading and failure, keep the working parts of a sheet stable. Check the first and last useful rows and the next action before adding repeated icons, captions or new height. For a responsive iOS or Android screen use a plain outer element with `data-mobile-layout="reflow"`, fluid width, rem type, unitless leading and a real scrolling region. Respect safe areas. Keep touch targets at least 44pt on iOS or 48dp on Android. Size the visible face using the project’s control role. A compact row action can sit inside a larger transparent button. Judge related symbols together at actual size and keep metadata distinct. Trace the primary task through the result, cancellation, interruption and return. Run design_probe. Inspect the requested states and both 320px captures, including the control after scrolling. Verify large text in the actual screen. A scaled device mockup proves only fit.

- Reuse supplied viewport dimensions. For an explicit device mockup, tablet, fold, watch or unknown hardware bounds, use [device frames](./references/device-frames.md).
- After rendering, use [mobile review](./references/mobile-review.md) for gesture, reading or clearance issues and requested critiques.
- For unresolved platform details select the relevant [iOS](./references/ios-hig.md), [Apple craft](./references/apple-hig-craft.md), [Android](./references/android-m3.md) or [MiniProgram](./references/miniprogram.md) guide. For mixed scripts use [typography](../design-web-proto/references/layout-grids-typography.md).
