# Apple Design Philosophy & Liquid Glass Craft Reference

> **Live Source of Truth**: Bind `packs/apple-ios@26-liquid-glass` (which inherits `packs/apple-ios-base`) in `.design/canvas.json` so all `IOS-CRAFT-*` and `VLM-APPLE-*` rules execute automatically.

## 1. Core Apple Design Pillars

1. **Hierarchy (Content-First Deference)**: UI chrome recedes so the user's content—photos, lists, charts, messages—owns the focal stage. Never box every group in heavy borders or drop shadows.
2. **Harmony (Concentricity & Hardware Continuity)**: Nested corner radii MUST share a geometric center with their parent container and the device display corners:
   ```text
   r_inner = max(8px, r_outer - padding)
   ```
   Example: a card with `24px` radius and `12px` padding contains an inner media tile with `12px` radius (`max(8, 24 - 12)`), never an arbitrary mismatched `4px` or `20px`.
3. **Consistency & Fluid Direct Manipulation**: Familiar system chrome, physics-grounded spring curves (`linear()` spring tokens from `tokens.css`), and direct tactile feedback.

## 2. iOS 26 Liquid Glass Rules (Two-Plane Architecture)

- **Two-Plane Z-Separation**:
  - **Content Layer (Plane 1, Opaque)**: Lists, cards, photos, forms, and editorial content remain crisp opaque semantic surfaces (`--ios-bg-primary`, `--ios-bg-secondary`). **NEVER apply Liquid Glass to content cards or list cells.**
  - **Functional Controls Layer (Plane 2, Floating Glass)**: Navigation bars, floating tab bars, toolbars, and action pills float above content using translucent Liquid Glass (`.regular`, `.clear` over rich media, or `.tint` for primary CTAs).
- **Strict Single-Plane Blur (NO Glass-on-Glass)**:
  - NEVER stack a `backdrop-filter: blur(...)` control on top of another `backdrop-filter: blur(...)` bar or container.
  - Scroll-edge transitions beneath `<ag-ios-navbar>` or `<ag-ios-tabbar>` MUST use a **pure soft gradient fade** (`linear-gradient`) without a second `backdrop-filter`.
- **Legibility & Accessibility**: Provide a `prefers-reduced-transparency` opaque fallback token and maintain `>= 4.5:1` contrast for control labels over scrolling backgrounds.

## 3. 12-Point "Apple-Grade vs. Fake-iOS" Checklist

| Check | Authentic Apple Craft | Fake-iOS Anti-Pattern (Block) |
|---|---|---|
| **Chrome Layer** | Floating capsule controls (`<ag-ios-tabbar>`, `<ag-ios-navbar>`) over scrolling content | Solid full-width web header with hamburger menu |
| **Radii** | Concentric radius chain (`r_inner = max(8px, r_outer - p)`) | Arbitrary mismatched `rounded-md` inside `rounded-3xl` |
| **Lists** | Inset grouped lists (`16pt` margin, `1px`/`0.5px` inset hairline separators) | Individual bordered cards with heavy drop shadows per row |
| **Typography** | Optical tracking (`Display` tight negative tracking at `>=20pt`, `Text` slightly open) | Flat `0px` letter-spacing across all sizes or Inter/Roboto on iOS |
| **Icons** | Uniform-weight optical icons aligned to text cap-height (`SF Symbols` aesthetic) | Mixed stroke/fill icon sets or raw emojis (`🔥🚀`) |
| **Dark Mode** | True black/elevated charcoal step-ups (`#000` -> `#1C1C1E` -> `#2C2C2E`) | Inverted gray web theme with dark drop shadows |
| **Motion** | Spring easing curves (`--spring-snappy`, `--spring-smooth`) | Linear or slow ease-in-out web fades |
| **Copy** | Action-verb buttons (`"Save Draft"`, `"Delete Photo"`), sentence case | Generic `"OK"`, `"Submit"`, `"Click Here"` |
