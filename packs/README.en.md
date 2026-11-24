# Making an asset pack (contract v1)

[한국어](README.md) | **English**

A single asset pack can replace Otsukare Jimusho's entire game screen and UI skin. Switching packs requires no code changes. When an event arrives, each pack plays the effects defined in its `manifest.json`.

```
packs/
  quest-guild/          Default pack (included in the repository)
    manifest.json
    sprites/ portraits/ ui/ ...
  <your pack id>/       Packs downloaded from a store, etc. (in .gitignore)
```

- **Pack id**: Must match the folder name. Lowercase letters, digits, and `-` only, 64 characters or fewer.
- **Choosing a pack**: Put `{ "pack": "<id>" }` in `data/settings.json`, or run with `JIMUSHO_PACK=<id>`, then restart the server.
- **Validation**: The server checks the pack at startup.
  - On a fatal error (parse failure, contract version mismatch, id mismatch, empty required section), it prints a warning and falls back to the default pack.
  - Entries with missing files or invalid names are skipped, and the rest of the pack is still used. Warnings appear in the server console as `[pack:<id>]`.
- **Paths**: All file paths are relative to the pack folder and separated by `/`. Paths outside the pack folder (`..`) and absolute paths are rejected.

## manifest.json structure

| Key | Required | Description |
|---|---|---|
| `id`, `name`, `version`, `author` | `id` required | `id` must match the folder name |
| `contract` | Required | `1` |
| `sampling` | | `nearest` (default, pixel art) or `smooth` |
| `sprites` | Required | Sprite key → file |
| `heroes` | Required | Character id → name and sprite keys |
| `monsters` | Required | Monster key → sprite key and name |
| `states` | | Persistent look per agent state |
| `events` | | cue → effect steps |
| `scene` | | Background and placement reference |
| `ui` | | Button, panel, top bar, map, room card & room names, and logo skin |

See [`quest-guild/manifest.json`](quest-guild/manifest.json) for a full example.

> **Multilingual:** Values shown on screen (`name`, monster `name`, logo `alt`, and the `text` of badges and effects) can be a string or a per-language object. Example: `"name": { "ko": "조사 슬라임", "en": "Investigation Slime" }`. The screen picks the current language → `en` → `ko`, in that order; a plain string is used as-is regardless of language.

### sprites

```json
"fx.slash": { "src": "sprites/effects/slash.png", "size": [96, 96], "origin": [48, 48] },
"fx.spark": { "src": "sprites/effects/spark_sheet.png", "frames": 6, "fps": 12, "loop": false }
```

- Key names are up to you (prefixes like `hero.*` and `fx.*` are just a convention).
- The default frame is 96×96, and the screen draws it at a near-integer scale that fits the scene size.
  - Heroes and monsters are drawn aligned to the foot anchor (48, 84).
  - Effects are drawn aligned to the center (48, 48).
- If `frames` is 2 or more, the image is treated as a horizontal sprite sheet and advanced at `fps`.
  - With `loop: true` it repeats; otherwise it plays once and stops on the last frame.
  - Portraits and the logo must be single images.

### heroes (characters)

Character ids are free-form. Users can pick any character in the pack regardless of the job, and there is no limit on how many characters a pack has.

```json
"scout": { "name": { "ko": "정찰자", "en": "Scout" }, "aliases": ["researcher"], "idle": "hero.scout.idle", "attack": "hero.scout.attack", "portrait": "portrait.scout", "strikeFx": "fx.slash" }
```

- `name` (optional): Name shown in the character picker. Defaults to the id.
- `aliases` (optional): Other ids that point to this character (array of strings). List a built-in job id (`researcher`, `analyst`, `developer`, `writer`) to suggest this character when that job is picked; agents saved under the old contract (job id = character key) are also drawn with it. Default pack: scout = `researcher`, mage = `analyst`, tinkerer = `developer`, guardian = `writer`.

