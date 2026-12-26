# WeChat / Alipay MiniProgram Guidelines (`miniprogram@wechat`)

Use `<ag-miniprogram-frame>` (`375×812px` = `750rpx` baseline) with `data-platform="miniprogram"`.

## Non-Negotiable MiniProgram Rules

1. **Mandatory Top-Right Capsule Exclusion (`87×32px`):** The OS-rendered top-right Capsule (`••• | ◎`) is **always** pinned at `right: 7px; top: calc(--safe-top + 6px)` — even when `navigationStyle: "custom"` hides the standard nav bar. **NEVER place interactive buttons, search icons, share icons, badges, or trailing titles inside the top-right `104×44px` exclusion zone.** Always pad custom headers with `padding-right: var(--mp-capsule-exclusion-right)`.
2. **Responsive `rpx` Scaling:** Base design grid on `750rpx` (`1px = 2rpx` at `375px` width; use `calc(N * var(--rpx))` inside `@container`-enabled frames). Never hardcode `vw` units inside artboards.
3. **Native Navigation & Tab Bar Contract:**
   - Standard Navigation Bar: `44px` height below `--safe-top` (`44px`), centered `17px` Semibold title (<= 8 CJK chars so it never collides with left Back or right Capsule), single leading Back/Home action on non-root pages.
   - Bottom Tab Bar: `50px` height + `34px` bottom safe area (`84px` total), strictly **2–5 tabs** (`24×24px` icon + `10–11px` label). Do not invent a second stacked bottom tab bar.
4. **CJK Legibility & Touch Targets:** Maintain `>= 44×44px` touch targets, `15–16px` primary body copy with generous CJK line-height (`1.45–1.55`), and `11px` minimum floor (`10px` allowed only in Tab Bar).
5. **Fast, Shallow Task Flows:** MiniPrograms emphasize instant utility ("use and go") — keep navigation depth `<= 5` pages, avoid heavy multi-step onboarding walls, and respect WeChat/Alipay native half-screen action sheets (`border-radius: 12px 12px 0 0`) and lightweight toast feedback.
