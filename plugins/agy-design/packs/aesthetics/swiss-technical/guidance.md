# Swiss Technical — High-Density Grid (`swiss-technical`)

A precision modernist aesthetic engineered for observability dashboards, financial terminals, developer tools, and dense analytical workspaces.

## Aesthetic Invariants

1. **Exposed 1px Hairline Structural Grid:** Organize KPIs, charts, and tables inside crisp `1px` grid cells (`.ag-st-grid` / `.ag-st-cell` using `--st-grid-line`) rather than floating rounded pill cards with blurry drop shadows. Keep corner radii disciplined (`0px`, `2px`, or `4px`).
2. **Tabular-Nums KPI Hierarchy:** Every numeric KPI, delta percentage, latency figure, and table column MUST set `font-variant-numeric: tabular-nums` and align decimals cleanly. Pair tight bold neo-grotesque KPI values (`28px / -0.03em`) with uppercase `11px` monospace labels (`+0.06em` tracking).
3. **Strict Neutral Surfaces:** Default `~92%` of viewport pixels to crisp neutral whites/grays (`#FFFFFF` / `#F7F7F8` Light; `#0A0A0C` / `#121216` Dark). Never decorate headers with background gradients, glass blur, or ornamental illustrations.
4. **Restrained Semantic Status Signals:** Color carries strict operational meaning only: Cobalt (`--st-accent`) for selection/focus, Emerald (`--st-signal-green`) for healthy/up, Amber (`--st-signal-amber`) for degraded/warning, Swiss Red (`--st-signal-red`) for incident/critical. Always pair status dots with text labels (`Differentiate Without Color`).
5. **High Information Density Without Cramping:** Maintain crisp `12px` cell padding, consistent baseline alignment across adjacent columns, and clear horizontal scanlines so dense 8–12 panel telemetry screens stay instantly readable.
