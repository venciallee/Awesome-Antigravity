# Maps & Geographic Visuals Playbook

Use this playbook when designing geographic dashboards, regional choropleths, transit/route diagrams, store-locator overlays, or deck slides centered on spatial data—strictly **offline** (zero external map tile CDNs under Antigravity's `default-src 'none'` CSP).

## 1. Choose the Right Map Abstraction

- **Stylized Vector / Schematized Map (Best for Decks & Editorial Infographics)**: Clean inline `<svg>` with simplified regional polygons, crisp `1px` borders, muted land/water neutrals (`#F1EFEA` land, `#E6ECF0` water), and 1–2 focal data layers (choropleth fills or proportional circles).
- **Tile-Grid / Cartogram Map (Best for Equal-Weight Regional KPIs)**: Square or hex-grid cartograms (e.g., 50 US states or regional hubs) eliminate geographic area bias, keep every label crisp and collision-free, and stay lightweight in SVG.
- **Schematic Transit / Corridor Diagram (Best for Logistics & Mobility)**: Octilinear (`0°/45°/90°`) route lines with uniform station nodes (`6–8px`), clear interchange rings, and non-overlapping callout labels.
- **Interactive UI Map Placeholder (Best for Mobile/Web Store Locators)**: When real map tiles are required in production (MapKit / Google Maps / Mapbox), render a crisp stylized vector street-grid backdrop inside `<ag-image-slot>` or local SVG layer with real interactive pins, bottom-sheet cards, and floating search/filter controls on top.

## 2. Cartographic Craft & Legibility Rules

1. **Sequential vs. Diverging Palettes**: Use perceptually uniform OKLCH sequential ramps (4–6 discrete classes) for magnitude data (`Revenue`, `Density`) and a clear diverging palette with a neutral midpoint for +/- change (`YoY Delta`).
2. **Zero Label Collisions**: Label only the top focal regions directly on the map (`>= 12px` on web/print, `>= 14px` on `1280×720` slides); move dense secondary breakdowns into an adjacent sorted bar list or legend table.
3. **Always Include a Legend & Units**: Show exact scale bounds, units, and a `"No data"` swatch whenever regions have missing values.
4. **Never Invent Fake Coastlines**: If high-accuracy geographic boundaries are needed and no local GeoJSON/SVG asset exists in the workspace, either ask the user to supply local boundary data or use a clean labeled hex/tile cartogram instead of distorting coastlines by hand.