- `idle`, `attack`: Idle pose and attack pose
- `portrait`: Head-and-shoulders portrait (96×96) used on party cards, the hire dialog, and terminal titles
- `strikeFx`: Per-character hit effect, referenced in event steps as `"$hero.strikeFx"`
- Extra poses (optional): `cast` (casting, thinking), `hurt` (taking a hit), `cheer` (cheering), `sleep` (sleeping). Used by a `states` `pose` or an event `pose` step. Poses without art are drawn with the idle pose.
- `summon` (optional): Summon sprite. While at least one subagent (`SubagentStart` to `SubagentStop`) is working, it stands small behind the hero, with `×N` added when there are two or more. The engine handles the appear and disappear animations. If omitted, nothing is shown. Referenced in event steps as `"$hero.summon"`.

Characters the pack doesn't define (by key or alias) are drawn with the first entry in `heroes`.

### monsters (contract keys: subtask types)

| Key | When it appears |
|---|---|
| `investigation` | Reading, searching, web research |
| `implementation` | Editing code, general commands |
| `testing` | Test, build, and lint commands |
| `documentation` | Writing documents (.md, .txt, etc.) |

```json
"investigation": { "sprite": "monster.investigation", "name": "Investigation Slime" }
```

`name` is used on the monster's name plate and tooltip. It can be a per-language object (`{ "ko": …, "en": … }`). Keys the pack doesn't define are drawn with the first entry in `monsters`.

### states (persistent look)

A look that is restored as-is even after a page refresh. State keys are `offline`, `booting`, `idle`, `working`, and `waiting`.

```json
"waiting": { "pose": "idle", "motion": "bobFast",
  "badge": { "permission": { "text": "❗" }, "question": { "sprite": "badge.question" }, "default": { "text": "❗" } } }
```

- `pose`
  - `idle`, `attack`, `cast`, `hurt`, `cheer`, `sleep`: Hold that pose (the idle pose if the hero has no art for it)
  - `attackLoop`: Alternate between the idle and attack poses
- `motion`: `none`, `bob`, `bobFast`, `blink`, `dim` (grayscale)
- `badge`: Badge over the hero's head.
  - Format is `{ "sprite": key }` or `{ "text": "❗" }`; pick `bubble` (speech bubble, default) or `plain` (text only) with `style`.
- `byAction`: Within the same state, overrides `pose`, `motion`, and `badge` by the kind of action currently in progress.
  - Keys: `think` (thinking), `read`, `search`, `write`, `run`, `delegate` (handed to a summon), `ask`, `other`, `fail` (right after a failure), `skip` (question skipped), `compact` (compacting memory)
  - Example: even while working, use the cast pose instead of attacking when thinking or compacting

```json
"working": { "pose": "attackLoop", "byAction": { "think": { "pose": "cast" }, "compact": { "pose": "cast" } } }
```
  - In `waiting`, you can set these separately per wait kind (`permission`, `question`, `plan`, `elicitation`); `default` is used otherwise.

### events (one-off effects)

The server sends every hook and app event as a `cue`. The pack lists the steps to play for each cue name.

```json
"events": {
  "UserPromptSubmit": [ { "do": "monster", "op": "spawn", "motion": "pop" } ],
  "PreToolUse": {
    "default": [ { "do": "strike" }, { "do": "fx", "sprite": "$hero.strikeFx", "at": "monster", "delay": 620 } ],
    "think": []
  }
}
```

- If the value is an array, it is used for every variant.
- If the value is an object, the `variant` key is looked up first, then `default`. If neither exists, nothing happens.
- Nothing plays while the `Motion: minimal` option is on.

#### cue list

Hooks that change state

