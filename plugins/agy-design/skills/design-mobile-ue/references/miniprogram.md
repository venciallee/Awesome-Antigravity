# WeChat & Alipay MiniProgram UE Reference

> **Live Source of Truth**: Activate `packs/miniprogram@wechat` in `.design/canvas.json` and wrap every screen in `<ag-miniprogram-frame>`.

## 1. Mandatory Top-Right Capsule Exclusion Zone (P0 Rule)

Every WeChat and Alipay MiniProgram renders an OS-controlled **Menu Capsule Button** (`••• | ◉`) pinned to the top-right corner of the navigation bar—even when `navigationStyle: "custom"` is enabled:

- **Dimensions**: `87 × 32 px` (`174 × 64 rpx`)
- **Position**: `right: 7px` (or `10px` on some devices), `top: calc(var(--safe-top) + 4px)`
- **Forbidden Zone**: The entire top-right rectangle `right: 0..104px`, `top: 0..calc(var(--safe-top) + 44px)` is **strictly off-limits** for user icons, search buttons, share buttons, or overflowing page titles.
- **Design Pattern**: Place primary top actions on the **left** (Back / Home pill matching the `32px` capsule height) or inside the scrollable content header below the `44px` navigation bar. Align custom nav bar content vertically with the capsule's `32px` centerline (`height: 44px`, `padding-right: var(--ag-capsule-right-inset)`).

## 2. Viewport & `750rpx` Responsive Scaling

- **Baseline Width**: MiniPrograms define `750rpx = 100% viewport width`. On canonical `375×812` (`ios-375`), `2rpx = 1px`; on `390×844` (`ios-390`), `1rpx = 0.52px`.
- **Starter Token**: `<ag-miniprogram-frame>` exposes `--rpx: calc(100cqw / 750)` plus `--safe-top`, `--safe-bottom` (`34px` on notched iOS), `--ag-nav-height` (`44px`), and `--ag-capsule-right-inset` (`104px`).
- **Typography**: Avoid scaling body font sizes purely with `rpx` on huge screens; prefer crisp logical `px` (`17px` nav title, `16px` section header, `14–15px` body, `12px` secondary caption, `>= 11px` hard floor) while using `rpx` or `4px/8px` multiples for spacing and cards.

## 3. Navigation, Tab Bar & Ecosystem Idioms

- **Native Tab Bar**: 2–5 top-level tabs, `50px` content height + `var(--safe-bottom)` safe-area padding (`84px` total on iOS). Never exceed 5 tabs or cram badges on every tab.
- **Page Hierarchy**:
  - Root tab pages show **no** back arrow on the top-left.
  - Sub-pages pushed onto the stack show a left Back chevron (`<`).
  - Deep-linked / shared landing pages with stack depth 1 show a Home icon so users are never stranded.
- **Visual Craft**: Crisp neutral page canvas (`#F7F7F7` light / `#111111` dark), clean white grouped cards (`#FFFFFF` / `#1C1C1E`, `12px` radius, `12px` horizontal outer gutter), high-contrast primary brand CTA (`>= 44×44px`), and clear bottom sticky action bars (e.g., e-commerce cart/buy bar) that pad cleanly above `var(--safe-bottom)`.
- **Anti-Patterns**: Never put a hamburger drawer or right-aligned action icon under the Capsule; never use external browser URL bars; never forget bottom safe-area padding on fixed purchase/submit footers.
