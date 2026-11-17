# Quest Guild pixel assets

[한국어](README.md) | **English**

Assets for a 2D game that represents AI agents as adventurers and the subtasks within a single quest as monsters.

| Group | Assets | Spec |
| --- | --- | --- |
| Adventurers | Scout, Tinkerer, Mage, Guardian. Idle and attack poses for each | 8 × 96×96 RGBA PNG |
| Extra adventurer poses | Cast (`cast`), hurt (`hurt`), cheer (`cheer`), and sleep (`sleep`) for the same four | 16 × 96×96 RGBA PNG |
| Summons | Scout's Wind Fox, Tinkerer's Clockwork Crab, Mage's Rune Owl, Guardian's Shield Turtle. Idle pose (`sprites/summons/`) | 4 × 96×96 RGBA PNG |
| Monsters | Investigation Slime, Implementation Golem, Testing Moth, Documentation Book Mimic | 4 × 96×96 RGBA PNG |
| Effects | Slash, hit, defeat smoke, completion sparkle | 4 × 96×96 RGBA PNG |
| Dungeon | Guild battle room with open space left for characters | 1 × 576×384 PNG |

Individual images are in `sprites/`, and sprite sheets are in `atlases/`. In the adventurer sheet, the top row is the idle pose and the bottom row is the attack pose. In the extra pose sheet (`atlases/adventurer_poses.png`, 384×384), the columns from left to right are Scout, Tinkerer, Mage, and Guardian, and the rows from top to bottom are cast, hurt, cheer, and sleep. The summon sheet (`atlases/summons.png`, 384×96) is, from left to right, Wind Fox, Clockwork Crab, Rune Owl, and Shield Turtle. Its anchor is `[48, 84]`, the same as the adventurers, and the owl is drawn 12 pixels higher because it is floating. The monster and effect sheets are a single row.

In `sprites.json`, `rect` is the pixel position and size `[x, y, width, height]` measured from the top-left of the sheet. `origin` is the placement anchor inside the frame. Adventurers and monsters are placed by the foot anchor `[48, 84]`, and effects by the center `[48, 48]`. Use Nearest texture filtering and integer scaling to keep pixel edges crisp.

A single quest can be represented as a single dungeon battle. Place a monster for each subtask, and put the agent handling that task next to its monster. Work running in parallel is shown in the same battle room at the same time. Use the attack pose and hit effect while a task is in progress; when the completion event arrives, show the defeat smoke and remove the monster. When the whole quest is done, show the completion sparkle.

Adventurer poses and battle effects are each separate still frames. See `PROMPTS.md` for the prompts used to generate the images.

## License

The images (PNG) in this folder are licensed under [CC BY 4.0](LICENSE). The same license applies to the images in past commits.

- You may use, modify, and redistribute them for any purpose, including commercial use, as long as you give attribution. Example: `Quest Guild Asset Pack by Otsukare_Jimusho (Otsukare Jimusho), CC BY 4.0`
- You can choose the license for modified art or for packs that use this art. Please keep the attribution and a note of any changes.

`manifest.json`, `sprites.json`, `portraits/portraits.json`, `PROMPTS.md`, and the README files are licensed under the [MIT License](../../LICENSE) in the repository root.