| cue | variant | Meaning |
|---|---|---|
| `SessionStart` | `startup`, `resume`, `clear`, `compact`, `fork` | Agent session ready |
| `UserPromptSubmit` | | Quest started. Monster appears |
| `PreToolUse` | `read`, `search`, `write`, `run`, `delegate`, `ask`, `think`, `other` | Right before a tool is used (attack) |
| `PostToolUse` | | Tool succeeded |
| `PostToolUseFailure` | `fail`, `interrupt`, `skip` | Tool failed, Esc interrupt, question skipped or plan rejected (`skip`) |
| `PermissionRequest` | `permission` | Permission dialog shown → waiting for confirmation |
| `PermissionDenied` | `denied` | Auto mode automatically denied a tool call |
| `Elicitation` | `form`, `url`, etc. (`mode`) | External tool (MCP) requests input → waiting for confirmation |
| `ElicitationResult` | `accept`, `decline`, `cancel` | External tool input finished |
| `Notification` | `permission`, `elicitation`, `idle`, `other` | Notification |
| `PreCompact`, `PostCompact` | `manual`, `auto` | Conversation memory compaction starts / ends |
| `SubagentStart` | Summon type (`agent_type`) | Summon (subagent) called |
| `TaskCreated`, `TaskCompleted` | | To-do added / completed (quest card progress) |
| `CwdChanged` | | Working directory moved |
| `Stop` | `review`, `noTask` | Run finished. `review` (defeat) if there was a quest |
| `StopFailure` | | Run failed due to an API error |
| `SubagentStop` | Summon type (`agent_type`) | Summon (subagent) finished its mission |
| `SessionEnd` | `clear`, `resume`, `logout`, `prompt_input_exit`, `other` | Session ended |

Receive-only hooks (do not change state)

| cue | variant |
|---|---|
| `PostToolBatch`, `WorktreeRemove`, `UserPromptExpansion`, `MessageDisplay`, `InstructionsLoaded`, `ConfigChange`, `TeammateIdle`, `Setup` | None |

App events

| cue | variant | Meaning |
|---|---|---|
| `app.summon` | | Clock in (process started) |
| `app.offline` | `dismissed`, `crashed` | Clocked out or exited abnormally |
| `app.confirm` | | Reward for reviewing a result |
| `app.interrupt` | | Cleans up a quest that stopped without a hook (Esc, stop button, deny). If it arrives as a hook, it is `PostToolUseFailure` `interrupt` |

#### Steps (primitives)

Every step can take `delay` (ms) and `when`. `when` is the name of a `ctx` field; prefix it with `!` for the opposite condition (e.g. `"monsterChanged"`, `"!monsterChanged"`).

| `do` | Parameters | Description |
|---|---|---|
| `fx` | `sprite` or `text`, `at`: `hero`/`monster` (default)/`summon` (hero position if there is no summon), `motion`: `pop`/`smoke`/`rise`/`none`, `offsetY` (px, negative is up) | One-off effect at the target position |
| `strike` | `duration` (default 550) | Hero steps forward in the attack pose |
| `projectile` | `sprite` or `text`, `from`/`to`: `hero`/`monster`, `duration` (default 650) | Fire a projectile |
| `react` | `target`: `monster` (default)/`hero`/`summon`, `motion`: `shake` | Hit shake |
| `monster` | `op`: `spawn`/`swap`/`despawn`, `motion`: `pop`/`smoke` | Monster appear, swap, and exit effects |
| `pose` | `pose`: `idle`/`attack`/`cast`/`hurt`/`cheer`/`sleep`, `duration` (default 700) | Hero briefly takes that pose, then returns to the state pose. Skipped if there is no art |

Placeholders you can use in values

- `$icon`: Current action icon (emoji). Changes per tool in `PreToolUse`.
- `$hero.strikeFx`: The hero's `strikeFx`
- `$hero.summon`: The hero's `summon`
- `$monster.sprite`: The current monster sprite

`ctx` sent with each cue

- `tool`: Tool name
- `icon`: Action icon
- `monster`: Monster key
- `monsterChanged`: Whether this tool call changed the monster

If a sprite is missing, `text` is used instead; if both are missing, the step is skipped. Unknown `do` values are ignored.

### scene

```json
"scene": { "background": "ui/field-bg.png", "size": [1774, 887], "grassTop": 42, "houseRight": 26 }
```

- `background`: The background laid across the whole page.
- `size`: The background's aspect ratio.
- `grassTop`: Height (% of the image) where the grass that units can stand on begins.
- `houseRight`: Right edge (% of the image) of the guild building (click it to hire).
- `questBoard` (optional): Quest board art drawn over the board in the background, `{ "src": "ui/quest-board.png", "rect": [x, y, width, height] }`. `rect` is in % of the image; the art is fitted into it keeping its aspect ratio. Clicking that spot opens the quest list. Without it, a 📜 box appears next to the guild.
- `byLang` (optional): Uses a different background per language, for when the art itself contains language, such as sign lettering. Values you leave out fall back to the default values.

