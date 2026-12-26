# Responsive Table-Safe HTML Email Playbook

Email clients (Apple Mail, Gmail Web/Mobile, Outlook Desktop/Word engine) strip or break modern CSS Grid, Flexbox, CSS custom properties, and external web fonts. Follow strict email-safe engineering rules whenever the user asks for an HTML email, newsletter, or transactional notification.

## 1. Layout & Markup Constraints

- **Container Width**: `600px` centered outer shell (`max-width: 600px; width: 100%;`) inside a full-width neutral backdrop table.
- **Table-Based Structural Layout**: Use `role="presentation" cellpadding="0" cellspacing="0" border="0"` HTML `<table>` rows/cells for headers, hero blocks, multi-column cards (max 2 columns stacking cleanly on mobile), and footers—never rely on CSS Grid or `position: absolute`.
- **Inline Critical Styles**: Inline every color, font-family, font-size, line-height, padding, and border directly on `<td>`, `<a>`, `<h1>`, and `<p>` elements (keep only `@media only screen and (max-width: 600px)` stacking helpers in `<style>`).
- **Hidden Preheader**: Include a crisp 40–90 char preheader preview snippet right after `<body>` (`display: none; max-height: 0; overflow: hidden;`).

## 2. Typography, CTAs & Dark Mode Resilience

- **Bulletproof System Font Stack**: `-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif` (or `"Georgia", serif` for editorial newsletters), body `15–16px` (`line-height: 1.55`), headings `22–28px`.
- **Bulletproof CTA Buttons**: Style the `<a>` inside a colored `<td>` with explicit `padding: 12px 24px`, `border-radius`, `display: inline-block`, and high-contrast text (`>= 4.5:1`). Avoid `background-image` buttons.
- **Images & Placeholders**: Always declare explicit `width`, `height`, `alt`, and `style="display:block; border:0; max-width:100%;"`. Use local `.design/assets/images/` or `<ag-image-slot>` during design review (never broken remote links).
- **Dark Mode Safety**: Use transparent PNG/SVG logos with readable strokes or light-pill backing so dark-mode email clients don't swallow dark wordmarks.
- **Footer Essentials**: Include realistic sender identity (`Acme Inc., 123 Market St, Example City`) and clear unsubscribe/preferences links for marketing emails.
