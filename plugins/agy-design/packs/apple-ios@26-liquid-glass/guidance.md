# iOS 26 Liquid Glass

Extends `apple-ios-base`. Set `data-ios-version="26"` on the device frame.

- Keep text, tables and list rows on opaque semantic surfaces. Use glass for floating navigation and controls, with one backdrop filter per plane. Use a gradient alone for scroll edge fades. Keep areas between floating controls transparent to taps.
- Use regular glass for tools over text. Use clear only over media with a contrast scrim when needed. Limit prominent tint to one primary action in a bar or sheet. Provide opaque alternatives for reduced transparency.
- Match nested corners to the inset. Follow the product’s existing control silhouette. Keep a repeated control in the same place across state changes.
- Let the content decide the emphasis. A featured image or a single measurement can lead a showcase. In a working view keep the object being read or edited and its next action visible together. Check contrast over the lightest and darkest scroll positions.
