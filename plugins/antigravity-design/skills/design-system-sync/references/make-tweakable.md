# Making Designs Tweakable (`.design/tweaks.json` & `@layer tweaks`)

Use `.design/tweaks.json` and `<ag-tweaks-panel>` to let users adjust colors, typography, radii, density, copy presets, and layout variants live at **zero LLM token cost**—replacing fragile HTML comment rewriting and `localStorage`.

## 1. Canonical `.design/tweaks.json` Schema

```json
{
  "$schema": "antigravity-design/tweaks/v1",
  "version": 1,
  "controls": [
    {
      "key": "accentColor",
      "label": "Brand Accent",
      "type": "color",
      "cssVar": "--color-accent",
      "value": "#D97757",
      "default": "#D97757"
    },
    {
      "key": "cardRadius",
      "label": "Card Radius",
      "type": "range",
      "cssVar": "--radius-card",
      "unit": "px",
      "min": 0,
      "max": 28,
      "step": 2,
      "value": 16,
      "default": 16
    },
    {
      "key": "density",
      "label": "Density",
      "type": "segmented",
      "dataAttr": "data-density",
      "options": ["compact", "comfortable", "spacious"],
      "value": "comfortable",
      "default": "comfortable"
    },
    {
      "key": "navLayout",
      "label": "Navigation",
      "type": "select",
      "dataAttr": "data-variant-nav",
      "options": ["floating-tab", "classic-tab", "sidebar"],
      "value": "floating-tab",
      "default": "floating-tab"
    },
    {
      "key": "showMetrics",
      "label": "Show KPI Strip",
      "type": "toggle",
      "dataAttr": "data-show-metrics",
      "value": true,
      "default": true
    }
  ]
}
```

## 2. Binding Rules Inside Artboards

1. **CSS Variable Controls (`cssVar`)**: Reference the token inside `@layer board` (`background: var(--color-accent); border-radius: var(--radius-card);`). The canvas runtime applies live overrides in `@layer tweaks` without rewriting board HTML.
2. **Attribute / Variant Controls (`dataAttr`)**: Style structural variants cleanly with attribute selectors on the board root (e.g., `:host([data-density="compact"]) .list-row { padding: 8px 12px; }` or `[data-show-metrics="false"] [data-ue-id="kpi-strip"] { display: none; }`).
3. **Eager Persistence**: Every slider drag or swatch click persists eagerly to `.design/tweaks.json` via the app-only `design_app_apply_ops` tool—zero `localStorage`, survives view reloads cleanly, and hides completely when the toolbar Tweaks toggle is off.
4. **Proactive Defaults**: Even when the user doesn't explicitly ask for tweaks, expose 3–5 high-leverage controls (accent color, corner radius or density, surface mode, and 1 structural/scenario variant) so they can explore effortlessly.
