# Otsukare Jimusho User Guide

[한국어](USER_GUIDE.md) | **English**

This guide walks you through Otsukare Jimusho screen by screen: starting the app, hiring teammates, sending orders, answering confirmation requests, reviewing results, and using the map, rooms, and the quest board. For a feature overview and how it works under the hood, see the [README](../README.en.md).

Button names in this guide match the English UI. Switch the UI language with the language button in the top bar.

## Contents

1. [Requirements and startup](#1-requirements-and-startup)
2. [A tour of the screen](#2-a-tour-of-the-screen)
3. [Hiring teammates](#3-hiring-teammates)
4. [Sending orders](#4-sending-orders)
5. [Reading the battle screen](#5-reading-the-battle-screen)
6. [Answering confirmation requests](#6-answering-confirmation-requests)
7. [Reviewing results and rewards](#7-reviewing-results-and-rewards)
8. [Queue, stopping, and the terminal](#8-queue-stopping-and-the-terminal)
9. [Clock in, clock out, edit, fire](#9-clock-in-clock-out-edit-fire)
10. [Worktrees and merging work](#10-worktrees-and-merging-work)
11. [The map and rooms](#11-the-map-and-rooms)
12. [Rules and locks](#12-rules-and-locks)
13. [The quest board](#13-the-quest-board)
14. [Settings and data](#14-settings-and-data)
15. [Troubleshooting](#15-troubleshooting)

---

## 1. Requirements and startup

### What you need

- **Node.js 20 or later**
- **Claude Code CLI (`claude`)** on your PATH, already logged in. Run `claude` in a terminal once to make sure login is done.
- git (for worktrees, merging work, and git integration)

### Install and run

```bash
git clone https://github.com/Otsukare_Jimusho/Otsukare_Jimusho.git
cd Otsukare_Jimusho
npm install
npm start
```

When the console shows `🏰 Otsukare Jimusho: http://localhost:4777`, open that address in your browser.

- The server listens on this computer only (`127.0.0.1`). Other devices cannot connect.
- Stopping the server (Ctrl+C) also ends your teammates' Claude Code sessions. Start it again and clock them in to continue the previous conversations.

### Changing the language

Use the language button in the top bar (`한국어로 바꾸기`) to switch between English and Korean. Logs and status lines you already received change right away. The language of the job instructions sent to teammates follows the server language ([chapter 14](#14-settings-and-data)).

---

## 2. A tour of the screen

<p align="center"><img src="images/dashboard.en.png" alt="The full dashboard" width="100%"></p>

| Area | What it does |
|---|---|
| **Top bar** | `working`, `Needs you`, `To review`, and `Done` counters, `🗺 Map`, the `Show` room picker, motion full/minimal, language switch |
| **Guild building (left)** | Click it to open the hire dialog. Click the 📜 board keeper next to it to open the quest view |
| **Battlefield (center)** | Where teammates (heroes), monsters (sub-tasks), and summons fight |
| **Party panel** | Your teammate cards. Click a card to select a teammate |
| **Order & results panel** | Send work to the selected teammate, handle confirmation requests and results |
| **Live log** | Every teammate's actions, one line at a time. Has `⛶ Expand`, `🧹 Clear`, and a `Selected teammate only` filter |

**What the counters mean**

- `working`: teammates working right now
- `Needs you`: things only a person can answer (permission requests, questions, quests that need a decision, a stopped board keeper). Click it to jump through them one by one.
- `To review`: runs that finished but you haven't confirmed yet. Click it to see every teammate's pending results in one place.
- `Done`: results you have confirmed

**Mobile:** on narrow screens the bottom panel splits into `Party`, `Order`, `Results`, and `Log` tabs.

**Motion: minimal** reduces movement and effects. The OS "reduce motion" setting is followed automatically.

---

## 3. Hiring teammates

One teammate = one Claude Code session.

1. Click the **guild building**, or `＋ Hire agent` in the party panel.
2. Fill in the hire dialog:

| Field | Description |
|---|---|
| **Name** | Shown on screen and in logs |
| **Job** | The teammate's base instructions. Pick Researcher, Analyst, Developer, or Writer, or `＋ Create your own` |
| **Character** | Appearance. Pick any character regardless of job |
| **Extra instructions** (optional) | e.g. "Always answer in English and save results to the report/ folder." |
| **Working folder** | Where the teammate works. Use `📁 Browse` to pick one. The room's default folder or a roommate's folder appears as `Suggested` |
| **Create a separate git worktree** | Avoids conflicts when several teammates edit the same repository ([chapter 10](#10-worktrees-and-merging-work)) |

3. Click `Hire`. The teammate clocks in at the guild.

### Creating your own job

Choose `＋ Create your own` and enter a **Job name** (e.g. Translator, QA) and **Job instructions**. If you leave the instructions empty, they start with "You are this party's (job name)." Turn on `Save to my jobs for next time` to pick it again from `My jobs` later (up to 30).

Picking a built-in job suggests a matching character: Researcher = scout, Developer = tinkerer, Analyst = mage, Writer = guardian.

### Folders Claude Code hasn't seen before

In a new folder, Claude Code asks "Trust this folder?". Click `Trust and start` in the order panel. If you choose `Don't trust`, Claude Code exits and the teammate clocks out.

---

## 4. Sending orders

1. Click a teammate card in the party panel.
2. Write the **goal and the result you want** in the order box.
   - e.g. "Read the README and summarize how to run the project."
3. Click `＋ Send order` or press **Ctrl+Enter** (⌘+Enter on Mac).

- Sending an order to a teammate who is clocked out clocks them in first, then they start.
- Sending an order to a busy teammate puts it in the **queue**, and it's delivered in turn.
- Drafts **save automatically** in your browser. If the connection drops, the same order is never accepted twice. If `Confirming…` stays for a long time, click `Check again`.

> 💡 Tip: say what to do, where the input is, where the output should go, and when it counts as done. Results get much more consistent.

---

## 5. Reading the battle screen

<p align="center"><img src="images/battle.en.png" alt="The battle screen" width="100%"></p>

| What you see | What it means |
|---|---|
| The hero attacks | The teammate is using a tool |
| **Investigation Slime** | Reading files, searching, web research |
| **Implementation Golem** | Editing code, running general commands |
| **Testing Moth** | Test, build, and lint commands |
| **Documentation Mimic** | Writing documents such as `.md` and `.txt` |
| Casting a spell | Thinking, or compacting memory (the conversation) |
| Getting hit | A tool call failed |
| Cheering | Finished the job |
| Sleeping | Clocked out |
| **HP bar** | Context window left. Green → yellow → red. Red means memory compaction is coming soon |
| **Summon** | A subagent. Several show a count like `×2` |
| **❗** overhead | A person needs to confirm something |

The task title line shows `⚔️ tool calls · ⏱ elapsed time`. There is deliberately no progress percentage: not even the agent knows how much work is left.

**⚙️ Background jobs:** if a teammate starts a command in the background, the card keeps showing `background jobs` after the turn ends. You can send a new order, but when the job finishes, its notification may set the teammate moving again.

---

## 6. Answering confirmation requests

<p align="center"><img src="images/permission.en.png" alt="A confirmation request card" width="620"></p>

When a teammate waits for a person's decision, a speech bubble appears over their head and the `Needs you` counter goes up. Select the teammate to see the card in the order panel.

| Request | What to do |
|---|---|
| **Permission request** (e.g. `Bash: git push origin …`) | Read it, then `Approve` or `Deny`. Use `View request` for details |
| **Plan approval** | Review the plan and approve it |
| **Question** | Choose the answer in the terminal (`Answer in terminal`). `Skip` sends Esc to skip the question |
| **External tool (MCP) input request** | Enter the input in the terminal (`Answer in terminal`). `Cancel` sends Esc |
| **Folder trust** | `Trust and start` or `Don't trust` |

> ⚠️ `Approve` and `Deny` press Enter and Esc in the terminal for you. Always read what you're allowing first. If Claude Code's UI changes, the buttons may behave differently; if anything looks off, open the `Terminal` and handle it yourself.

---

## 7. Reviewing results and rewards

<p align="center"><img src="images/results.en.png" alt="A result card" width="620"></p>

When a run ends, a card appears in the `Results` tab (and under `To review` at the top).

- **Summary**: the agent's last message. It doesn't guarantee the work succeeded, so check it.
- **Edited files**: files written or changed in this task. Click to download.
  - Links point to the **current file in the working folder**, not a copy from the time of the run.
  - Files created by commands (Bash) aren't collected automatically. Check the working folder.
- When you've checked it, click `Confirm results · complete task (+5 XP)`. The teammate earns XP and the card becomes `Confirmed`.

Result states: `Needs review` · `Confirmed` · `Interrupted` · `Replaced by another instruction` · `Run failed` · `Run ended`

---

## 8. Queue, stopping, and the terminal

### Queue

- Extra orders for a busy teammate appear under `Queue`. Before they start, you can remove them with `Cancel`.
- **Automatic pause:** if you click `Stop work` or a run stops on an API error (usage limit, server overload, etc.), the queue shows `⏸️ Queue paused`. This keeps the next task from starting at the wrong moment. Check the terminal, then click `Resume`.

### Stop work

`Stop work` interrupts the current work (the same as Esc in the terminal). The result is recorded as `Interrupted`.

### Terminal

`Terminal` opens that teammate's original Claude Code screen.

- What you type goes straight to the teammate. Slash commands work too.
- Copy: select, then Ctrl+C or right-click · Paste: Ctrl+V or right-click
- You can't open the terminal of a teammate who is clocked out. Clock them in first.

### Log

- `Selected teammate only`: show only the selected teammate's entries.
- Pick a room under `Show` in the top bar to narrow the battlefield and log to that room.
- `🧹 Clear`: clears the log (only the selected teammate's entries when the filter is on).

---

## 9. Clock in, clock out, edit, fire

| Button | What it does |
|---|---|
| `Clock in` | Starts the session. If there's a previous conversation, it continues with `--resume` |
| `Clock out` | Ends the session. Work in progress is interrupted. The conversation is kept and continues on the next clock-in |
| `✏️ Edit profile` | Change name, job, character, and extra instructions. Appearance changes right away; job and instructions apply from the next order (or next clock-in) |
| `Fire` | Removes the teammate from the party. For worktree teammates, you're asked whether to delete the folder and branch too (a branch with unmerged commits is kept) |

**Several at once:** enter `Clock out` or `Fire` mode in the party panel, pick teammates, then use `Clock out (N)` / `Fire (N)` or `Clock out all` / `Fire all`. Press Esc to leave the mode.

**View instructions:** from the room chip on a party card or `📄 View instructions` on the map, you can see, read-only, the job, extra instructions, room rules, office rules, and locks a teammate actually receives. If you'd rather start over than have changes appended, clock the teammate out and click `Clock in with a new conversation` (the old conversation won't continue).

**`↻` chips on cards:** chips like `↻ new rules pending` or `↻ instructions pending` mean the changed rules or instructions apply automatically from the next order. Nothing to do.

---

## 10. Worktrees and merging work

When several teammates edit the same git repository, turn on **Create a separate git worktree** when hiring. Each teammate works in their own folder and branch (`jimusho/<name>-…`), so they don't overwrite each other's files.

To combine the work afterwards:

1. Select the teammate and click `🔀 Merge work`.
2. Choose the **Branch to merge into**. You'll see the commit count, changed files, and whether conflicts are expected.
   - If there are uncommitted changes, turn on `Commit them first and include them in the merge`.
   - If conflicts are expected, use `🧙 Ask (name) to resolve conflicts`, then merge again when they're done.
3. Optionally turn on `After merging, fire this teammate and clean up the worktree and branch`.
4. Click `Merge`.

- If the target branch is checked out somewhere, `git merge` runs in that folder. If that folder has uncommitted changes, the merge is refused.
- If it isn't checked out anywhere, only a merge commit is created on the branch; no working folder is touched.
- You can't merge while the teammate is working. Pushing is up to you.

---

## 11. The map and rooms

As your team grows, organize it into **rooms**. Click `🗺 Map` in the top bar. Press Esc or click outside to close it.

- **Lobby:** where teammates without a room live. It can't have rules or locks, and it can't be deleted.
- A room holds **up to 8** teammates.

### Creating rooms

- `＋ New room` → enter a name and create it (up to 20 characters, no line breaks or `#`).
- **From a template:** pick a built-in template (Blog team, Code review, Research) or one you saved; its rules go in as v1.
- **Start from a template:** create several rooms at once, like `Dev team` (Planning, Dev, QA) or `Content team` (Research, Writing).

### Working with rooms

| You want to | How |
|---|---|
| Move a teammate to another room | Drag their portrait on the map, or click it and use `Move to room ▸` |
| Hire straight into a room | `＋ Hire` on the room card |
| Rename, open settings, delete | The room card's menu |
| Reorder rooms | Drag the card's grip, or use arrow keys (`◀ Move earlier` / `Move later ▶`) |
| Place cards freely | Switch to `✥ Free layout`, then drag cards or use arrow keys (Shift for bigger steps). `▦ Tidy into grid` goes back |

**Deleting a room:** its teammates go to the lobby and work without that room's rules from their next order. Use `Undo` in the notice that appears right after deleting (deleted rooms are kept for 30 days). Active quests in the room are cancelled.

### Room settings (⚙)

| Item | Description |
|---|---|
| **Room name** | |
| **Default folder** | Pre-fills the working folder when hiring into this room |
| **Room rules** | Requests for this room's teammates ([chapter 12](#12-rules-and-locks)) |
| **Rule bundles** | Rules shared by several rooms |
| **Locks** | Tool blocks teammates can't break |
| **Work mode (combining results)** | How the quest board combines results ([chapter 13](#git-integration)) |
| **Change history** | Changes to rules, name, folder, locks, and bundles. `↶ Go back to this version` is available |
| **Save as template** | Saves name, rules, default folder, and locks as a template (bundles not included, up to 20) |
| **AGENTS.md export · import** | Exchange rules as an `AGENTS.md` file |

---

## 12. Rules and locks

### Kinds of rules and priority

| Kind | Where | Who gets it |
|---|---|---|
| **🏢 Office rules** | The 🏢 card on the map | Every teammate, including the lobby |
| **Room rules** | Room settings | That room's teammates (and the summons they call) |
| **Rule bundles** | Room settings › `Manage bundles` | Rooms the bundle is attached to; appended after the room rules in the order attached |

Priority when they conflict (highest first):
**project rules in the working folder (CLAUDE.md, etc.) and the teammate's job/extra instructions → room rules (+ bundles) → office rules**

- Rules are **requests**. Teammates mostly follow them, but rules can't stop something that must never happen. Use locks for that.
- Shorter rules are followed better. Room rules can be up to 4,000 characters; office rules, room rules, and bundles together up to 5,000.
- After saving, working teammates pick them up from their **next order**, clocked-out teammates from their **next clock-in**.
- If blanks like `___` remain, you're asked to confirm once more (`Save as is`).
- If someone changed the same room in another window, your draft is kept and you're told. Use `Load the new version` to see the latest.

### Locks 🔒

Claude Code itself blocks locked tool calls, so teammates can't break locks.

| Preset | Blocks |
|---|---|
| No file edits | Writing and editing files (combine with `No commands` to be sure) |
| No commands | Running commands such as Bash |
| No internet | Web search and fetching web pages |
| No helpers | Subagents (summons) |

**Advanced: your own lock rules** — one per line, up to 30. e.g. `Bash(git push *)`, `Read(./.env)`.
Command patterns (`Bash(…)`) can be bypassed, so use `No commands` when you need to be sure.

- Locks generally take full effect from the **next clock-in**. Until then the app blocks calls itself, and blocked calls are logged.
- Cards show `🔒 N` (lock count), `🔒 locks pending`, or `🔒 unlock pending`.
- The lobby can't have locks.

### AGENTS.md export and import

- **Export:** downloads the saved room rules as `AGENTS.md`. Turn on `Include office rules` to add them too.
- **Import:** pick a file or paste its contents, click `Preview`, then choose for each `## heading` section whether to turn it into a new bundle. Sections you don't pick stay in the rules box. After `Put into the rules box`, you must click **Save** for it to apply (files up to 256 KB).

---

## 13. The quest board

Instead of giving work to one teammate, **post a quest to a room**. The room's **board keeper** splits the work among the teammates and gathers the results for you.

### Opening it

- Click the 📜 **board keeper** next to the guild to open the quest view for the room picked under `Show` (the lobby if `All` is picked).
- Or choose `📜 Post to the quest board` from a room's menu on the map.

### How a quest runs

1. **Post:** click `＋ New quest` and write the **Quest details**.
   - Leave **Title (optional)** empty and the board keeper suggests one.
   - Pick **Participants** (the whole room by default; `last selection` / `Select all`).
   - Turn on **Show plan first** if you want to check the plan before work starts.
   - Click `Post`.
2. **Plan:** the board keeper looks at the participants' jobs and status and lays out sub-orders and their order. With `Show plan first` on, adjust the card with `Change assignee`, `Remove`, or `Re-plan with this`, then `Approve`.
3. **Work:** sub-orders go into each teammate's queue. Later items start only after earlier ones are reported.
   - You can send extra instructions any time with `Tell the board`.
   - If the board keeper asks a question, the card becomes `Needs you`. Type your reply and click `Answer`.
4. **Review:** at the end, the board keeper summarizes what was done, what wasn't, what to check, and the final deliverables. Check it and click `Complete quest`. If something is missing, type what you need and click `Ask for more with this`.

Quest states: `Posted` → `Planning` → `In progress` → `To review` → `Done` (with `Needs you` possible in between, and `Failed` or `Cancelled` at the end). Each room runs up to 3 quests at once with up to 10 waiting.

### When a quest says `Needs you`

| Reason | What to do |
|---|---|
| plan check | Review the plan and `Approve` |
| question | Type a reply and `Answer` |
| no agents / no participants | `Hire` or `Add (name)` |
| repeated failure | `Assign again` or `Skip and continue` |
| queues paused | `Resume all` |
| agents off duty | `Clock them in` or `Remove from quest` |
| budget | `Continue` (adds budget) |
| board not responding | `Remind` or `Restart board keeper` |

### Good to know

- **Picking a teammate means agreeing to clock them in.** If a participant is clocked out, they clock in to do quest work. Meanwhile their personal orders are held, and the card shows `📜 On duty for quests · N orders on hold`. Use `Release hold` to let them continue. Teammates with a paused queue aren't woken.
- **The board keeper only suggests.** It doesn't hire, fire, or move teammates, and doesn't approve permissions. It can only read files (Read, Grep, Glob); editing, commands, web, and subagents are blocked. Room locks apply to it too.
- If the board keeper wants to read a folder it hasn't seen before, the board keeper line in the quest view asks you to `Approve` or `Deny`.
- **Cancelling a quest:** `Cancel` on the card. Reports and files stay; unconfirmed results move to `To review`.

### Board settings

- **Global settings:** the office card on the map › `⚙ Board settings`
  - **Default model:** `opus` by default. Also `sonnet`, `haiku`, `default` (Claude Code's default), or a model id. Changing it restarts the board keeper with a new conversation.
  - **Residency:** `Always on duty` (default) or `Only when needed`. With many rooms, that many idle sessions stay running (about 300 MB of memory each), so consider `Only when needed`.
  - **Default budget per round:** how many assignments and turns one round of a quest may use. When it runs out, the quest stops and asks whether to `Continue`.
- **Per-room settings:** the board menu (⚙) in the quest view lets you use a different model for that room, or `Show terminal (advanced)`, `Restart board keeper`, `Stop board keeper`. A stopped board keeper stays stopped across server restarts.

**Usage:** a small quest usually takes the board keeper 3–4 turns (post, plan, sub-reports, result). If you hit a usage limit, it shows `⏳` while waiting and resumes on its own.

> ⚠️ The quest board has been verified on macOS; Windows testing is still pending.

### Git integration

Set Room settings › **Work mode** to `Git integration`, and the board keeper asks the server to combine each reported sub-order; the server merges the teammate's branch into the **Integration branch** (`--no-ff`) as the quest goes on.

- **Integration branch:** leave empty to use the branch each teammate's worktree was created from. Teammate branches (`jimusho/…`) can't be used.
- **Check command:** e.g. `npm test`. Leave empty to merge after checking for conflicts only. If the check fails, nothing is merged and the board keeper handles the follow-up.
- At least one teammate must use a worktree. **Merging into main and pushing are up to you.**
- If you don't use git or the work isn't development, leave it on `No combining (default)`.

---

## 14. Settings and data

### Environment variables

| Variable | Description |
|---|---|
| `PORT` | Server port (default `4777`) |
| `CLAUDE_BIN` | Path to the `claude` executable |
| `JIMUSHO_PACK` | Asset pack id to use (or `{"pack": "<id>"}` in `data/settings.json`) |
| `JIMUSHO_LANG` | Server language, `ko` or `en`. If unset: the language last picked in the UI, then the system language |
| `JIMUSHO_BOARDS` | Turns the quest board off only when exactly `0` (for troubleshooting) |

Example (macOS/Linux): `PORT=5000 JIMUSHO_LANG=en npm start`
Example (Windows PowerShell): `$env:PORT=5000; $env:JIMUSHO_LANG='en'; npm start`

### Where data is stored (`data/`)

| File | Contents |
|---|---|
| `agents.json` | Teammate settings, session IDs, queues, XP |
| `tasks.json` | The 30 most recent results |
| `jobs.json` | My jobs |
| `quests.json` · `boards.json` | Quests and board keeper sessions |
| `settings.json` | Settings such as the asset pack |

Order drafts are stored only in **this browser**, not on the server.

### Changing the theme

Art and effects come from asset packs (`packs/<id>/`). To make your own, see [`packs/README.en.md`](../packs/README.en.md).

---

## 15. Troubleshooting

| Symptom | What to check |
|---|---|
| Stuck clocking in with a ❗ | The terminal may need your confirmation (folder trust, etc.). Open the `Terminal` and handle it |
| "working folder is missing" | The folder chosen at hire time was deleted or moved. The working folder can't be changed after hiring, so put the folder back or hire again with a new folder |
| The queue isn't moving | Check whether it shows `⏸️ Queue paused`; check the terminal, then `Resume` |
| `Run failed — usage limit reached`, etc. | Check your Claude Code account, plan, and network. The queue is paused |
| `Disconnected — retrying…` | Make sure the server is running. Your drafts are kept |
| Approve button does nothing | Open the `Terminal` and press Enter or Esc yourself |
| Changed rules don't seem to apply | They apply from the next order (locks from the next clock-in). Check with `View instructions` |
| Board keeper shows `Stopped` | Look at the reason (kept exiting, folder trust denied, model unavailable) and click `Clock in again` |
| Port already in use | Pick another port with `PORT` |
| Asset pack fails to load | Check the pack validation errors in the server console |

### Keep in mind

- Teammates are **Claude Code with real permissions**. Use them only in folders and environments you trust.
- The terminal status line of teammates launched by the app is replaced with the app's own. Claude Code you run yourself is not affected.
- Hooks in your `~/.claude/settings.json` (notifications, etc.) run on every turn of teammates and board keepers.

<div align="center">
<sub>Thanks for your hard work today — お疲れ様です! 🍵</sub>
</div>
