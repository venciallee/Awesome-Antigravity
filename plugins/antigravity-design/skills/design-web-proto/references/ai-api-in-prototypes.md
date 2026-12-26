# Simulating AI / LLM Experiences in Local Prototypes

Antigravity Design runs **100% locally under strict `default-src 'none'` CSP**—prototypes NEVER call remote LLM APIs, NEVER embed API keys, and NEVER rely on hosted proxy globals. Instead, prototype AI-powered interfaces (chat copilots, inline editors, semantic search, agent workflows, voice/summary cards) with **rich local deterministic simulation**.

## 1. Deterministic Fixture Engine Pattern

Build a compact local responder inside the prototype script:
- **Intent Matching**: Match user prompts against 4–6 domain keyword rules plus a thoughtful default fallback so *any* typed query produces a realistic, contextual response rather than a dead button.
- **Simulated Streaming**: Stream tokens chunk-by-chunk (`setTimeout` / `requestAnimationFrame`, 15–35ms cadence) with a realistic brief thinking/tool-call phase (`400–800ms`) and a working **Stop generating** control.
- **Structured Tool-Call & Citation UX**: Render authentic intermediate states—collapsed tool chips (`"Searched 14 docs"`), expandable sources, inline diff previews, accept/reject action buttons, and regenerate/thumbs feedback states.

## 2. Prototyping Edge & Failure States

Expose an `aiState` control in `.design/tweaks.json` (`"ready" | "streaming" | "tool-approval" | "rate-limited" | "offline"`) so stakeholders can review:
- **Permission / Approval Gates**: Clear confirmation cards before simulated destructive actions.
- **Uncertainty & Refusal Copy**: Calm, helpful recovery states when a query is out of scope or offline.
- **Reduced Motion**: When `prefers-reduced-motion: reduce` is active, render complete responses immediately without distracting pulsing cursors or shimmer loops.

## 3. Privacy & Safety Invariant

Use strictly invented sample data (`Acme Corp`, `example.com`, generic ticket IDs like `PROJ-104`). Never paste real user emails, API tokens, or proprietary company logs into prototype fixtures.