```json
"byLang": { "en": { "background": "ui/field-bg.en.png", "size": [1690, 931], "grassTop": 43, "houseRight": 28 } }
```

### ui (skin)

9-slice images are drawn with CSS `border-image`. `slice` is the `border-image-slice` value and `width` is the `border-image-width` value.

```json
"panel":  { "src": "ui/panel-frame.png", "slice": "80 fill", "width": "20px" },
"topbar": { "src": "ui/topbar-frame.png", "slice": "40 60 50 440 fill", "width": "20px 30px 25px 220px" },
"buttons": { "default": { "src": "ui/buttons/default.png", "slice": "24 22 fill", "width": "9px 8px" }, "...": {} },
"map":    { "src": "ui/unfolded-map-bg.png" },
"room": {
  "frame": { "src": "ui/panel-frame.png", "slice": "80 fill", "width": "14px" },
  "names": { "ko": { "map": "길드 지도" }, "en": { "map": "Guild Map" } }
},
"logo": { "src": "ui/logo.png", "alt": "Otsukare Jimusho" }
```

- `map` (optional): background image of the map popup. It is stretched to fit the popup, so an aspect ratio near 3:2 is recommended (default pack: 1536×1024).
- `room` (optional): matches the rooms on the map screen and their names to the pack's theme. Without it the app keeps its default look (wooden sign cards, "🗺 Map", "Lobby").
  - `frame` (optional): room card border, the same 9-slice shape as `panel`. When set, cards use this border instead of the wooden sign (CSS variables `--skin-room`, `--skin-room-slice`, `--skin-room-width`).
  - `names` (optional): names per language, `{ "<lang>": { "map"?, "lobby"? } }`. Values are a single line of at most 20 characters (no `<>{}`); only the keys `map` and `lobby` are used. If a language has no value, the app's default name is used.
    - `map`: the map button, the map title (the app adds the 🗺 icon in front) and the map button label ("Open <name>").
    - `lobby`: the default name of the lobby (where the name is shown, such as map cards and the room picker). If the user renames the lobby in room settings, that name wins.
      Note: "Lobby" inside sentences (e.g. the room delete confirmation "will go to the Lobby") does not change, so pick a name that means the same as "Lobby" (e.g. "Hall", "Waiting Room").
    - Words like "room" and "map" inside sentences are not replaced (Korean particles would break).

Button slots

| Slot | Where it's used |
|---|---|
| `default` | Regular buttons |
| `hover` | Regular buttons on mouse hover |
| `primary` | Primary buttons, selected tabs |
| `warn` | Caution buttons |
| `danger` | Danger buttons |
| `chip` | Small buttons |
| `chipOn` | Small buttons (selected) |
| `chipDanger` | Small danger buttons |
| `chipWarn` | Small caution buttons |

Missing slots fall back to `default` (small slots fall back to `chip`). Layout values such as border thickness are set by the app's CSS; the pack only sets images and slice values.

## Steps to make a new pack

1. Copy `packs/quest-guild` to `packs/<id>` and change the `id` in `manifest.json` to the folder name.
2. Replace the art and update the `src` values in `sprites`.
3. Add the effects you want to `events`. For example, you can add `{ "do": "fx", "text": "💤", "at": "hero", "motion": "rise" }` to `PreCompact`.
4. Put `{ "pack": "<id>" }` in `data/settings.json` and restart the server. Check that the console shows no `[pack:<id>]` warnings.

> **License:** The default pack's art is [CC BY 4.0](quest-guild/LICENSE). Packs that use the default pack's art as-is or modified can also be distributed freely, including for commercial use, and you can choose the pack's license yourself. You must, however, keep the attribution for the default pack's art (including a note of changes if you modified it). The `manifest.json` structure is MIT, so feel free to use it as a reference.
