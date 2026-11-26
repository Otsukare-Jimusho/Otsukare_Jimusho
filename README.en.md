<div align="center">

<img src="packs/quest-guild/ui/logo.png" alt="Otsukare Jimusho (Otukare! Jimusho)" width="420">

[한국어](README.md) | **English**

### Watch your terminal-bound Claude Code agents as a pixel RPG party

Hire companions, post quests, and watch them battle monsters (= subtasks).<br>
They attack whenever they use a tool, raise a hand when they need approval, and cheer when the job is done.

![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-5fa04e?logo=nodedotjs&logoColor=white)
![Claude Code](https://img.shields.io/badge/Claude_Code-CLI-d97757)
![Local only](https://img.shields.io/badge/127.0.0.1-local_only-46574b)
![Pixel art](https://img.shields.io/badge/16--bit-pixel_art-8b5cf6)

<img src="docs/images/demo.en.gif" alt="Four agents each take a quest, fight monsters, call summons, ask for approval, and finish their work" width="100%">

</div>

---

## Who it's for

- **You keep several Claude Code windows open and keep checking "who's doing what right now?"** Everything is on one screen.
- **An agent has sat idle for ages because you noticed its permission request too late.** A single `❗` tells you right away.
- **Waiting gets boring.** Watch your party fight while the agents work.

Otsukare Jimusho is a dashboard that runs only on your own PC. It launches the real `claude` CLI, receives state through Claude Code **hooks**, and turns it into a game screen. It doesn't scrape terminal output, so the state is accurate. You can open the original terminal and step in at any time.

<p align="center"><img src="docs/images/dashboard.en.png" alt="Full dashboard: guild and battlefield on top; party, quest, and live log panels below" width="100%"></p>

## Features

### 🛡️ One companion = one Claude Code session

Click the guild building to hire a companion. Pick a job (system prompt), a character (look), extra instructions, a working folder, and a room, and a dedicated `claude` session starts for that companion. If the room has a default folder, it is suggested as the working folder. It can also create a separate git worktree for them.

Jobs and characters are chosen separately. Besides the built-in jobs (Researcher, Analyst, Developer, Writer), **Create your own** lets you write any job name and instructions, and **My jobs** keeps them for the next hire. Any character in the pack can be picked regardless of the job. After hiring, **✏️ Edit profile** in the quest panel changes the name, job, character, and extra instructions. The look changes right away, and a changed job or extra instructions are added to the conversation from the next quest. To start over with the new instructions, press `Clock in with a new conversation` in **See the instructions they receive**.

<table>
  <tr>
    <td align="center"><img src="packs/quest-guild/portraits/scout.png" width="80"><br><b>Researcher</b><br><sub>Research · source notes</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/mage.png" width="80"><br><b>Analyst</b><br><sub>Data analysis · insights</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/tinkerer.png" width="80"><br><b>Developer</b><br><sub>Build · run · test</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/guardian.png" width="80"><br><b>Writer</b><br><sub>Docs · reports</sub></td>
  </tr>
</table>

Send a companion home and call them back later, and `--resume` picks up the previous conversation where it left off.

Companions hired with a git worktree get a **🔀 Merge work** button. Pick a target branch and it previews the commits, changed files, uncommitted changes, and predicted conflicts, and can commit the leftovers so they merge too. If conflicts are predicted, you can hand the conflict resolution to that companion. After merging, you can fire the companion and clean up the worktree and branch at the same time (unmerged branches are kept).

### ⚔️ Every tool call is a battle

The moment an agent uses a tool, the hero attacks, and the monster changes depending on what that tool does. The log keeps human-readable lines like "Editing auth.js".

<p align="center"><img src="packs/quest-guild/atlases/monsters.png" alt="Investigation Slime, Implementation Golem, Testing Moth, Documentation Mimic" width="384"></p>

| Monster | When it appears |
|---|---|
| Investigation Slime | Reading files, searching, web research |
| Implementation Golem | Editing code, running general commands |
| Testing Moth | Test, build, and lint commands |
| Documentation Mimic | Writing documents such as `.md` and `.txt` |

Heroes strike different poses for each situation, too. They cast a spell while thinking or tidying their memory, stagger when a tool fails, and cheer when the work is done. When they go home, they fall asleep.

<p align="center"><img src="packs/quest-guild/atlases/adventurer_poses.png" alt="Cast, hurt, cheer, and sleep poses of the four heroes" width="384"></p>

### ❗ Tells you right away when it needs you

When a permission request, a question, a plan approval, or an input request from an external tool (MCP) arrives, a speech bubble pops up over the hero and the `Needs you` counter at the top goes up. The request is shown in concrete terms, like `Bash: git push origin …`, and you can **approve or deny** it right in the browser.

<p align="center"><img src="docs/images/permission.en.png" alt="Confirmation card 'Bash: git push origin feat/token-refresh — allow this to run?' with approve and deny buttons" width="620"></p>

### ❤️ HP = remaining context, 🧚 summons = subagents

The HP bar over each hero shows **how much of the context window is left**. It shifts from green to yellow to red, so you can see it coming before the conversation fills up.

When an agent calls a subagent, that character's summon appears beside the hero and fights alongside them, then vanishes in a puff of smoke when the job is done. Call several and a counter like `×2` appears.

<p align="center"><img src="docs/images/battle.en.png" alt="Heroes with different HP bars, a rune owl summon beside the mage, and monsters on the right" width="100%"></p>

<p align="center"><img src="packs/quest-guild/atlases/summons.png" alt="Wind Fox, Clockwork Crab, Rune Owl, Shield Turtle" width="384"><br><sub>Wind Fox (Researcher) · Clockwork Crab (Developer) · Rune Owl (Analyst) · Shield Turtle (Writer)</sub></p>

### 📜 Result review and rewards

When a run ends, the Results tab collects **the agent's final summary** and **the list of files written or edited in this quest**. You can download the files directly. Check them and press `Confirm results · complete quest` to award +5 XP. Because the end of a run and human review are tracked separately, unreviewed results stay under `To review` at the top.

<p align="center"><img src="docs/images/results.en.png" alt="Needs-review card: quest title, agent summary, and review button" width="620"></p>

### ⏳ Queues, interrupts, and the real terminal

- **Queue:** Give more quests to a busy companion and they pile up in a queue, delivered one at a time. If you interrupt the work or it stops on an API error, the queue **pauses** automatically. The wrong next quest won't fire off right away; check things over and press `Resume` to continue.
- **Quest draft autosave:** Quests you're writing are saved in the browser automatically. Even if the connection drops, the same quest won't be submitted twice.
- **Original terminal:** The `Terminal` button opens the original Claude Code screen so you can type directly (xterm.js).
- **Live log:** Every companion's actions stream by line by line. You can filter to just the selected companion.
- **Reduced motion:** You can tone down movement and effects. It also follows your OS "reduce motion" setting.
- **Mobile:** Open it on a phone and the screen splits into Party, Quest, Results, and Log tabs.

### 🗺 Map and rooms: split into teams and set shared rules

As your party grows, open `🗺 Map` at the top to split companions into **rooms**. A room is just a partition by default; write rules only when you need them. Companions not in any room stay in the **Lobby**.

- **Create and move:** Make rooms with `＋ New room` or a template (Dev team: Planning, Dev, QA; Content team: Research, Writing), and drag or click portraits to move companions. Each move shows a toast such as "Follows <room> rules from the next quest" with `[Undo]`. Deleted rooms can be restored for 30 days.
- **Layout:** Grid by default. Switch to `✥ Free layout` to drag room cards anywhere (arrow keys work too). On narrow screens it falls back to the grid but remembers the positions.
- **Room rules:** Write a rule like "Lead with the conclusion, in 3 lines or less" in Room settings, and the room's companions and the subagents they call follow it **from the next quest they start**. No clock-in needed. Until then the party card chip shows `↻ new rules pending`. Changes are kept in a history, and you can revert to the previous version.
- **🏢 Office rules:** Shared rules every companion gets, Lobby included. Room rules win when they conflict. The working folder's project rules (CLAUDE.md) and a companion's own instructions win over both.
- **Rule bundles:** Turn rules shared by several rooms into bundles and attach them to rooms (up to 5 per room). Editing a bundle applies to every room using it from the next quest.
- **🔒 Locks:** Rules are requests, but companions cannot break locks. Pick `No file edits`, `No commands`, `No internet`, or `No helpers`, or write your own rules such as `Bash(git push *)` or `Read(./.env)`. From the next clock-in Claude Code blocks them itself; until then the app blocks the tool calls.
- **AGENTS.md export/import:** Download a room's rules (with its attached bundles and, optionally, the office rules) as `AGENTS-<room>.md`, or preview an AGENTS.md you already have and put it into the rules box. Nothing is written to the working folder.
- **Room quests:** `📮 Quest for room` on a room card sends the same quest to every companion in the room at once. You choose whether to clock in companions who are off.
- **Room templates and default folders:** Save a room's rules, locks, and default folder as a template for the next room you create.
- **Room filter:** Pick a room in `Show` at the top of the battlefield to see only that room's companions on the battlefield and in the log.
- **See the instructions they receive:** Click a party chip to see, read-only, the job and extra instructions the companion actually received, its room rules, locks, and pending changes.

> If you never create a room or write a rule, the system prompt and hook output your companions get are exactly the same as before this feature existed.

### 📜 Quest board: hand work to a whole room

Instead of ordering one companion, **post a quest to a room** and the room's **board keeper** splits it up, hands it out, and gathers the results.

1. Click the **quest board** next to the guild (the 📜 board keeper) to open the quest view for the room picked under `Show` (the lobby if `All` is picked), or choose `📜 Post to the quest board` from a room's menu on the map. Press `＋ New quest` and write the quest (leave the title empty and the board keeper suggests one). Pick the **participants** (the whole room by default) and turn on **Show plan first** if you want to see the plan.
2. The board keeper looks at the participants' jobs and status and makes a plan (sub-orders and their order). With it on, you can fix the plan on the card with `Change assignee` or `Re-plan with this`, then `Approve`.
3. Sub-orders go into each companion's normal queue. An item starts only after the items it depends on have reported. While it runs you can add instructions with `Tell the board`, and when the board keeper asks something you answer on the card.
4. When it is done, the board keeper writes up the result (what was done, what was not, what to check, output files). Check it and press `Complete quest` (or `Ask for more with this`).

- **🔁 Loop until done:** Turn it on when posting. If a round ends without meeting the **completion condition** in the quest text, the board keeper opens the next round itself instead of reporting (what is missing goes into the timeline). Only the first round needs plan approval; rounds the board keeper opens run without it. It loops up to `max` rounds (default 5, at most 20), then reports what is left. Each round gets a fresh budget, so the round count is the cost cap. It still stops where a person has to decide (repeated failures, budget used up, questions). A round reopened with `Ask for more with this` needs approval again and the loop count starts over. Write a checkable completion condition in the text (e.g. "done when `npm test` passes").
  - **🧹 Fresh session every round (Ralph loop):** available together with looping. Every round, each teammate starts the first sub-order of that round in a **new conversation**. The server sends `/clear` to the idle teammate, waits until the new conversation has started, then sends the order (if that is not confirmed within 15 seconds, it sends it into the current conversation). Since the conversation is empty, the server appends a **work record** to the assignment: the report summaries and files of earlier rounds and the reason the board keeper gave for opening the next round (older rounds are dropped first when it gets long). Teammates are asked to leave a record for the next session in their final answer (what they did, what they checked, what is left, what to watch out for, files changed). Context does not pile up, but only what the record and the files say carries over. Further orders to the same teammate within the same round continue the conversation. The card shows `🔁 n/max 🧹`.

- **Every room has a resident board keeper.** It is one Claude Code session per room (the lobby too), separate from the companions you hire. It never hires, fires or moves companions and never approves permissions; it only **suggests**.
- **Picking someone is consent to call them in.** If a chosen participant is off duty, they come in to work on quest items (personal orders wait meanwhile). Paused companions and companions you sent home yourself are not woken up.
- **What it can read:** the board keeper sees the room companions' working folders and worktrees, read-only. For a folder it has not seen before, it asks for folder trust when it starts. When companions join or leave the room or the room locks change, it comes back right away when idle, continuing the same conversation with the new scope (after the current turn if it is working). If the room locks have path rules (such as `Read(…)`), companion folders are not passed and the board shows `Read scope limited`.
- **Git integration:** set Room settings › **Work mode** to `Git integration`, and for each reported sub-order the server merges the companion's worktree branch into the **Integration branch** (`--no-ff`). With a **Check command** (e.g. `npm test`) it merges only when the check passes; if it fails, the board keeper handles the follow-up. Merging into main and pushing are up to you. The default is `No combining`.
- **Settings:** ⚙ **Board settings** on the office card.
  - **Model:** global default `opus`. To use a different one per room, set it from the board menu in the quest view; `Claude Code default` is also an option. Changing it makes the board keeper start a new conversation.
  - **Residency:** `Always on duty` (default) or `Only when needed` (comes in only when there is something to do).
- **Usage:** the board keeper works one turn per batch of events. A small quest usually takes 3–4 board turns (post, plan, sub-order reports, result). To keep its conversation short, once a few quests have finished or many turns have piled up, it starts a fresh conversation at the next idle moment and carries over a progress summary. With many rooms all set to `Always on duty`, that many idle sessions stay up (about 300 MB of memory each). Pick `Only when needed` to let them rest. Each quest has a budget proportional to its plan; when it runs out the quest stops and asks whether to `Continue`. On a usage limit the board shows `⏳ Waiting for usage limit` and resumes by itself. Hooks in your `~/.claude/settings.json` (notifications and so on) also run on every board keeper turn, as they do for companions.
- **Security boundary:** the board keeper can use **only the read tools (Read, Grep, Glob) and the board tools**. Editing files, running commands, the web and subagents are blocked by the launch arguments (`--tools`, `--permission-mode dontAsk`, `--strict-mcp-config`). Room locks apply to it as well, and MCP tools from Claude Code's built-in plugins (easel, computer-use) are removed with a settings deny (they may still be listed in `/mcp`, but the board keeper cannot use them). The board tools reach the server only with a secret made fresh at every start. The board keeper assigns work only from event batches the server sends, never from words typed into its terminal or messages from other sessions.
- **Turning it off:** there is no switch in the UI. To stop a board keeper, use `Stop board keeper` in the board menu (kept across restarts). The `JIMUSHO_BOARDS=0` environment variable is for tests and troubleshooting. Only the exact value `0` turns it off (`false`, `off` and so on leave it on).

### 🎨 Swap the whole theme with asset packs

Art and effects are defined by an **asset pack** (`packs/<id>/manifest.json`), not by code. Hero, monster, and summon sprites, UI frames, backgrounds, the map background and room card look and names (`ui.map`, `ui.room`), and even "which effect plays for which hook" are all defined in JSON. Dress it up in whatever world you like, from a cyberpunk office to a space fleet. Effects are built by combining small steps such as effects, attacks, projectiles, hits, monster spawns, and poses.

→ Pack structure and contract: [`packs/README.en.md`](packs/README.en.md) · Default pack: [`packs/quest-guild/`](packs/quest-guild/)

## Quick start

Requirements: **Node.js 20 or later**, and the [`claude` CLI](https://code.claude.com/docs) on your PATH (logged in)

```bash
git clone https://github.com/Otsukare_Jimusho/Otsukare_Jimusho.git
cd Otsukare_Jimusho
npm install
npm start          # → http://localhost:4777
```

1. Open `http://localhost:4777` in your browser.
2. Click the **guild building** on the left to hire a companion. Choose a name, job, character, and working folder.
3. Write a task in the quest box below and press `＋ Send quest` to start the battle.

→ For a screen-by-screen walkthrough, see the [User Guide](docs/USER_GUIDE.en.md).

| Environment variable | Description |
|---|---|
| `PORT` | Server port (default `4777`) |
| `CLAUDE_BIN` | Path to the `claude` executable |
| `JIMUSHO_PACK` | Asset pack id to use (can also be set with `{"pack": "<id>"}` in `data/settings.json`) |
| `JIMUSHO_LANG` | Server language, `ko` or `en` (job instructions, status line, console). If unset, the language last chosen on screen is used, then the system language |

> In a folder you haven't used before, Claude Code may show a "trust this folder" prompt. If no start signal arrives within 10 seconds, the companion is marked with `❗`; open `Terminal` to handle it.

## How it works

```
Browser (public/)  ── WebSocket ──  server/index.js  ── node-pty ──  claude (1 companion = 1 PTY)
  game screen + xterm.js              ▲      ▲                          │
                                      │      └─ POST /hook ── hooks/emit.js ◀──┤ Claude Code hooks
                                      └──── POST /status ── hooks/statusline.js ◀┘ status line (context %)
```

- **Execution:** Each companion runs the real `claude` in a PTY. Quests are delivered by pasting them into stdin, and you can jump in at any time through a terminal window attached to the same PTY.
- **State:** At launch, hooks are injected with `--settings` so every event is sent to the server. Screen output is never parsed.
  - 20 hooks that change state: permission requests, external tool input, memory compaction, subagents, to-dos, and more. The list lives in `server/hook-events.js`.
  - 8 hooks used only as effect cues
  - Moments when no hook fires (approving, denying, or pressing Esc directly in the terminal) are inferred from key input.
- **Rule delivery:** Room and office rules, and a changed job or extra instructions, are added to the conversation through hook `additionalContext` (SessionStart, UserPromptSubmit, SubagentStart). Claude Code doesn't rewrite the system prompt on resume (`--system-prompt-snapshot`), so this is how changes apply from the next quest without a clock-in. When there is nothing to deliver, `hooks/emit.js` prints nothing.
- **Locks:** Two layers. At clock-in they go into `permissions.deny` in `--settings`, so Claude Code blocks them itself (even if the server is down). Locks changed while a companion is working are blocked from the next tool call by a PreToolUse hook deny response. Without locks, `--settings` has no `permissions` key.
- **HP:** The same settings register a status line script (`hooks/statusline.js`). This script sends context usage (`context_window.used_percentage`) to the server.
- **Effects:** The server broadcasts every event as `{ type: 'cue', event, variant }`. The screen (`public/pack-engine.js`) plays the steps listed under `events` in the active asset pack.
- **Quest board:** each room's board keeper is one more `claude` PTY. The server pastes batches of events into it, and it plans, assigns and reports through an MCP server (`hooks/board-mcp.js`, stdio) that calls `/board/api`. Sub-orders go into the companions' normal queues. Quests are saved in `data/quests.json`, board sessions in `data/boards.json`.
- **Storage:** Companion settings, session IDs, and queues are saved to `data/agents.json`, the 30 most recent results to `data/tasks.json`, rooms, office rules, bundles, locks, templates, and the map layout to `data/rooms.json`, and saved jobs to `data/jobs.json`.
- **Worktrees:** `server/worktree.js` creates, inspects, merges, and removes `jimusho/*` worktrees.

## Good to know

- **Local only.** The server listens only on `127.0.0.1` and checks the WebSocket Origin and a hook token. Still, your companions are **Claude Code with real permissions**, so use it only in an environment you trust.
- **The quest board has not been tested on Windows yet (checked on macOS).** Cleanup of the board keeper's MCP server and Windows paths in its read scope and locks have not been checked on a real machine.
- **No progress percentage.** Not even the agent knows how much work remains. Instead, it shows the tool call count and elapsed time.
- **The approve and deny buttons press terminal keys (Enter, Esc) for you.** Behavior may change if the Claude Code UI changes.
- **Room rules are requests.** Companions mostly follow them, but use locks for things that must never happen. Subagents already running finish with the rules they started with.
- **Lock command patterns (`Bash(…)`) can be bypassed.** Use `No commands` to be sure. Files can also be changed with commands, so `No file edits` is sure only together with `No commands`.
- **The result summary is the agent's last message.** It is not a guarantee that the work succeeded. Files created by commands (Bash) aren't collected automatically, and file links point to the current file in the working folder, not a copy from the time of the run.
- **The terminal status line of companions launched by the app is replaced with this app's.** Claude Code sessions you run yourself are not affected.
- **Stopping the server also ends your companions' sessions.** Call them back and the conversation continues.
- **Quest drafts are saved only in this browser.** They won't be restored if you clear browser data or the address you connect to changes.

## Development

```bash
npm run build      # tsc → dist/ (server, hooks, public, scripts, tests). npm start and npm test build first
npm test
npm run build && node --test --test-force-exit dist/tests/rooms.test.js   # a single file
```

The tests use a fake process and fake hooks instead of the real Claude Code, and don't touch user data. They cover quest submission and deduplication, reconnect and restart persistence, permission and input requests, interrupts and queue pausing, summons, context HP, results, rewards and file downloads, rooms, rule injection, locks and AGENTS.md, worktree merging, the quest board (planning, assignment, reports, git integration, board keeper restarts), asset pack validation, and the i18n dictionaries. They need an environment that can open local ports and PTYs. For checking the screen, you can pin the hook token by setting `JIMUSHO_HOOK_TOKEN` (testing only).

<details>
<summary><b>Screen layout notes</b> (background, placement, and sprite rules)</summary>

- **Background:** The background (default pack `ui/field-bg.png`, or `ui/field-bg.en.png` in English; 1774×887) sits behind the page at its original aspect ratio.
  - If the screen is wider than the background, it is centered with black letterboxing on both sides.
  - If it is taller, it scales up to 1.2× (`MAX_ZOOM` in `public/app.js`) and crops the overflowing right edge of the battlefield to reduce the bottom letterbox.
  - At 900px wide or less, the battlefield becomes a box with the background's aspect ratio that holds the whole background.
- **Placement:** Units stand in a 3·2·3 formation on the grass between the top bar and the bottom panels (`layoutScene`/`slotsFor`).
  - Beyond 8 units, the same pattern repeats.
  - They shrink a little as more rows fill up, down to at most 30% smaller.
  - If you change the background, adjust the pack's `scene.size`, `scene.grassTop` (where the grass starts), and `scene.houseRight` (right edge of the guild building).
- **Sprites:** 96×96 frames with the foot anchor at (48, 84). They are drawn crisp with `image-rendering: pixelated`.
  - Jobs and characters are independent. Each agent stores a `job` (built-in `{ preset }` or custom `{ name, prompt }`) and a `hero` (a character id from the pack's `heroes`).
  - Built-in jobs and job handling live in `server/jobs.js`. Saved jobs are kept in `data/jobs.json`.
  - Picking a built-in job suggests the pack character that lists that job id in `aliases` (Researcher = scout, Developer = tinkerer, Analyst = mage, Writer = guardian).
- **Tools → effects:** The rules that turn tool calls into attack types, monsters, and log lines live in `server/describe.js`.
- **UI frames:** Panels, the top bar, and buttons are drawn from images in the pack's `ui` section with 9-slice `border-image`. The server injects them as `--skin-*` CSS variables via `/pack/skin.css`.
  - The original frames are in `packs/quest-guild/ui/originals/`.
  - The image generation prompts are in `packs/quest-guild/PROMPTS.md`.

</details>

## License

The licenses below apply to every version of this repository, including past commits.

| Scope | License |
|---|---|
| Source code and docs, and the packs' JSON and documentation files | [MIT](LICENSE) |
| Images (PNG) in the default asset pack `packs/quest-guild`, and the screenshots and demo GIF in `docs/images` that contain that art | [CC BY 4.0](packs/quest-guild/LICENSE) |

You may use, modify, and redistribute the asset pack art for any purpose, including commercial use, as long as you give attribution. Example: `Quest Guild Asset Pack by Otsukare_Jimusho (Otsukare Jimusho), CC BY 4.0`

<div align="center">
<sub>Thanks for your hard work today — お疲れ様です! 🍵</sub>
</div>
