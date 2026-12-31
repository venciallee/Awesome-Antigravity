# Platform packs and device mockups

Always call `design_list_packs` and activate the matching platform pack in `.design/canvas.json` (`activePacks`) so live tokens, guidance, and `rules.json` checks govern the session:

| Target Platform | Active Pack ID | Starter Web Component | Canonical Viewport |
|---|---|---|---|
| **iOS (modern / iOS 26)** | `apple-ios@26-liquid-glass` (extends `apple-ios-base`) | `<ag-ios-frame device="iphone-16">` | `393×852` (or `440×956` Pro Max) |
| **iOS (classic / timeless)** | `apple-ios-base` | `<ag-ios-frame device="iphone-16">` | `393×852` |
| **Apple Watch / Ultra** | `apple-ios-base` | `<ag-ios-frame device="apple-watch">` or `apple-watch-ultra` | `208×248` / `205×251` |
| **iPad** | `apple-ios-base` | `<ag-ios-frame device="ipad-pro-11-m4">` or `ipad-mini` | `834×1210` / `744×1133` |
| **iPhone Duo** | `apple-ios-base` | `<ag-ios-frame device="iphone-duo" posture="folded">` or `posture="unfolded"` | `466×678` / `922×678` |
| **Android (Material 3)** | `android-m3@expressive` | `<ag-android-frame device="pixel-9">`, `pixel-fold` or `pixel-tablet` | `412×915` / `673×841` / `800×1280` |
| **WeChat / Alipay MiniProgram** | `miniprogram@wechat` | `<ag-miniprogram-frame device="ios-390">` | `375×812` or `390×844` (`750rpx` scale) |

For a responsive phone screen, use the plain product root with `data-mobile-layout="reflow"`, fluid width and rem text. Inspect the 320px captures at normal and double text size. The device elements above are for mockups and scale as a unit.

For a requested content viewport use the exact specified size and keep hardware outside the product. For an explicit device mockup use the device element as the board root. Omit dimensions and coordinates for native sizing and automatic spacing. Use separate boards for the two Duo postures. Use `orientation="landscape"` to rotate a phone or tablet. Keep hardware outside the artwork and let the frame draw cutouts, keys, hinges and straps. Watch faces supply their own time and controls. Android layout breakpoints `preset="medium"` and `preset="expanded"` keep their original sizes.

Use `design_list_packs` with the active `packIds` to obtain the applicable guidance. If the host omits guidance, read that pack's `packs/<id>/guidance.md` relative to the plugin root. Do not search the filesystem. When the studio loop is active, reference links in this guide are optional and the verification steps run once per actual deliverable.
