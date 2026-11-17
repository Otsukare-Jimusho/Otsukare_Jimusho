# 퀘스트 길드 모험가 썸네일

**한국어** | [English](README.en.md)

기존 모험가 스프라이트를 참고한 96×96 픽셀 투명 PNG 초상화입니다. 캐릭터 선택, 배정 목록, 전투 상태 UI에 사용할 수 있습니다.

| 파일 | 모험가 |
| --- | --- |
| scout.png | 정찰자 |
| tinkerer.png | 기술자 |
| mage.png | 마법사 |
| guardian.png | 수호자 |

`portraits_atlas.png`는 192×192 픽셀, 2×2 구성입니다. 좌상단부터 정찰자, 기술자, 마법사, 수호자 순입니다. `portraits.json`의 `rect`에는 시트 왼쪽 위 기준의 `[x, y, width, height]`가 들어 있습니다. 출력 시 Nearest 보간을 사용하면 확대해도 픽셀 경계가 선명합니다.

아래 프롬프트를 기존 모험가 시트와 함께 Codex 내장 ImageGen에 입력했습니다.

Use case: stylized-concept. Create a NEW 2D pixel-art RPG roster portrait atlas inspired directly by the four existing full-body adventurers in reference image 1. Reference Image 1 is for exact character design, palette, and order. Use the top row as character reference. Generate a 2 by 2 perfectly evenly spaced atlas of four head-and-shoulder close-up UI portraits, with portraits in the same character order row-major. Upper left: young tan scout with swept chestnut bangs from beneath a deep teal hood and a teal cloak clasp at the throat. Upper right: warm tan, brown-haired tinkerer with brass goggles pushed up on the forehead, amber undershirt and dark brown leather armor. Lower left: pale mage with white bangs, oversized deep-plum pointed wizard hat with a brass diamond buckle and a dark purple scarf, full hat visible. Lower right: brown hair peeking from a pale sage hood, sage cloak over gray plate shoulder armor with gold details. Match faces and equipment as precisely as possible. All four faces turn slightly screen right, eyes around same relative visual height. Authentic 16-bit JRPG at approximately 64x64 logical pixels per portrait with hard clean square pixel clusters, dark indigo outlines, disciplined shading, tremendously legible at thumbnail sizes, compact upper chest silhouette. No weapons, hats and hoods intact, natural shoulder silhouette with a clean bottom cut, no circle, background panel, borders, shadows, text, watermark or UI, true transparency. Each invisible quadrant has exactly one isolated portrait centered horizontally at x=25% or 75%, same head scale and chest baseline; art fully contained inside central 76% of its quadrant, leaving large gutters.
