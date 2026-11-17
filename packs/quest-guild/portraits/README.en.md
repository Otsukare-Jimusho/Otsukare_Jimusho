# Quest Guild adventurer thumbnails

[한국어](README.md) | **English**

96×96 pixel transparent PNG portraits based on the existing adventurer sprites. They can be used for character selection, assignment lists, and battle status UI.

| File | Adventurer |
| --- | --- |
| scout.png | Scout |
| tinkerer.png | Tinkerer |
| mage.png | Mage |
| guardian.png | Guardian |

`portraits_atlas.png` is 192×192 pixels in a 2×2 layout. Starting from the top-left, the order is Scout, Tinkerer, Mage, Guardian. The `rect` values in `portraits.json` are `[x, y, width, height]` measured from the top-left of the sheet. Use Nearest filtering when rendering to keep pixel edges crisp when scaled up.

The prompt below was given to Codex's built-in ImageGen along with the existing adventurer sheet.

Use case: stylized-concept. Create a NEW 2D pixel-art RPG roster portrait atlas inspired directly by the four existing full-body adventurers in reference image 1. Reference Image 1 is for exact character design, palette, and order. Use the top row as character reference. Generate a 2 by 2 perfectly evenly spaced atlas of four head-and-shoulder close-up UI portraits, with portraits in the same character order row-major. Upper left: young tan scout with swept chestnut bangs from beneath a deep teal hood and a teal cloak clasp at the throat. Upper right: warm tan, brown-haired tinkerer with brass goggles pushed up on the forehead, amber undershirt and dark brown leather armor. Lower left: pale mage with white bangs, oversized deep-plum pointed wizard hat with a brass diamond buckle and a dark purple scarf, full hat visible. Lower right: brown hair peeking from a pale sage hood, sage cloak over gray plate shoulder armor with gold details. Match faces and equipment as precisely as possible. All four faces turn slightly screen right, eyes around same relative visual height. Authentic 16-bit JRPG at approximately 64x64 logical pixels per portrait with hard clean square pixel clusters, dark indigo outlines, disciplined shading, tremendously legible at thumbnail sizes, compact upper chest silhouette. No weapons, hats and hoods intact, natural shoulder silhouette with a clean bottom cut, no circle, background panel, borders, shadows, text, watermark or UI, true transparency. Each invisible quadrant has exactly one isolated portrait centered horizontally at x=25% or 75%, same head scale and chest baseline; art fully contained inside central 76% of its quadrant, leaving large gutters.
