<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/ccdeck-horizontal-on-dark.svg">
  <img src="assets/brand/ccdeck-horizontal-on-light.svg" alt="ccdeck" width="274" height="64">
</picture>

# ccdeck — a local dashboard for your Claude Code and Codex CLI sessions

**Answer the one that's waiting.**

ccdeck is a dashboard that runs on your machine and shows every Claude Code and Codex CLI session on it, including sessions you started in a plain terminal, on one board: which is working, which is waiting for you, which is done. From the board you open a session's terminal, answer it, and see each subagent, cost and quota.

[![npm](https://img.shields.io/npm/v/ccdeck?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/ccdeck)
[![npm downloads](https://img.shields.io/npm/dm/ccdeck?color=blue)](https://www.npmjs.com/package/ccdeck)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Node.js >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen?logo=node.js&logoColor=white)](https://nodejs.org)
[![macOS · Linux · Windows](https://img.shields.io/badge/macOS%20·%20Linux%20·%20Windows-supported-6aa9f7)](#requirements)

**macOS** — installs the desktop app

```bash
curl -fsSL https://ccdeck.dev/install.sh | sh
```

**Windows** — installs the desktop app

```powershell
irm https://ccdeck.dev/install.ps1 | iex
```

**Any system with Node.js** — opens the deck in your browser

```bash
npx ccdeck
```

Linux: **[AppImage](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-linux-x86_64.AppImage)** · **[.deb](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-linux-amd64.deb)** — [every download](#desktop-app)

> **Not to be confused with** other projects with similar names. This is the npm package `ccdeck` by Bargan Constantin, at [github.com/BarganConstantin/ccdeck](https://github.com/BarganConstantin/ccdeck) and ccdeck.dev.
> - [cc-deck](https://github.com/cc-deck/cc-deck) is a separate project: a sidebar plugin for the Zellij terminal multiplexer.
> - Claude Deck is a separate project.
> - [agent-deck](https://github.com/asheshgoplani/agent-deck) is a separate project: it runs agent CLIs side by side, each in its own tmux session. ccdeck's retired npm names were `agents-deck` and `agent-dag`; `agents-deck` is not agent-deck.
> - [DrayChou/ccdeck](https://github.com/DrayChou/ccdeck) is a separate project: a terminal UI for managing Claude Code sessions.
> - [wzulfikar/ccdeck](https://github.com/wzulfikar/ccdeck) is a separate project: a macOS menu bar app for Claude subscriptions.
>
> ccdeck is independent. It is not made by or affiliated with Anthropic or OpenAI.

[![ccdeck: one Claude Code session waiting on you, at the top of the session list and in the topbar, its subagents and their tool calls on the canvas above a Codex session and a second Claude Code session at work, and Claude and Codex quota and today's cost in the Usage panel](assets/canvas.png)](assets/canvas.png)

*Generated sessions and invented quota and spend, drawn by the deck itself: `assets/canvas-demo.mjs` writes the log, `node assets/capture-hero.mjs` takes the shot. Click through for full size.*

**ccdeck keeps them in one queue** — every Claude Code session stopped on a human, longest wait first. The topbar names them, and its count is one click to the oldest. That queue is Claude Code's; a Codex session joins it while it waits on an approval or a question, when Codex runs in a terminal set up with ccdeck's terminal integration (**Enable terminal selection**). The canvas under it is both, with every Claude Code subagent on a node of its own.

[ccdeck.dev](https://ccdeck.dev) · [Guides](https://ccdeck.dev/guides/) · [Three steps](#start-in-three-steps) · [What you get](#what-you-get) · [Terminal](#terminal) · [Workspace](#workspace) · [Quick start](#quick-start) · [How it works](#how-it-works) · [What it touches](#what-it-touches) · [Accounts](#accounts) · [Local network](#local-network) · [Options](#options) · [Support](#support-ccdeck) · [FAQ](#questions-people-ask)

</div>

---

## Start in three steps

1. **Install with one command.** Paste one of the lines above into a terminal. ccdeck starts and opens the deck: in its own app after the macOS and Windows commands, in your browser after `npx ccdeck`. On first run it registers its hook with Claude Code.
2. **It finds your sessions.** Claude Code and Codex sessions show up on the board by themselves, each one working, waiting for you, or done, including ones you started in a plain terminal.
3. **Answer the one that's waiting.** A Claude Code session stopped on a permission prompt or a question sits at the top of the Sessions list with how long it has waited. Click its card and its terminal opens beside the board, so you answer right there.

Step by step: [Install ccdeck with npx and see your first session](https://ccdeck.dev/guides/first-run/) · [Install the ccdeck app on Mac, Windows or Linux](https://ccdeck.dev/guides/desktop-app/)

## At a glance

- **Who is waiting on you, and for how long.** Claude Code sessions stopped on a human lead the Sessions list under *Needs you*, longest wait first, and the topbar counts them. [Guide](https://ccdeck.dev/guides/waiting-on-you/)
- **Their terminals, in the deck.** Click a session and type to Claude Code or Codex in a pane beside the board, resume one that ended, or start a new one in any folder. Workspace shows up to four sessions side by side, and **Chat** reads one as a conversation. See [Terminal](#terminal) and [Workspace](#workspace).
- **The tree, not a scroll.** Every Claude Code subagent and tool call on the canvas as it runs; a Codex session shows its tool calls. [Guide](https://ccdeck.dev/guides/read-a-session/)
- **Cost and quota.** Spend per model and per session, and Claude and Codex quota windows as they refill. [Guide](https://ccdeck.dev/guides/cost-and-quota/)
- **Several accounts.** Keep more than one Claude and Codex login and switch from the Accounts panel; near a limit, Auto-switch can move to an account with room. See [Accounts](#accounts).
- **Other machines.** Add a device over SSH to see its sessions in Workspace, or run `ccdeck tui` in a terminal. See [SSH devices in Workspace](#ssh-devices-in-workspace).
- **Also on the board.** opencode and GitHub Copilot CLI sessions.
- **On your machine.** What your sessions contain is never reported anywhere; see [What it touches](#what-it-touches).

### Claude Code and Codex

| Feature | Claude Code | Codex |
|---|---|---|
| Live board: working and done | Yes | Yes |
| Waiting on you: *Needs you* list, topbar count, chime and desktop notice | Yes — permission prompts, questions and finished turns | Limited — approvals and questions, when Codex runs in a terminal set up with ccdeck's terminal integration |
| Subagent cards on the canvas | Yes | No — child sessions are linked to their parent, with their tool calls |
| Tool calls on the canvas | Yes | Yes |
| Terminal in the deck, in Workspace | Yes | Yes |
| Chat view | Yes — answer questions, commands and plans there | Limited — shows commands, edits and plan as steps; answer in Term |
| Resume and reopen a session | Yes | Yes |
| Cost estimates and quota | Yes | Yes |
| Several accounts and Auto-switch | Yes | Yes |
| Share logins between your machines (Local network) | Yes | Yes |
| `ccdeck tui` in a terminal | Yes | Yes |
| Telemetry Radar | Yes | No |

ccdeck's terminal integration is **Enable terminal selection** in the default Codex account's **⋯** menu; open a new terminal after it. A Codex that the deck starts in its own pane does not report its approvals. Details and limits: [FAQ](https://ccdeck.dev/#faq).

---

## Why

Four agents running, and the machine has been quiet for twenty minutes. One of them stopped to ask something and you did not see it go by. From the outside every terminal tab looks the same — the one that is working and the one that has been holding a permission prompt since the coffee — so you find it by clicking through them, and the agent that was closest to finished is the one that has been waiting longest.

ccdeck answers that in one place: every session stopped on a human is at the top of the Sessions list with the wait beside it, longest first, and the topbar names them beside a count that goes straight to the oldest one. The question stops being *which tab* and becomes *this one*, and that session's terminal opens right there, in the deck.

That is the sharp end of a wider problem. An agent session is a tree, but a terminal shows it as a scroll: five subagents working in parallel arrive as one interleaved column of text, and the questions you actually have — *what is running right now, what did that subagent do, which one is stuck, what is this costing* — are the ones the scroll answers worst.

ccdeck draws the tree instead. It is local and needs no configuration: it registers a hook, listens, and paints.

## What you get

One canvas. No tabs. No kanban.

The deck opens on these seven pictures the first time it runs — they are the whole tour, and `Take the tour` on an empty canvas brings them back.

<table>
<tr>
<td><img src="assets/guide/welcome-1.svg" width="440" alt="Sessions waiting on you lead the session list, under Needs you."></td>
<td><img src="assets/guide/welcome-2.svg" width="440" alt="Click a card: its terminal opens in Workspace, so you can answer there."></td>
</tr>
<tr>
<td align="center"><sub>Sessions waiting on you lead the session list, under Needs you.</sub></td>
<td align="center"><sub>Click a card: its terminal opens in Workspace, so you can answer there.</sub></td>
</tr>
<tr>
<td><img src="assets/guide/welcome-3.svg" width="440" alt="Workspace puts up to four sessions side by side. Ctrl+` switches to it."></td>
<td><img src="assets/guide/welcome-4.svg" width="440" alt="The Inspector shows every agent, subagent and tool call, with cost and time."></td>
</tr>
<tr>
<td align="center"><sub>Workspace puts up to four sessions side by side. <kbd>Ctrl+`</kbd> switches to it.</sub></td>
<td align="center"><sub>The Inspector shows every agent, subagent and tool call, with cost and time.</sub></td>
</tr>
<tr>
<td><img src="assets/guide/welcome-5.svg" width="440" alt="Left edge: Sessions, Accounts, Settings at its foot. Right: Usage and This machine."></td>
<td><img src="assets/guide/welcome-6.svg" width="440" alt="Switch Claude and Codex accounts. Paired machines repair each other's expired logins."></td>
</tr>
<tr>
<td align="center"><sub>Left edge: Sessions, Accounts, Settings at its foot. Right: Usage and This machine.</sub></td>
<td align="center"><sub>Switch Claude and Codex accounts. Paired machines repair each other's expired logins.</sub></td>
</tr>
<tr>
<td colspan="2" align="center"><img src="assets/guide/welcome-7.svg" width="440" alt="Run claude or codex in any folder, or use New session. It appears here."></td>
</tr>
<tr>
<td colspan="2" align="center"><sub>Run <code>claude</code> or <code>codex</code> in any folder, or use New session. It appears here.</sub></td>
</tr>
</table>

| | |
|---|---|
| **Blocked on you** | A permission prompt, or a finished turn waiting for your next instruction, sorts that session to the top of the Sessions list with how long it has been stuck — longest wait first, so the oldest block is the first row. A permission prompt also puts a count in the topbar that jumps straight to it, and the session's name beside it, with how long it has waited and on what — one click from its card. For Codex, an approval or a question counts when Codex runs in a terminal set up with ccdeck's terminal integration; see [Claude Code and Codex](#claude-code-and-codex). |
| **Its terminal, in the deck** | Click a session's card and its terminal opens in Workspace: type to Claude Code or Codex there, resume a session that ended, or start a new one in any folder. **Workspace** puts up to four side by side. See [Terminal](#terminal) and [Workspace](#workspace). |
| **What each session is doing** | The note tied to each session's card — and the line under its row in the Sessions list — says it while it works: the sentence the newest reply wrote, or the description on the command it ran. Once the turn is over it keeps the last thing the session did, until Claude Code's recap takes its place. A background session (`claude --bg`, or one started from `claude agents`) shows Claude Code's own line instead, read from its job folder in `~/.claude/jobs`: the question it is stuck on and the reply Claude Code suggests, or the headline of what it got done. No model is called for any of it. A Codex session, read from its rollout log, has the note only while a turn runs, and it says the first line of the prompt that began the turn: no line is taken from a Codex reply, and no recap follows. |
| **Live DAG** | Nodes are agents and edges are spawns; each agent's latest tool calls sit beside its node and light up while they run. In-flight edges animate, settled ones dim. |
| **Both providers, one canvas** | Claude Code through hooks, Codex through its rollout log. The card names a Codex session, and the Inspector shows each session's model (`Opus 5`, `GPT-5.5`). Codex child sessions are connected when their rollout records an explicit parent. Each thread keeps its own tool calls and token totals. |
| **Cost and quota, live** | Spend per model and per session, plus Claude and Codex quota windows as they refill. |
| **Tool activity** | Which tools and commands your Claude Code and Codex agents ran on this machine, over the last day or up to 90 days: how many calls, how long they took, which ones fail. Kept on this machine and nowhere else. |
| **Skill activity** | Which skills your agents used, whether you typed them or the agent called them, how often and when last — on the right stripe, below Tool activity. Kept on this machine and nowhere else. |
| **Jira beside your agents** | Connect Jira Cloud or Jira Server / Data Center in **Settings › Integrations**, and a Jira control joins the left stripe (`I`). It opens a board's backlog laid out the way Jira's Backlog page lays it out — active sprints first, then the future ones and the backlog, in Jira's rank order, with the board's own quick filters, *Only my issues* and *Hide done* — and an issue's description, comments, attachments and sub-tasks beside the list. Browsing only reads; from an issue's details you can add a comment or change its status, and on a Scrum board ordered by Rank you can also drag issues, or use **Move**, to reorder them or send them to another sprint or the backlog (see [What it touches](#what-it-touches)). |
| **GitHub and GitLab beside your agents** | Connect GitHub, or GitLab.com or your own GitLab, with a personal access token in **Settings › Integrations**, and its control joins the left stripe. It opens the screens you already work through on GitLab — Branches, Merge requests (Pull requests), Pipelines (Actions) and Issues, for one project or across them — with the merge request, branch, pipeline with its jobs and the failed job's last log lines, or issue beside the list. Paste a link to open it. Read-only: it never comments, approves, merges or re-runs anything. |
| **Double-click to inspect** | Any card opens its prompt, tool calls, token usage and timing in the Inspector. A single click opens its session's terminal pane; with the terminal turned off, it selects the card and frames its session. |
| **Survives restarts** | Events are appended to this platform's log directory (see `--history` below) and replayed on open. |
| **Accounts without a terminal** | Sign a new Claude account in, move one or your whole set to another machine, rename, reorder, remove — from the panel. |
| **Logins that repair each other** | A Claude login that expires on one of your machines is copied back from another machine on the same network that still has it — see [Local network](#local-network). |
| **Knows when it is stale** | Node caches modules at startup, so an upgraded-while-running deck keeps executing old code. This one says so, and can restart itself when nothing is running. |
| **Workspace scoping** | `--scope` for the current directory, `--workspace <path>` for any subtree — for Claude Code and Codex alike. |

Step by step: [See which Claude Code session is waiting for input](https://ccdeck.dev/guides/waiting-on-you/) · [See Claude Code subagents and tool calls live](https://ccdeck.dev/guides/read-a-session/)

## Terminal

Your sessions' terminals are inside the deck, for Claude Code and Codex alike, on Linux, macOS and Windows. Click a session's card on the board and its terminal opens in Workspace, or press **Open** under its title in the Inspector to open it in a pane beside the board, with the keys in it either way: type to the agent as you would in any terminal. **✕** closes the pane, and the session keeps running.

What the pane does depends on where the session runs:

| The session | The pane |
|---|---|
| was started in the deck | attaches to it |
| runs in your own tmux (Linux, macOS) | joins that tmux pane, at its size |
| is a Claude Code background session | attaches to it |
| runs in another terminal | says so. Quit it there, and the pane offers **Reopen here**, with the same conversation |
| has ended | offers **Reopen here**, which resumes the same conversation |

Ending an agent yourself (`/exit` or `Ctrl+D`) closes its pane, and the session stays in the list. After a crash or a kill, the pane keeps its last frame and offers **Reopen here**.

**New session** starts Claude Code or Codex in a folder: **+ New session** above the board while a pane is open, or **+** at the top of the Sessions list in Workspace. One field, *Search projects or enter a path*, searches your projects and the folders you used before, and takes a full path. The deck checks the folder before it starts, and says so if the agent cannot open it. For Claude Code it also offers the model, the permission mode and a new git worktree, and **Skip permission checks**: off each time New session opens, and when you turn it on, that one session starts with `--dangerously-skip-permissions`, so Claude runs tools without asking for approval. Claude Code itself refuses it when it runs as root and where your organization's settings turn it off; the pane then keeps what it said. `Ctrl+Enter` (`⌘+Enter` on a Mac) starts.

**Next ask.** With a pane open, **Next ask** in the bar under the terminal, or `N` with the keys on the board, opens the next session waiting on you, with the keys in its pane. It never moves on by itself, so a `1` you type always answers the prompt you are looking at.

**Text size.** The terminal has its own text size, apart from the page's: **Aa** in the pane's header, or `Ctrl+=`, `Ctrl+-` and `Ctrl+0` while the pane has the keys (`⌘` on a Mac). Every pane in this browser uses the same size.

| Key | Does |
|---|---|
| click a card | open its session's terminal pane in Workspace, with the keys in it |
| `J` `K`, then `Enter` | with a pane open: step through the sessions beside it, then type into one |
| `N` | with a pane open: the next session waiting on you |
| `Ctrl+Shift+X` (`⌃⇧X` on a Mac) | give the keys back to the board |
| ``Ctrl+` `` (Control on a Mac too) | switch between Board and Workspace, from inside a terminal too |
| `Ctrl+=` `Ctrl+-` `Ctrl+0` (`⌘` on a Mac) | larger, smaller and normal terminal text |

In a browser tab, the browser keeps `Ctrl+W`, `Ctrl+T` and `Ctrl+N` for itself; **⤢** full screen, or the [desktop app](#desktop-app), gives them to the session.

**On by default.** **Settings › General › Experimental › Command Panel** turns the terminal off. That closes the panes, not their sessions: they keep running, and are back when you turn it on again. On Linux and macOS, a session started here runs in the deck's own tmux, apart from yours, which is what keeps it running when its pane closes or the deck restarts; that needs tmux 3.2 or newer installed on the machine — `brew install tmux` on a Mac, your distribution's `tmux` package on Linux. Without it, the pane says **tmux · not found on this machine** (or **tmux · older than 3.2 on this machine**), and **Check again** looks again once it is installed. Windows on ARM has no terminal yet; the rest of the deck works there as usual.

**The engine.** The terminal runs through ccdeck's terminal engine, a separate program under its own licence that comes with ccdeck: npm installs the one for this machine, and the desktop app carries it. It is checked against ccdeck's signature before every start. **Settings › General › Experimental** shows its version under **Terminal engine**, with **Check for an update** and **Remove the engine**. When ccdeck came without it — an install made with `--omit=optional`, or a git checkout — the pane says **The terminal needs its engine** and offers **Install the engine**, which downloads that same package from the npm registry, or **Install from a file…**. See [What it touches](#what-it-touches) and [License](#license).

## Workspace

**Workspace**, beside **Board** in the top bar (``Ctrl+` ``), puts sessions side by side: up to four panes, with the Sessions list on the left.

- **Open one beside the others**: press `⇧↵` on its row in the Sessions list, or drag the row onto a pane's edge. Dropped on the middle of a pane, it shows there instead.
- **One pane has the keys**, and the others keep running. `Enter` on a row shows that session in the pane with the keys, ready to type; `1` to `4` move the keys to that pane, counted left to right, then top to bottom.
- **✕** empties a pane, and its session keeps running. **⤢** fills the Workspace with one pane. The lines between panes, and the Sessions list's edge, drag to resize.
- **Rename** a session where its name is drawn: double-click it, press `F2` on its row, or use the pencil in the pane's header. The name shows everywhere in the deck, and is saved in the session's own conversation too, where Claude Code and Codex keep a session's name. A running Claude keeps the name it holds and writes it back over any other, so a Claude session that is running gets its new name on its next prompt: the deck shows it at once, and the hook hands it to Claude then, which renames the session as `/rename` would. A tab shows the name Claude prints under its prompt.
- **Chat | Term**: a Claude Code or Codex session's pane offers both. **Chat** shows the conversation, and you can reply from it while the session's terminal is open here; **Term** is the terminal itself.

A window too narrow for the panes shows the one with the keys, and a strip names the others. Phones have no Workspace: a session you tap opens in a pane of its own, with **‹** back to the board, and **More** in the dock has **Open the Command Panel**.

## Quick start

```bash
npx ccdeck
```

Opens **http://127.0.0.1:4317**, shows a seven-picture tour the first time, and registers the Claude Code hook on first run. If something else already holds 4317, the deck takes a port between 4318 and 4400 instead and prints the address it ended up on — that line in the terminal is the one to trust. Start any Claude Code or Codex session and the board fills in live; click its card to open its terminal in the deck.

The deck keeps running after you close the terminal, and starts again when you
log in. **`ccdeck --stop` is the off switch**; `Ctrl+C` only cancels a start that
is still printing. `ccdeck --status` says what is running, and `--foreground`
holds the terminal the way every version before 3.20 did.

Sessions already working when ccdeck starts can appear with a **restored** marker. Codex recovery reads recent unfinished turns from local rollouts; an absent ending does not confirm that its process is still running. On macOS and Linux, Claude recovery verifies a busy session against its process-start identity. **Settings › General** has a separate startup-recovery switch for each provider. Earlier tool calls are not replayed. [Recovery behavior and limits](docs/features/session-recovery.md).

The panels open from two stripes, one on each edge of the window, each door on the side its panel opens. The left stripe holds **Sessions** and **Accounts**, then **Account capacity** and the **Reset calendar**, then a door for each connected Jira, GitHub or GitLab and **Explore integrations**; **Radio** and **Settings** sit at its foot. The right stripe holds the **Inspector**, then **Usage** and **This machine**, then **Usage history**, **Tool activity** and **Skill activity**, then **Browser watch** and **Telemetry Radar**. Each panel shows or hides beside the canvas, and several can be open at once. Point at a door, or Tab to it, and its hint names its key — `S`, `A`, `D`, `U`, `M`, `H`, `B` — while the single-key shortcuts are on; Account capacity, the Reset calendar, Tool activity, Skill activity, Telemetry Radar and Radio have none. **Hide words**, at the foot of the left stripe, folds both stripes to their icons. **Search** in the top bar (⌘K or Ctrl+K, which works with the single keys off, or two quick taps of `Shift` from anywhere, a terminal pane and Chat too) opens any of them, a setting or a session by name. On a phone the board is a full-width stack of cards, and the panels are in a dock along the bottom: Accounts, Sessions, Usage and Machine, with the rest, Settings included, behind its **More**.

**The board** draws each session as a card, grouped by project, and a card's colour says its state. The top bar counts the sessions working and done, and **Board | Workspace** beside Search switches the view. The **⋯** among the canvas controls holds the board's commands — **Re-arrange the canvas** (`R`), **Clear the deck…** (`C`), **Open the Command Panel** and **Keyboard shortcuts** (`?`) — and which kinds of tool call the cards show. The board always stays live: nothing pauses it. `J` and `K` walk the cards, `N` goes to the next session waiting on you (`Shift+N` back), and `P` peeks at the selected card without opening anything. **The Sessions list** reads like an inbox: **Needs you** first, longest wait first, then **Done · new**, **Working** and **Done**; a row stays put while your pointer is in the list. **The Inspector** is about the session in focus, in three tabs, **Agents**, **Time** and **Context**, with its next step under the title: **Answer** for a session waiting on you, **Open** for any other, and **Show recap** beside it once a Claude Code session has finished.

Two notes can appear at the bottom of the canvas: **Undo**, for a few seconds after `R` or the re-arrange button lays the canvas out again — `Ctrl+Z` (`⌘Z` on a Mac) does the same — and **Fit all**, after you have panned or zoomed, which fits every session on screen again and keeps new ones in view.

Everything the page lets you set apart from the music — the theme, the text size and spacing, the character on the canvas, the single-key shortcuts, the sounds and notifications, how long Tool activity keeps its history — is in **Settings**, at the foot of the left stripe (on a phone, in the dock), or `Cmd+,` (`Ctrl+,` on Windows and Linux); the music is in **Radio**, below. Changes apply immediately except startup recovery, which applies at the next server start. **Settings › Appearance** holds thirteen color themes, Ink the newest, a light one with warm paper surfaces and charcoal text — a fresh install starts in Rider Black rather than following your system's light or dark setting, a theme you picked stays, `T` steps through all thirteen, from inside any dialog too unless you are typing in a field, and the deck fades from one theme to the next over 180 ms, or switches at once when your system asks for reduced motion — and the character: Deck companion, Fox or Penguin, with a switch to hide it. **Settings › Text & density** has five text sizes — Smallest, Smaller, Default, Larger and Largest, 11, 12, 13, 15 and 17 px for body text — and five densities for the spacing in lists, panels and controls: Tightest, Tighter, Compact, Default and Comfortable, at 30%, 50%, 70%, 100% and 140% of the designed spacing. Both are kept in this browser, and neither is a zoom: your browser's zoom and the canvas's stay where they were, the panels widen for larger text, and the cards on the canvas follow it. **Reset to defaults** puts both back. The sounds and how loud each tone is are in **Settings › Sounds**, which `V` opens straight away; `Shift+M` turns sounds off or on from anywhere. With **While the deck is closed** on in **Settings › Notifications** (off until you turn it on), a session that finishes its turn sends a notification while the deck is out of sight, as one waiting on you does. `?` lists every key. If you use voice control or press letters by accident, turn off **Single-key shortcuts** in **Settings › Keyboard**, which also lists every shortcut: letters, digits and `?` then do nothing, while `Cmd+,`, `Esc`, `Enter`, `Tab`, `Delete` and the arrows keep working. **Settings › Claude Code**, there when Claude Code is, changes twelve of Claude Code's own settings in your `settings.json` — whether your sessions take messages from and can find each other, auto memory, automatic compaction, how long conversations are kept, checkpoints for rewind, the Co-Authored-By credit, the terminal's tips, turn duration and motion, and the update channel. It shows only what it read: a value that comes from somewhere else, such as an environment variable or your organization, is said under its row, and a `settings.json` it cannot read shows no values, only why. Below them it lists every setting Claude Code documents, the ones your file sets first, each with a link to Claude Code's reference (see [What it touches](#what-it-touches)).

**Radio**, at the foot of the left stripe (pressing the character on the canvas plays it too), opens a responsive Radio Explorer with a large interactive map, station discovery and a persistent player. Filter by country, sound or language, save favorites, return to recent stations, or choose **Surprise me**. Your existing Claude FM, Lofi Girl and custom streams are under **Your streams**. Select a station to inspect it, then press Play to listen; closing Radio or hiding the character keeps it playing. Favorites, history and the last catalogue are saved in this browser. Control music directly in Radio Explorer; character settings are in **Settings › Appearance**.

**Tool activity**, on the right stripe below Usage history, is a page of which tools and commands the Claude Code and Codex agents on this machine used. For the last 24 hours, 7, 30 or 90 days, and both CLIs or one, it lists each tool's calls, its total and usual time and its failures, sortable by any of them and searchable, under up to three findings worth a look: the tool that takes the most time, one that fails often, the slowest. A row opens that tool's details beside the list: who used it, its calls per day, its latest and slowest calls. A shell command counts per operation — `git status`, `git push` and `npm run build` are rows of their own — and an MCP tool under its own name. A call's time runs from the agent starting the tool to its result, so it includes any wait for your approval, and Claude Code and Codex time their tools differently. **Skill activity**, the next door on that stripe, lists the skills those agents used, ranked by uses, with when each last ran: a skill Claude calls, a slash command you type (when every Claude Code on the machine is 2.1.116 or newer — see [How it works](#how-it-works)), a skill you pick in Codex, and one Codex picks itself, counted when it reads that skill's instructions. The same command run again in a session with the same arguments, such as a `/loop` tick, is a repeat and is left out of the count. A skill opens its details: its uses per day, the projects it ran in, and its latest uses, each linking to its session while that is still on the canvas. It counts what the deck captures from the first time it runs at 3.42.0 or later — earlier sessions are not read back — and it is kept apart from the canvas: Clear empties the canvas and leaves the tool history. What it keeps, and where, is in [What it touches](#what-it-touches).

No config file. ccdeck uses the Claude and Codex logins you already have. What your sessions contain — your prompts, the replies, the files they touch — is never reported anywhere. The deck does send usage reports, on by default: its version, your system, your IP address and a device fingerprint, rough counts such as how many sessions ran in a day, the provider names (Jira, GitHub or GitLab) for any locally saved tracker connections and how many of each are saved, and the errors it hits. Only these three provider names and a count of each, capped at 50, are included in the daily connection snapshot — never tracker URLs, connection IDs or names, account details or tokens; when the deck cannot read its list of connections, the snapshot says only that. The snapshot says what is configured, not whether a connection is still valid. It has no switch for them; `AGENTS_DECK_NO_REPORTS=1` keeps them off from the first start.

**The deck cannot steer your agent.** The hook it installs is a forwarder: it POSTs the event and exits `0`. Exit codes and stdout are the two channels Claude Code's hook protocol gives a hook for allowing, denying, deferring or rewriting the tool call it was told about. This one never uses the exit code, and writes to stdout in one case only: when you rename a Claude session in the deck while Claude runs it, the session's next prompt carries the new name back as Claude Code's `sessionTitle`, once. That renames the session as `/rename` does and changes nothing the agent does. `src/web/__tests__/hook-read-only.test.ts` pins both halves and that one exception, over the source and by running the real script. A [terminal pane](#terminal) is a different thing on purpose: it is the session's own terminal, so what you type there reaches the agent, as it would in any terminal.

What the deck does write, and the short list of what does leave the machine, is in [What it touches](#what-it-touches).

Step by step: [Install ccdeck with npx and see your first session](https://ccdeck.dev/guides/first-run/). When a session does not show up: [Troubleshoot ccdeck: status, logs, port and hooks](https://ccdeck.dev/guides/troubleshooting/)

### Desktop app

The same deck as an app: it starts the deck itself and puts an icon in the menu bar (the tray on Windows and Linux) that counts the Claude Code sessions stopped on a permission prompt or a question — the number sits beside the icon on macOS, and in the icon's tooltip and menu on Windows and Linux. With **Notifications while the deck is closed** ticked in that menu, which starts off, it also sends a notification while the window is closed wherever an open page would have played a sound, with the deck's own tone on macOS. The app also shows the [account notifications](#accounts), silently and whether its window is open or closed. It needs no Node.js, and it carries the terminal engine for its system, so the [terminal](#terminal) needs nothing more than tmux 3.2 or newer on Linux and macOS. The deck it starts is given whichever of the variables in the environment table further down your login shell sets — `AGENTS_DECK_NO_REPORTS` and `CLAUDE_CONFIG_DIR` among them — however the app was opened, as a deck started from a terminal would be. If a deck from `npx ccdeck` is already running, the app uses that one rather than starting a second, and replaces it only when it is older than the one the app carries.

| System | Download |
| --- | --- |
| macOS, Apple silicon | [ccdeck-mac-arm64.dmg](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-mac-arm64.dmg) |
| macOS, Intel | [ccdeck-mac-x64.dmg](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-mac-x64.dmg) |
| Windows, x64 | [ccdeck-win-x64.exe](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-win-x64.exe) |
| Linux, x86-64 | [AppImage](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-linux-x86_64.AppImage) · [.deb](https://github.com/BarganConstantin/ccdeck/releases/latest/download/ccdeck-linux-amd64.deb) |

- **macOS** — not notarised by Apple yet, so the first launch asks once: System Settings, Privacy & Security, Open Anyway. Installing from a terminal skips that step; the one-line command is under Download on the site.
- **Windows** — installs for your user, with no admin prompt. It is not signed yet, so SmartScreen asks once: More info, then Run anyway.
- **Linux** — on Debian and Ubuntu take the **.deb**: it installs with a double click and puts ccdeck in the applications menu. The AppImage is one file for every other distribution, and a browser saves it without the permission to run, so it does nothing at all until you give it one back — `chmod +x ccdeck-linux-x86_64.AppImage`, then open it. The icon also needs a tray to sit in: KDE and waybar have one, and GNOME needs the AppIndicator extension.

The window is the deck under one compact toolbar that follows its theme, with the system's own window controls; on Windows and Linux the **Application menu** button at the toolbar's left end opens the app's menu.

The app keeps itself current from this repository's releases, and installs an update only if it carries ccdeck's own signature. It installs on Quit, when you choose **Restart to update**, or by itself and restarts into the new version — but only once the app has been left alone for a minute (its window closed or not in focus) and none of your agents has been working or waiting for a minute. If your agents never stop, it waits a day for them and then installs at the next quiet minute; the deck is gone for a second or two, which can leave a gap in the drawing of a turn, and the agents carry on. **Later**, on the notice that an update is ready, holds it off for 24 hours. While it waits, the app looks again every half hour for a newer release, so it installs the latest one rather than one that is already behind. On the .deb, where installing asks for your password, it installs only when you choose Restart to update. **Check for updates**, in the icon's menu or in What's new, asks the app's own updater. On Windows, **Restart to update** stops the deck the app started before the installer runs.

**Terminal commands are installed separately.** The desktop app updates its own copy of ccdeck, but a global npm `ccdeck` keeps its version until you update it, so a command such as `ccdeck tui` may meet an older copy that answers `unknown option tui`. From this version on, the deck updates that copy itself a few minutes after it starts, when it is a global npm install of `ccdeck` you can write to without `sudo` — see [Updating](#updating). Otherwise **Settings › About** names the older `ccdeck` on your PATH with the command that updates it — usually `npm install -g ccdeck@latest` — and a `ccdeck` from this version on says the same in the terminal when it meets a newer deck. Run it, then open a new terminal and retry. To check which copy a terminal starts, run `command -v ccdeck` (macOS, Linux) or `Get-Command ccdeck` (PowerShell), and `npm list -g ccdeck --depth=0`.

Step by step: [Install the ccdeck app on Mac, Windows or Linux](https://ccdeck.dev/guides/desktop-app/)

### Starting in a project

**New session** offers folders from current sessions and recent choices, followed
by nearby Git repositories. Open **Worktrees** to see linked checkouts grouped
by repository. Search by project, worktree name, branch or path. You can also
choose another folder or enter a full path. Enter selects a folder. Start
(or ⌘/Ctrl+Enter) launches the chosen agent in that folder.

Discovery looks in Desktop, Documents, Developer, Projects, repos, Code, src and
workspace under your home folder, including lowercase Projects/Code variants.
It checks directory entries and Git worktree metadata. Hidden folders, dependencies
and nested symlinks are skipped during the folder scan. Linked worktrees registered
with an indexed repository can appear even when they live outside the scanned folders.
The scan goes at most three levels deep, with directory, entry and result caps
and a short time budget; a partial-result message appears if a cap is reached
or a directory cannot be read because of its permissions.
Results are cached for 30 seconds. A folder outside these locations can always
be chosen explicitly.

## Requirements

- Node.js ≥ 18 — macOS, Linux and Windows. The floor is checked on every run: CI installs the packed release on Node 18 and boots it, so the badge is a measurement rather than a claim
- Claude Code CLI or OpenAI Codex CLI (or both)
- Optional: [claude-swap](https://github.com/realiti4/claude-swap) for the Accounts panel; the deck can install it for you
- For the [terminal](#terminal) on Linux and macOS, tmux 3.2 or newer: `brew install tmux` on a Mac, your distribution's `tmux` package on Linux. Its engine is nothing to install: npm brings the terminal engine for this machine with ccdeck, and the desktop app carries it. Windows on ARM has no terminal yet
- Nothing else. On Apple Silicon the deck fetches [`macmon`](https://github.com/vladkens/macmon) itself for the temperature rows; see below.

### Claude Telemetry Radar (macOS, Linux and Windows)

Open **Telemetry Radar** from the right stripe, or from
**More** in the dock on a phone. Three views keep configuration, observed traffic and saved files separate:

- **Monitor** lists decoded messages and unreadable connection observations.
  The empty view shows one workspace. History controls and filters appear under
  **Filters and history** once activity arrives; the inspector appears alongside
  the list. Filter by session, destination or message type, then select a message for its
  readable overview or decoded **JSON**. Session attribution comes from IDs in
  the captured payload; absent IDs remain unidentified, and an export containing
  multiple session IDs is shown under each matching session. **With prompt**
  narrows the list to exports carrying prompt fields, redacted ones included,
  and their rows preview the exported text. The overview leads with what an
  export holds — error, prompt, response, project, tool, model, tokens, cost —
  and keeps the rest under **All record fields**; the JSON tree can be searched
  and collapsed. Drag the divider, or focus it and use the arrow keys, to size
  the list.
- **Configuration** shows configured destinations, telemetry/content flags and
  their sources. Enabled flags are highlighted and recognized boolean values
  are shown as written. These are settings-file evidence, not confirmation of a
  running session's effective environment. Credentials and endpoint paths stay
  hidden. Each recognized telemetry/content flag has a switch that saves its
  value to Claude's user settings for new sessions, including a flag no settings
  file names yet, which shows **Not set** with its switch off. Flags set by
  organization or managed settings show **Managed** beside a locked switch and
  require an administrator to change;
  Radar does not rewrite cached organization policy. Controls are unavailable
  when configuration cannot be verified. Unknown values offer explicit
  **Enable** and **Disable** actions.
- **File** opens a local JSON or JSONL file, lists its records and shows the
  original text. Files stay in the browser and are never uploaded. Search and
  session filtering narrow the list. Inputs are bounded to 10 MB and 10,000
  lines; the first 200 matching rows are displayed. File contents alone do not
  prove that a record was sent.

Radar monitors by itself, always: there is no Start, no Stop and no
destination to pick. ccdeck finds Claude Code's collector — from Claude's
settings, a running session's environment (a collector named by host is looked
up), the collectors it found before, or an active IPv4 OTLP/gRPC connection on
port 4317 — and runs the capture itself, as the user running ccdeck, with no
command to paste into a Terminal or PowerShell tab. It looks every five seconds
while Radar is open and about once a minute while it is closed, retries after a
capture-process failure or network interface change, and remembers the
collectors it found across server restarts.

Packet capture needs an administrator once. When it is missing, Monitor shows
**Allow packet capture once**, says what will change, and **Allow capture…**
opens the system's own password prompt:

- **macOS** — ccdeck adds a small helper of its own,
  `/Library/LaunchDaemons/dev.ccdeck.chmodbpf.plist`, which does at every
  startup what Wireshark's
  [ChmodBPF](https://www.wireshark.org/docs/wsug_html_chunked/ChBuildInstallOSXInstall.html)
  does: it lets the `access_bpf` group read the packet-capture devices, and
  your user joins that group. This startup's devices are handed to you
  directly, so capture starts without logging in again. A Mac with Wireshark's
  ChmodBPF already set up needs nothing.
- **Linux** — ccdeck installs `tcpdump` with your package manager (apt, dnf,
  zypper or pacman) when it is missing, then lets it capture
  (`cap_net_raw,cap_net_admin`) and limits running it to your own group. A
  `tcpdump` update replaces the file and drops this; Radar then asks again. The
  desktop app's `.deb` recommends `tcpdump`, so apt installs it with the app.
- **Windows** — [Wireshark with Npcap](https://www.wireshark.org/download.html)
  (ccdeck runs its `dumpcap`), which you install yourself: Npcap's free edition
  may not be installed by another program.

Where no password prompt can open — a deck reached over SSH, a Linux desktop
with no polkit agent — Radar writes the same setup script to
`~/.agents-deck/radar-capture-setup.sh` and shows the one `sudo` command that
runs it. Nothing else is changed without that password. A blocked capture shows
its permission or reconnecting state rather than claiming to be listening, and
capture starts by itself as soon as access is granted.

Each destination gets its own decoder, up to eight destinations per capture.
Linux captures routed and loopback traffic through `any`; macOS resolves the
route's interface and Windows resolves its Npcap adapter or loopback interface.
The UI shows how many destinations are actually listening.

Passive decoding supports plaintext IPv4 OTLP/gRPC over HTTP/2, including gzip.
Encrypted or incomplete traffic appears as an observation without invented
JSON or session attribution. Existing connections may need to reconnect
naturally before decoding begins. Capture does not redirect traffic or change
Claude's settings. It is filtered by address, not process: other apps sending
there can also appear. Model API traffic and Enterprise server-side capture
are outside its coverage.

The inspector distinguishes observed transfer, collector acceptance, partial
success and rejection. Acceptance does not prove final backend storage. Contents
come from captured traffic, not local conversation transcripts. Messages remain
in local server memory for 24 hours, up to 2,000 exports and a 32 MiB encoded
payload budget; unreadable observations are capped at 2,000 for 24 hours. The
oldest entries are removed when a limit is reached. Closing the modal preserves
history; restarting ccdeck removes it.
No capture file is written. **Pause list** pauses display, not capture or retention;
**Clear history** removes the decoded messages and connection observations; monitoring continues.

Monitoring continues while ccdeck runs and starts again with it;
`AGENTS_DECK_NO_RADAR=1` keeps a deck from looking for a collector or capturing
at all. Closing the modal or browser does not stop capture. Only the collector destinations are
saved, never packet contents, tokens or decoded messages. Capture contents are
available through the local loopback UI, not LAN endpoints. Local clients of
the same server share its capture.

Configuration and connection sampling runs every five seconds while Radar is
open and the browser page is visible, and about once a minute in the
background, to find the collector. A connection does not prove an upload, and absence of
observed traffic does not mean telemetry is disabled. Native-process sampling
can miss short-lived connections and Node wrappers. Windows samples native
Claude processes with PowerShell; Linux uses process names and owned `/proc`
sockets; macOS uses `ps`/`lsof`. A Windows workspace may be unknown because the
connection API does not expose the process's working directory. Settings and
file inspection do not require packet-capture tools.

For platform verification, run `node scripts/verify-radar-platform.mjs`.
Add `--live` to send an isolated synthetic loopback export through the real
capture tool and verify its decoded contents and collector receipt. This needs
capture permissions and development dependencies. See the
[Wireshark capture reference](https://www.wireshark.org/docs/man-pages/dumpcap.html)
for Npcap and binary pcap output.


### NVIDIA GPU readings

On Linux and Windows, the Machine panel can show each NVIDIA GPU's utilization,
allocated and total video memory, temperature and power. This requires the
NVIDIA driver's `nvidia-smi` command on `PATH`; ccdeck installs nothing.
Unavailable driver fields say “Unavailable”, and devices without a current
reading are hidden. Successful readings refresh every five seconds; a failed
probe clears the reading and retries after a minute. GPU history is not recorded.
These are readings from this machine, not the GPUs running a cloud model.
Existing Thermal sensors remain separate.

### Temperature, per machine

The machine panel shows a **Thermal** section only where the machine actually answers, and it never invents a reading — no sensor means no row.

| | reads | needs |
| --- | --- | --- |
| Linux | `/sys/class/hwmon`, then `/sys/class/thermal/thermal_zone*`; on Intel, `thermal_throttle/package_throttle_total_time_ms` for throttling — the share of time the clock was held down | nothing |
| Windows | CPU performance limit from `Win32_PerfFormattedData_Counters_ProcessorInformation`; temperatures from an ACPI thermal zone, through the `Thermal Zone Information` counter, then `MSAcpi_ThermalZoneTemperature` — drawn only once its value has changed; then LibreHardwareMonitor's web server if it happens to be running | nothing for the CPU limit where Windows publishes it; temperature availability varies, see below |

On Windows the throttling row can appear even without a temperature sensor. It
shows the largest reported CPU performance reduction below nominal performance:
a Windows limit of 62% appears as 38% held back. This counter includes power
policy, firmware and thermal constraints; it does not identify overheating or
measure lost turbo boost. A 0% row means Windows reports no cap below nominal,
not that every hardware-level thermal restriction has been ruled out. Missing
counters stay unavailable. No driver or administrator access is required.
| macOS, Intel | `osx-cpu-temp` for the CPU proximity sensor, `ioreg` for the GPU, `pmset -g therm` for throttling | optional `brew install osx-cpu-temp` for CPU degrees; GPU and throttling need nothing |
| macOS, Apple Silicon | `macmon`, which the deck fetches for you | nothing |

Intel CPU degrees use an existing `osx-cpu-temp` installation from either Homebrew prefix. It runs without `sudo`; ccdeck does not install it automatically. A missing tool or unavailable sensor leaves the CPU row absent.

Apple Silicon needs a different tool, and it is not an oversight. No command that ships with macOS prints a temperature on an M-series Mac: `powermetrics` needs root, `pmset -g therm` records nothing there, and the sensors sit behind a private API that only native code can call. [`macmon`](https://github.com/vladkens/macmon) reads them without `sudo` and covers M1 through M5.

You do not have to install it. The deck downloads the published binary into `~/.agents-deck/tools/macmon` — the same place it already keeps `uv` — verifies it against the SHA-256 the GitHub release publishes, checks that it runs, and only then uses it. Not through Homebrew, because a machine without Homebrew would need Homebrew installed first, and that is a large thing to do to somebody who asked for a dashboard. It happens in the background, after the deck is already up, and never on the first run's critical path.

It is skipped entirely on a machine that already answers, on an Intel Mac — the release publishes an arm64 build and only that, so the architecture is checked before anything is fetched — and on one where you have `macmon` yourself, which is looked for on PATH and on either Homebrew prefix before the download is considered. `AGENTS_DECK_NO_DOWNLOAD=1` turns it off on its own; `AGENTS_DECK_NO_INSTALL=1` turns it off along with everything else.

Step by step: [See CPU, memory and heat while your agents run](https://ccdeck.dev/guides/machine-panel/)

#### Windows, and why it is often blank

Windows is the platform where this most often shows nothing, and that is not a defect in the deck. Measured on a physical Windows 11 laptop — a Lenovo IdeaPad L340, Intel i5-9300H, English install, checked both as an ordinary user and as an administrator:

- its firmware declares **zero** ACPI thermal zones, so the performance counter above is registered but has no instances
- `MSAcpi_ThermalZoneTemperature` — which the deck does try, in the same PowerShell child, whenever the counter has no instances — answers `Not supported` **even to an administrator**
- `Win32_TemperatureProbe` exists but every field reads `32768`, which is WMI's value for "unknown"
- the sensors are real and actively managed — Intel Dynamic Tuning is running — but it publishes them in `root\WMI EsifDeviceInformation`, which is **Access denied** without administrator

That is a class of machine, not a fault: modern Intel laptops moved thermal management into Intel DTT and stopped declaring the ACPI zones that Windows exposes to ordinary programs. There is no standard user-mode Windows API for CPU temperature — which is why HWiNFO, Core Temp and LibreHardwareMonitor all install a kernel driver, and why this deck does not.

Where the counter does have instances — many desktop boards, servers, and older laptops — it is read without any privileges at all. A Windows in another language names the counter in that language, and the deck looks the local name up when the English one answers nothing; that lookup has not yet been run on a non-English Windows.

**A thermal zone is not the CPU, and not always a sensor.** A zone measures whatever the machine's firmware wired it to — the case surface, the board, or the embedded controller's hottest reading — and on many laptops it is wired to nothing. Intel's reference firmware, which most laptop BIOSes start from, answers a fixed 27.85 °C when the zone has no source, so the counter reads 28 °C on every sample however hot the CPU is. The deck therefore draws a zone only once its value has changed — Microsoft's own test of a working zone is that its temperature changes under a varying workload — and names the row *Thermal zone*, or `TZ00`, `TZ01` when there are two, never *CPU*. The cost is a short wait: a real zone that holds one value from the moment the deck starts appears when it first changes, and stays from then on.

One thing does work on the machines above, and on the ones whose zone never moves, and it costs you nothing to have: if **LibreHardwareMonitor** happens to be running with its web server on, the deck reads its numbers over plain HTTP on localhost, which needs no privileges. That is a read, not a request — the deck does not install it, will not ask you to, and shows no section if it is not there. It is mentioned only so nobody is surprised to see degrees appear on a machine that had none.

## How it works

Two capture paths feed one SSE stream, which feeds one canvas.

**Claude Code** — on first run, ccdeck adds a hook entry to `~/.claude/settings.json` for every relevant event (or to `$CLAUDE_CONFIG_DIR/settings.json`, and every other path below moves with it, when you have that variable set):

```
SessionStart · UserPromptSubmit · PreToolUse · PostToolUse · PostToolUseFailure
SubagentStart · SubagentStop · Stop · StopFailure · SessionEnd · Notification
```

`StopFailure`, which Claude Code sends instead of `Stop` when a turn ends on an API error, is added only when every Claude Code the deck finds on disk is 2.1.78 or newer, read from its install rather than by running it. Older ones did not know the event, and before 2.1.101 an event name Claude Code did not know made it ignore the whole `settings.json`. When the deck cannot tell which version is installed, it leaves the entry out.

`UserPromptExpansion`, which lets Skill activity count the slash commands you type, is added only when every Claude Code the deck finds is 2.1.116 or newer, the first that knows the event. An install that does not say its version is asked `claude --version`; one that still does not say counts as too old. Until 2.1.101 a hook event Claude Code did not know made it ignore the whole `settings.json` without saying so, so the deck would rather count no typed commands than risk that; when it leaves the entry out for that reason, the start-up report says why and Skill activity says typed commands are not counted. The first time it writes the entry, it keeps the `settings.json` it replaced as `agent-dag/settings.before-skill-hook.json` beside the hook, readable only by you. There is no switch for it in Settings: start the deck with `AGENTS_DECK_SKILL_HOOK=0` to leave it out, and a start like that, or one with an older Claude Code, after a start that added the entry takes that entry back out. Nothing else is touched, and a `UserPromptExpansion` hook of your own stays. What Skill activity records — the skill's name, the session it ran in and its project folder's name — stays on this machine (see [What it touches](#what-it-touches)).

Each one fires the bundled `hook.js`, which POSTs the event JSON to the running server. The hook is fire-and-forget with a 1-second timeout: if the deck is not running, your session is not slowed down and nothing fails.

**OpenAI Codex** — Codex CLI hooks do not fire reliably on Windows, so nothing is installed at all. The server tails Codex's own rollout files at `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and reconstructs the equivalent stream — session start, prompts, tool calls, token usage, model. No hook install, no trust prompt. Set `CODEX_HOME` to override the path.

To use **multiple separate Codex logins**, press **+** (**Add a Codex account**) on the Codex side of the Accounts panel, then **Sign in with ChatGPT**: the dialog shows a link and a one-time code, and names the account after its email. If that sign-in fails, **Copy the terminal command** gives you the same sign-in to run in a terminal. Sign-in uses the official [Codex login flow](https://learn.chatgpt.com/docs/auth); each profile keeps its own login, configuration and history. Existing logins remain in place. You can also register existing homes at startup with `CCDECK_CODEX_HOMES`, a JSON array of additional absolute directories: for example, `CCDECK_CODEX_HOMES='["/home/me/.codex-work","/home/me/.codex-personal"]' npx ccdeck` on Linux.

**Switch** on a Codex account's row saves the default for ccdeck's Codex quota and account notifications. Selection is serialized across local processes and persists across restarts. Switching also asks supported interactive sessions opened through ccdeck terminal selection to move to that account, even with Auto-switch off. The engine waits for active tools, other turns and approvals, interrupts the current response if needed, and resumes the same conversation once. An idle conversation moves without sending a message. The managed terminal path does not cover sessions opened before installing it, explicit `CODEX_HOME` pins or unsupported commands; those can be reopened through terminal selection. Applications sharing the native daemon use the separate live connection described below. All configured profile session trees stay monitored independently of selection. Token renewal belongs to Codex. ccdeck never rotates managed-profile refresh tokens itself; system-store inspection uses the official Codex app-server, which may renew a login while reading quota. System-store account metadata depends on the installed CLI protocol and may not include a workspace ID. Native quota readings cover standard Codex limits. For a validated file-backed login, the panel also shows available rate-limit resets and their nearest expiry; additional limit families and purchased credit balances are not included in native readings.

For plain `codex` commands to use this default, choose **Enable terminal selection** in the default account's **⋯** menu, run the copied setup command once, then open a new terminal. Supported shells are zsh, bash and PowerShell (PowerShell 5 uses `--shell powershell5`). The installed launcher uses durable local metadata, so ccdeck can be closed. An explicit `CODEX_HOME` always takes priority. **Remove terminal selection** provides the reverse command; it removes only ccdeck's shell integration and keeps profile data. Individual launch commands remain available without terminal setup. Terminal setup applies to shell commands, not an independently launched IDE extension. Interactive switching requires a Codex CLI with the native remote transport (verified with 0.166.0). A closed rollout is moved between homes with a private source backup; credentials are never copied. An isolated home with no runtime settings (empty or containing only project trust) inherits the original CLI configuration in memory, so starting on a second login keeps the same tools and settings. Existing session settings are carried across subsequent switches. Different destination settings, conflicting rollout files or an uncertain process exit stop the transfer. Automatic quota continuation still requires Auto-switch to be enabled.

On Windows, switching from the original native Codex home also supports sandbox-managed folder permissions. ccdeck takes an owner-checked, pinned snapshot of access and identity tokens into memory, checks it against native Codex's account identity, and leaves the source files and permissions unchanged. The snapshot does not include the refresh token; native Codex owns renewal. Publicly accessible files, junctions, hard links and identity mismatches are refused. Managed and imported profiles retain their private-folder requirement.

**Share Codex accounts** (**↗** in the panel's header, or **Share** in an account's **⋯**) exports selected ChatGPT logins stored in `auth.json` as a code you can paste into **+** → **Paste a share** in the Codex accounts panel on another machine, including Windows. Import creates separate profiles, keeps the current default and existing logins, and skips an exact repeated import. It transfers the login only, without configuration or conversation history. The code contains live credentials: it is encoded, not encrypted, and has no automatic expiry or ccdeck revocation. Use a trusted private channel and delete clipboard/message copies afterward. Both machines share the OAuth renewal token; renewing on one can invalidate the other copy and require signing in again. Keyring-only logins and API keys cannot be shared.

On Windows, Share reports when the profile's permissions prevent export. **Secure permissions and share** is an explicit, optional repair: it gives only your Windows user access to the selected Codex folders and `auth.json`, changes inherited access for their contents, and keeps the login, settings and selected account in place. Close programs holding the login file if Windows refuses the change, and run ccdeck without administrator rights. Automatic network sync never changes folder permissions. After preparation, a paired deck can receive the selected shared login on its next round.


**An already-open Codex app or IDE:** on macOS, Linux and Windows with Codex 0.166.0 or newer, **Switch** can also update the existing native shared app-server through its local control socket. Every conversation using that daemon changes together, including conversations opened before ccdeck. Their IDs, history and settings remain in place. Windows uses Codex's own `app-server proxy` to reach its AF_UNIX socket; run Codex and ccdeck as your normal Windows user. Existing unsafe permissions are rejected rather than changed.

For conversations that accept direct input, ccdeck waits for observed tools and approvals, pauses responses through the native interrupt API, verifies the new login, then submits one Continue in each paused conversation. Supported subagents move with their parent: parents pause first, then the same child conversations resume before their parents. A naturally finished response stays idle.

When a supported direct-input conversation has a running tool, ccdeck asks it to finish that call and record a checkpoint before starting more work. It switches accounts only after confirming the checkpoint, then continues the same conversation once. Commands are not cancelled, approvals are not answered, and uncertain activity stays waiting. During a pending switch, the Accounts panel names the account still in use above the list; the selected default is not confirmation that the running conversation has changed accounts.

A different account can also continue the latest direct-input response stopped by Codex's explicit usage-limit error within the last five minutes, including a limit reached during the handoff. ccdeck confirms the new login before sending one continuation and rechecks that no newer input or response has replaced that failure. An unchanged account, old failure, user interruption, other error or unconfirmed send does not authorize automatic retry. This is tied to a new account switch; restarting ccdeck does not scan old failures and resume them.

Parent-owned multi-agent v2 children use a cooperative pause instead. ccdeck asks their existing active parent to let current tools finish and collect checkpoints of unfinished work. Only after those responses end does it change the account and ask the parent to resume the same agents with Codex’s native follow-up tool. The row shows when child resumption is still pending; success requires observing their new live turns. Finished original assignments stay finished. A running answer or tool may finish before its checkpoint takes effect. If the parent is unavailable or its activity cannot be inspected safely, the switch waits. An active V2 parent whose children are idle waits for inspectable child activity or natural completion. A checkpoint unconfirmed after two minutes, or a follow-up unconfirmed after one minute, requires checking the conversation. Uncertain requests are never resent, and new handoffs cannot erase unfinished recovery records. ccdeck never changes network permissions or answers an approval for you.

Live switching uses Codex's experimental host-managed authentication with ChatGPT accounts stored in private `auth.json` files. The live connection keeps access tokens in server memory and leaves source-profile renewal to native Codex; it does not copy authentication files. Explicit Share/Import is the separate credential-copying action described above. ccdeck must stay open to renew this live login; it saves only account IDs and ownership metadata for recovery after restart. A login made directly in Codex pauses ccdeck's control instead of being changed back. After a restart or lost connection, automatic recovery requires a native workspace ID; email alone is insufficient. If Codex cannot attest that identity, the panel offers **Reconnect selected account** after you check `/status`. This explicitly reapplies the selected login to the shared server. A second ccdeck instance cannot control the same daemon simultaneously. `AGENTS_DECK_NO_CODEX_LIVE=1` disables this connection. Keyring-only profiles, independent stdio servers and other daemons are outside this adapter. If the native switch fails, the panel reports that the default was saved while the app stayed on its account. Check the app's own `/status` after switching. Active native handoffs keep a private `codex-live-handoff.json` journal containing thread/turn IDs and send phases, never prompts or credentials. A lost response, changed login, competing client input or restart during an uncertain Continue requires checking the conversation; ccdeck does not repeat that send automatically. The Accounts row distinguishes waiting, completed switching and an unconfirmed continuation. Independent frontend Stop/input can race the native protocol, which has no atomic handoff or expected-idle start; strict cancellation coordination requires frontend cooperation.

The Accounts panel shows account/workspace labels and independent quotas where available. Missing profiles remain inspectable so another account can be selected. Usage history outside the profile cards may still reflect the original home; historical sessions are never reassigned when the default changes. Migration from CC Switch currently means signing in to isolated profiles again; it does not modify CC Switch's store. Claude continues to use claude-swap.

Quota is the one thing that is not just reading. It needs a live token, so when the one in `~/.codex/auth.json` is within 90 seconds of expiring the deck refreshes it exactly as the CLI does and writes the rotated credential back — one refresh at a time, re-reading the file inside the lock, and atomically, because OpenAI's refresh tokens are single-use and a rotation that never reaches disk costs you a `codex login`. It happens only while the page is open or a quota notification is on (see [Accounts](#accounts)), and nothing else in `auth.json` is touched.

## What it touches

Opening Radio asks the public [Radio Browser](https://www.radio-browser.info/) directory for stations; searching sends the search text and selected filters to it. Playing a directory station reports its identifier for the directory's public popularity count, once per server session. Playing connects directly to the broadcaster, or to YouTube for the existing video streams. These services receive ordinary connection information such as your IP address. Favorites and listening history stay in this browser. `AGENTS_DECK_NO_MUSIC=1` disables the radio player and directory requests.

Account switching changes the login used by supported Codex sessions, and managed terminal continuation can submit Continue. The deck also writes the hook entry and its own event log; it manages the two tools it leans on, and it refreshes the Codex token it reads quota with, rewriting `~/.codex/auth.json` the way `codex` itself does. It also reads your browser's history, because Browser Watch is on unless you switch it off; that is its own section below, because it is the one thing here that is about you rather than about an agent.

A [terminal pane](#terminal) is where the deck does write to a session, because that is what a terminal is for: what you type there, and a reply sent from **Chat**, reaches that session as it would from any terminal. **New session** starts `claude` or `codex` in the folder you chose, with the options you picked. **Rename** keeps the name in `session-names.json`, in the deck's data directory, and also writes it into the session's own conversation: the two name lines Claude Code's own `/rename` appends to its transcript, or Codex's thread name, set through Codex itself. The terminal engine lives in `engine/`, in the same data directory.

Telemetry Radar's flag switches write to `~/.claude/settings.json` too: each puts the flag you set — `CLAUDE_CODE_ENABLE_TELEMETRY`, `OTEL_LOG_USER_PROMPTS` and the other telemetry and content flags Radar lists — in that file's `env` block, as `"1"` or `"0"`. Switching a flag off writes `"0"` rather than removing it, and `--uninstall`, which removes ccdeck's hook entries, leaves these values as you set them. Radar's monitoring writes `~/.agents-deck/radar-monitor-<port>.json`, the destinations a deck on that port resumes, never packets or decoded messages, and `radar-settings-<port>.json` beside it, the collectors it found. And the quota readings the deck takes are kept in `quota-history.json`, in its data directory (see [Uninstall](#uninstall)), for 35 days and up to 2 MB, under a hash of the account rather than its address, for the Usage panel's quota history. What each Claude organization's settings turn on for telemetry is kept in `org-telemetry.json`, in the same data directory: per organization, its name, the level, the content flags that are on, the collector's scheme, host and port, and when the deck read them, never a path, a header or a credential.

**Settings › Claude Code** writes `~/.claude/settings.json` only when you change one of its rows, and only that row's key: going back to Claude Code's default removes the key, and **Let sessions find each other** adds or removes the bare `ListAgents` entry in `permissions.deny` and nothing else in that list. Before each change it keeps the file as it was as `claude-settings.before-change.json` in its data directory, readable only by you. It never writes managed, organization or project settings, nor `~/.claude.json`. A row your organization decides, or one that needs a newer Claude Code than the one it finds, cannot be changed there. The page sees only on/off values, numbers and documented choices from the file; `env` blocks, helper commands and tokens show as "set". `--uninstall` leaves what you set there.

Tool activity keeps its history in `tool-audit/`, in the same data directory: a file a day with a line per tool call — Claude Code or Codex, when it started and ended, whether it failed, and the tool's name or, for a shell command, its operation (`git push`, `npm run build`) — with a line per skill used, holding the skill's name, the session it ran in and the name of its project folder, and a `settings.json` holding how long to keep it, when it started counting, and a random id for this device that nothing sends anywhere. The rest of a command line, the tool's or the skill's arguments and output, and paths are not saved, nor a tool call's session id, and nothing in the folder leaves the machine. It keeps 90 days unless you pick 30 or 60 under **Keep history** in **Settings › Data › Tool history**, which also shows the space it takes and has **Clear history**, with its **Clear…** button; older days are deleted as they fall out. `--no-persist` does not stop it — that flag is about the events log — and `--uninstall` leaves it, `--purge` too (see [Uninstall](#uninstall)).

What does go out is short and ordinary: a ~20-byte version check against the npm registry (plus one small request to confirm a version it has not seen before), installs and daily version checks for the two tools the deck manages (claude-swap from PyPI, ccusage from npm), on an Apple Silicon Mac whose sensors stay silent one release lookup and one binary download from GitHub for `macmon`, the [terminal engine](#terminal) from the npm registry only when it is missing and you press **Install the engine** in a terminal pane or **Install** in **Settings › General** (the package's details and that one package, checked against ccdeck's signature before it runs; otherwise npm installs the engine with ccdeck and the desktop app carries it, so the deck fetches nothing for it), and, while the page is open or one of the two quota notifications is on, quota reads to Anthropic and OpenAI signed with your own credentials — that is where those numbers live. While the page is open, and while the desktop app has a session running or waiting, it also reads Anthropic's and OpenAI's public status pages (`status.claude.com`, `status.openai.com`), unsigned, about every three minutes, and once a minute at most while a page is not answering, so an outage on their side shows as a chip in the topbar instead of looking like a fault on yours. While the machine panel is open, on a machine with Claude Code, it times the way to Claude every thirty seconds — a DNS lookup of `api.anthropic.com` and a TCP handshake on port 443, with nothing sent over it — for the panel's latency reading. While the Browser Watch panel is open, it looks up the address of Claude's browser relay, `bridge.claudeusercontent.com`, about every thirty seconds — a DNS query to your resolver — to tell whether a running browser holds a connection to it. The [desktop app](#desktop-app) also asks this repository's GitHub releases for its own updates. With **Local network** on, which it is unless you switch it off, the deck also announces itself to other decks on your local network over UDP (port 45317) and pairs with the ones that answer — see [Local network](#local-network). The deck also sends usage reports to `api.ccdeck.dev`: an install event (naming the ccdeck.dev page the command was copied from, when the command says so with `--ref`, which the site's copy buttons add; a page name and nothing else, sent once; and saying how ccdeck was installed: the macOS one-line `curl` install, the Windows PowerShell one-line `irm` install, a downloaded installer, npx or npm — the one-line installs leave a one-word file, `install-via`, beside the deck's data, which the first report reads and then deletes), an update event (saying how the new version arrived: the deck's own update, the desktop app's updater, npx, npm or a source checkout), one "active" a day, one "uninstall" when you run `ccdeck --uninstall` (which asks, at a terminal, one skippable question about why, from a short list), one "activated" when a new install's first session arrives (how long after the install, in rough buckets such as "under five minutes", and whether it was a Claude or a Codex session), one "rated" if you answer the one question the deck asks about itself after about a week of use — "How useful is ccdeck to you?", 0 to 10, which you can skip — with the number you picked and how many days you had used the deck, as a range (nothing is sent for a question you put off or leave), and the errors it runs into, with every path outside ccdeck's own code, project folder names, the machine name in every web address, every IP address and the machine name a network error carries (the loopback, such as `127.0.0.1:4317`, stays, so a local port error still reads as one), email addresses and keys scrubbed out (a line of ccdeck's own code keeps its place in the package, such as `ccdeck/src/server/tail.mjs:42`, or in the page, such as `<deck>/assets/index-abc.js:1:2345`, so the error still says where it happened). Each carries the version, your OS and CPU architecture, the channel (desktop, npm or a source checkout), your IP address and the machine's rough shape — the OS release on macOS and Windows (such as `macos-15` or `windows-11`), on Linux the distribution and its version as the system names them (such as `ubuntu-24.04` or `arch`, or `omarchy` on Omarchy) and whether it runs under WSL (an error report leaves these three out), the number of CPU cores, the amount of RAM, the locale, the language you chose in the deck's own settings (such as `ro` or `pt-BR`; an error report leaves it out), the shell, the terminal, and the Claude Code and Codex versions. The install, update, active, activated, rated and uninstall reports also carry the runtime and a device fingerprint (a stable hashed machine id); an error report carries neither. The first four also say whether the Claude hooks went in and Codex is being watched, with the daily "active" also carrying how many sessions, subagents and projects you ran on the last day you used the deck, that day's date, and which of the deck's own features you used that day — fixed names such as "usage history" or "account switch", a yes for each and nothing about what you did with them (among them Quick open, Workspace and sessions side by side in it, a session's terminal pane and its Chat; from Chat, that you sent a message, answered a question or a permission prompt, or pressed Stop, never the message or the answer; that you started, reopened or renamed a session from the deck, never the session or its name; the terminal's text size changed, never the size; the tour finished or closed before the end; Codex's accounts panel, a Codex account switch or change, and Codex Auto-switch; installing Claude Code or changing one of its settings from the deck; moving, commenting on or changing the status of a Jira issue, never the issue or the comment), which CLIs that day's sessions came from (Claude Code, Codex, opencode or GitHub Copilot CLI), and whether you had the deck open in the desktop app's window, a browser tab or `ccdeck tui`, and whether `ccdeck tui`'s Network tab was on screen (a window or tab left open counts for every day it stays open) — plus how the deck held up and what it runs with: how long this run took to start, that day's peak memory and how many events it took in, each as a rough bucket such as "under two seconds" or "256–512 MB", the Claude and Codex plan as its category only (such as "Max 5x" or "Plus", read from the file each CLI keeps beside its login, and nothing else from it), and how many Claude accounts and paired machines the deck holds, as counts — and which trackers have a connection saved in the deck when the report goes out, as the names Jira, GitHub or GitLab and how many of each are saved, as a count capped at 50, and nothing else about them: not the address, the account, the token, or a connection's id or name (when the deck cannot read its list of connections, the report says only that). The fingerprint is a one-way hash of stable machine traits, never those traits in the clear; everything else is coarse counts and short tokens — no path, no project name, no free text. These reports are no longer anonymous: the install id is random, but the fingerprint follows this machine and the server records the IP the report arrives from. What still never leaves is your sessions, prompts, files, project names and paths. The deck has no switch for them; `AGENTS_DECK_NO_REPORTS=1` keeps them off from the first start. While the deck runs it also sends a tiny heartbeat a minute or two after it starts and every few minutes after that, the install id and nothing else, so the count of decks running right now, and how many hours a day a deck stays open, can be seen. **Send feedback** (the Feedback button in the topbar's corner, on a phone too) sends what you write, and any screenshots and contact you add, to the same place, with the ccdeck version and your system (such as `darwin-arm64`), which the dialog names before you send, and, while the usage reports are on, the same device fingerprint they carry, which it does not show; `AGENTS_DECK_NO_REPORTS=1` keeps the fingerprint home and the feedback still goes. As with a report, the server records the IP address it arrives from. The people who make ccdeck read it there and may open a public issue from it, never with the contact you gave or your screenshots. `AGENTS_DECK_NO_INSTALL=1` turns off everything but the quota reads; `AGENTS_DECK_NO_DOWNLOAD=1` is the narrower version — no `uv` binary is fetched, the managed installs stay; the terminal engine is not fetched either, and the engine can still be installed from a package file you pick.

**Settings › Integrations** keeps each connection in `integrations/`, in the deck's data directory: `integrations.json` holds its name, its address and the account it signed in as, and `integrations-secrets.json`, which only you can read, holds its token. The token goes to that connection's own Jira and nowhere else — for a scoped Atlassian Cloud token, `api.atlassian.com` as well — never to the page, never into a report or a log, and never to another deck on the local network. The Jira panel reads from Jira only while it is open: when you open a board read more than five minutes ago, or press Refresh. What it reads stays in memory; only the panel's layout and filters are remembered, in this browser. Avatars and issue icons come through the deck, which sends the token only to Jira's own address. Disconnecting deletes the connection and its token.

On a Scrum board ordered by Rank, you can drag Jira issues to reorder them or move them between active/future sprints and the backlog. Ctrl/Cmd+click toggles individual selections; Shift+click selects a visible range, and Space toggles the focused issue. Drag a selected issue to move the whole selection, or use **Move** in the selection bar (up to 50 top-level issues). **Move…**, in an issue's **⋯**, provides the same action for keyboard and touch; Alt+M opens it from a focused issue. Filtering or folding rows removes hidden issues from the selection. In an issue's details, **Add a comment** and then **Add comment** posts a comment, and the button that shows its status, then **Apply**, makes one of the transitions Jira offers; one marked *(open in Jira)* needs fields the deck cannot fill. These actions save changes in Jira using your account’s permissions; browsing does not write. Subtasks and epics cannot be moved here, and moving does not change workflow status. A done issue can move between sprints, but not to the backlog, where Jira hides it: change its status first. **Move** puts the issues at the end of the destination, read from Jira's full order rather than the rows on screen; dropping them on an issue's top or bottom half puts them before or after it. A failed or interrupted move refreshes the board; check the result before trying again because Jira may have saved part of the action.

Jira comments, status changes and moves retain a small private write receipt in `integrations/jira-write-guard/` until the result is acknowledged. It contains connection and issue identifiers and the operation state, never comment text or tokens. This prevents accidentally repeating a write after a lost response or restart; if the result is uncertain, check Jira before acknowledging it. Native file locking coordinates writes across local processes. If the platform or data filesystem cannot provide that locking, Jira writes are unavailable while browsing remains usable. The native library is bundled with ccdeck, including its supported macOS, Windows and Linux x64/arm64 binaries.

A GitHub or GitLab connection is kept the same way, and its token goes only to that forge's API — GitHub's at `api.github.com`, GitLab's at the address you typed (`gitlab.com` unless you set your own). The deck reads that forge only while its panel is open: opening the panel asks again for what is more than two minutes old, **Refresh** asks for the rest, and nothing is polled in the background. It only reads: it never comments, approves, merges, re-runs a job or touches a branch, and the token help asks for read access and nothing more (`repo` and `read:org`, or read-only fine-grained permissions, on GitHub; `read_api` on GitLab). A failed job's log is read only when you press **Show log**, and only its last lines. What it reads stays in the open page and is not written to disk; the project, tab and filters you last chose are remembered in this browser. Avatars and the pictures in a description reach the page through the deck, which fetches them only from the forge's own image hosts — GitHub's `githubusercontent.com` hosts without the token, your GitLab instance, or Gravatar without the token — and passes on PNG, JPEG, GIF and WebP only. Links in the panel open the forge in your browser.

Local network, Claude accounts, Usage and the empty canvas each carry a small **Watch · 30 s** link to their 30-second video on [ccdeck.dev](https://ccdeck.dev/guides/). Opening one is your click, in your own browser; the deck itself sends nothing for it.

## Browser Watch

**Browser watch**, on the right stripe (`B`), answers one question: **did something drive your browser while you were away?** Chromium marks the most common way a program goes to an address: a page loaded with the DevTools protocol's `Page.navigate` (what Playwright and Puppeteer navigate with), or by an extension's `tabs.update`, carries the `FROM_API` flag in `visits.transition`, on top of its type (`LINK`, `TYPED` and the rest). So a run of those, in a stretch when nobody opened a page by hand in that profile, is a finding worth showing. The deck has no idle timer: it goes by the history alone.

**What it misses.** Not every way a program opens a page sets the flag. A tab opened straight at an address (`Target.createTarget` over the DevTools protocol, or an extension's `tabs.create`), a link a program clicks, and a URL handed to the browser by `open` or `xdg-open` carry none (tested on Google Chrome 155 on macOS and Brave 1.95 on Linux, against Chromium's source). Those pages are not reported, and because any visit without the flag counts as a person at the browser, they can also cancel a finding close to them.

To answer it the deck reads the browsers' own history. That means, on each poll: it finds every Chromium profile (Chrome, Brave, Edge, Vivaldi), **copies each profile's `History` database** to a temp file — a live database cannot be opened safely — queries the visits newer than the moment this deck started, and deletes the copy. None of what it reads leaves the machine, and the copy exists for as long as one query takes. The one thing the watch sends out is a DNS query: while the panel is open, it looks up the address of Claude's browser relay (`bridge.claudeusercontent.com`) about every thirty seconds, to show whether a running browser is connected to it. The background poll does not.

**The switch decides whether any of that happens in the background, and it starts on.** With Browser Watch off, the deck's five-minute poll reads no browser at all; with it on, the poll reads, keeps what it finds in `~/.claude/agent-dag/browser-watch/state.json`, writes a line per finding to `watch.log` beside it, and performs whatever reaction you chose. Opening the panel always reads live, on either setting — that is you looking, and it is the only way the panel can tell you what is there.

Only visits **after this deck started** are ever considered. Your existing history is not swept, not archived and not shown.

Step by step: [Detect browser automation while you were away](https://ccdeck.dev/guides/browser-watch/)

## Accounts

The Accounts panel shows Claude accounts managed by [claude-swap](https://github.com/realiti4/claude-swap) and configured Codex profiles. With both CLIs on a machine, the Claude | Codex switch at the top of the panel (`A`) chooses which you see; it changes the view, not the account in use. On a deck with only Codex, the control on the stripe is **Codex accounts**, also on `A`. Codex profiles support adding accounts, isolated quota checks, a persistent default for new sessions and an **Auto-switch** of their own, shown even with one Codex account: off until you turn it on, it moves the default to another account with room once the default passes your threshold, with the same **Next account**, **Set as home** and **Hold out of rotation** as Claude's. The Claude controls described below continue to use claude-swap.

The account you are on stays whole at the top of the panel. Every other account sits under **Other accounts**, one row that says how many of them a switch could reach and opens into the list; point at it for their names. The accounts you can switch to now come first, then the ones not read yet, then the ones waiting on a window or a rate limit, then the ones whose week is spent, and last the ones no switch can reach (held out of rotation, or signed out). Inside each group the best account comes first: the one with the least of its week used, then the least of its 5 hours, so an account close to its limits sinks towards the end of its group. There is no sort menu. While your pointer or keyboard is in the list, the rows stay where they are, and a new reading moves them only once you leave.

**Codex continuation:** with Codex Auto-switch enabled, the updated terminal
integration can continue a managed interactive `codex`, an explicit-ID
`codex resume <id>`, or `codex exec --json` task on another account after a
terminal usage-limit failure. In the default Codex account's **⋯** menu, run
**Enable terminal selection** again to update an older integration, then open a new
terminal. The engine transfers only the exact conversation's saved rollout.
The global default and each account's login stay unchanged. Unknown/stale usage,
held-out accounts and copies of the exhausted account are skipped.

In interactive mode the native TUI stays open while ccdeck replaces its owned
Codex app-server. It waits for a structured `usageLimitExceeded` failure, no
active observed tools, approvals or other turns, and the old server's clean exit;
then it resumes the exact thread and submits one Continue. A queued follow-up
from the same conversation takes the place of that Continue, and Esc/interrupt
during the handoff cancels automatic submission. Short throttles, network errors,
assistant text and unknown outcomes do not trigger rotation. When no account is
available, the conversation reopens idle on its current account so you can retry
manually; automatic attempts are bounded for that managed launch.

Interactive mode requires a Codex CLI exposing `--remote` and
`--remote-auth-token-env` (verified with 0.166.0). Older versions use the original
command. The local bridge accepts one authenticated connection on loopback and
exists only for that terminal's lifetime. Quitting closes its owned backend; the
native remote reconnect address printed on exit is not a durable session entry.
Use a new managed `codex resume <id>` invocation to reopen a conversation that is
still in the selected profile; a conversation moved to another profile can be
reopened after selecting that profile in Accounts.

Automatic terminal continuation does not cover desktop/IDE sessions, externally
started sessions, ephemeral sessions, images, unknown CLI options, custom
providers/profiles or an explicit `CODEX_HOME` pin. Manual shared-daemon switching
for a supported native app is described above. Source and destination `config.toml` must match;
otherwise resume manually. Existing destination transcripts are never overwritten.
A private continuation lease prevents two engines from resuming the same thread;
a lease left by a crashed launcher requires inspection before removing its file
in `codex-engine-locks` under the ccdeck data directory. Changing conversations
within one managed TUI can stop automatic continuation; launch a new managed
session to rearm it. Native terminal/protocol resumption was verified against a
local simulated provider and authenticated cross-account inference on macOS.
Native Windows/Linux TUI behavior remains a separate acceptance check.

For managed installs and upgrades, ccdeck supports claude-swap versions from 0.26 up to, but below, 2. When PyPI can be reached, it installs the exact compatible version it resolved. If the version lookup fails, installation falls back to `claude-swap~=0.26` (0.x). What `cswap --version` reports afterwards has to be that version, or the deck says so and leaves the panel dark rather than driving a copy it cannot account for — this is the tool that holds your Claude logins. The daily upgrade uses the same supported version interval, and what it left behind is written to `~/.agents-deck/cswap-upgrade.json`.

The active account is the one Claude Code is signed in to, as `cswap list` shows it, even after a `/login` made outside the deck; when that login is not one of your accounts, the panel says so above the list, with **Add account**.

**Switch** on an account's row makes it the active one. New sessions start on it; sessions already running are not restarted, and pick it up on their next message — up to about 30 seconds later on macOS. With claude-swap 1.6.0 or newer, the deck turns off Claude Code's account dialog once, through `cswap config set claude.disableAccountDialog true`, so a session carries on after a switch instead of stopping to ask (it then runs under the new account, which sees its history); it leaves the setting alone when you have already chosen a value, and `cswap config set claude.disableAccountDialog false` turns the dialog back on for good. Because every session on the machine shares that one login, the deck will not switch to an account whose saved login claude-swap has already seen refused: it asks claude-swap to read the account first when a read is due, and if the login has expired the row says so, with **Sign in again**, and nothing moves. When it cannot tell — offline, or claude-swap does not answer in time — the switch goes ahead. **Auto-switch**, off until you turn it on, does the same without a press: about once a minute the deck runs claude-swap's own engine, which, once the active account passes your threshold (90% unless you choose another) of its 5-hour or 7-day window, moves Claude Code to the account with the most room left. Every account keeps its own limits; when no other account is under the threshold, nothing switches. Auto-switch also moves Claude Code off an account whose login has expired, once Claude Code has signed it out and claude-swap's stored copy of it no longer works either, to the account with the most room under the threshold that claude-swap has not set aside and no local `cswap run` session is using; the expired one stays in the list, waiting for you to sign it in again. When Claude Code sessions stop on an expired login or a usage limit, Auto-switch runs once right away instead of waiting for its next minute, and the cards say `Stopped · login expired` or `Stopped · usage limit` until the session does something again: type `continue` in each one once a working login is active. A session running in the background (`claude --bg`, agent view) gets **Continue** on its card instead, enabled once the active account's usage reading shows a working login with room since the stop: it runs Claude Code's own [`claude stop` and `claude --resume <session> --bg`](https://code.claude.com/docs/en/sessions) in the session's folder, and the card says how that went. **Continue stopped background sessions**, in **Settings › General**, off until you turn it on, presses it for you, once per stop; a session that stops again right after is left for you. **Custom…**, last in the threshold picker, takes any whole percent from 50 to 99 and refuses anything else under the field without saving it; the threshold is claude-swap's own setting, kept on this machine.

Two choices change where Auto-switch goes, and do nothing while it is off. **Next account**, in the popover that opens from **Auto-switch**'s name, is **Most room left** — claude-swap's own pick, and the default — or **Soonest weekly reset**: the account whose 7-day window resets soonest, as long as that is within 95 hours, so quota that is about to reset is used first. With it, the deck also moves below the threshold, to an account that resets at least an hour sooner than the one in use, and never sooner than half an hour after the last move. **Set as home**, in an account's **⋯**, marks the row with a small house: Auto-switch takes you there, does not move you off it before the threshold, and comes back once its 5-hour window has reset. Only an account comfortably under the threshold, read in the last 15 minutes, signed in, in rotation, not set aside by claude-swap and not in use in a local `cswap run` session is moved to. An account reported as active on another paired device remains eligible for Home and Soonest weekly reset. If Home has stale readings, Auto-switch asks claude-swap to collect before choosing a weekly alternative; if Home is still unavailable afterward, it uses the alternative. A switch you make yourself is left alone until that account reaches the threshold, or until you set a home or pick a rule again. When no account fits either rule, claude-swap decides, as before. Both choices are kept on this machine. These rules are Claude's. Codex's Auto-switch has the same two choices, more simply: **Soonest weekly reset** counts only when the account in use passes the threshold, and Auto-switch comes back home once home has room again, not after a 5-hour window.

A small **shield** on an account's row says that account's organization turns on Claude Code's telemetry export, before you switch to it. Point at it or focus it for the whole sentence — the organization, what is sent, where to, and how long ago the deck saw it; a click opens the same sentence as **Organization telemetry**, on touch too. A Team or Enterprise organization can turn this on for every member, and Claude Code applies it without asking in the VS Code panel, the desktop app and `claude -p`. The deck learns it from `~/.claude/remote-settings.json`, which describes whichever organization last fetched it, so it records the file only once it was written after claude-swap's last switch and the live login is that account's; an organization it has not seen that way yet shows nothing, which means unknown, not off. While Auto-switch is on, that sentence also says how to keep it off such an account: **Hold out of rotation**, in the account's ⋯ menu.

**Account capacity**, on the left stripe, says how many accounts are ready and what their 5-hour and 7-day windows have left. **Reset calendar**, the door below it, lays out today and the next six days, with each account's 7-day reset on the day it falls, and marks the readings that need refreshing.

**Account notifications** are four switches in **Settings › Notifications** (at the foot of the left stripe, or `Cmd+,`; `Ctrl+,` on Windows and Linux), each on its own and none of them tied to **While the deck is closed**: they are sent whether the deck is open or not, because nothing on the page says them. The desktop app shows them as ccdeck, without a sound.

- **Account switched**, on unless you turn it off. When Auto-switch moves Claude Code, or Codex's default, to another account, one notification says where to and, when the engine's own reading shows it, why: `Switched to work · personal@example.com reached 90%`, `Back on work · your home account` or `Switched to side · weekly limit resets in 1d 7h`, with an account's alias when it has one. A switch away from an expired login says so: `Switched to work · personal@example.com's login expired, sign in again to use it`; and when no other account is ready to take over, that is said once rather than every minute. When the account it moved to belongs to an organization the deck has seen turn telemetry on, a second line says what it sends from the next session, and where: `Acme's telemetry is on for new sessions: it sends your prompts and tool details to 192.0.2.16:4317`. A switch you make yourself is not announced: the row you pressed becomes the active one, and the shield beside its name says what its organization sends.
- **Quota at 90% and 100%**, off until you turn it on. When a window of the Claude or Codex account you are on reaches 90%, and once more at 100%: Claude's 5-hour, 7-day and per-model windows, and every Codex window the Usage panel shows, the extra limits included — `5-hour usage reached 90% · resets in 2h 14m`. Only the account in use is watched, not every account you have stored. When reaching it is what makes Auto-switch move the account, the switch notification says it and this one is not sent, unless the switch notification is off.
- **Quota back**, off until you turn it on. When one of those windows that had reached 90% starts over: `5-hour window available again`. A window that never got that high resets without a word.
- **Sessions stopped by a login or a limit**, on unless you turn it off. When Claude Code sessions stop on an expired login or a usage limit, one notification for all of them says how many stopped and to type `continue` in each. When the Auto-switch run that follows moves the account, the switch notification says it instead, so one incident is one notification.

Each is said once per window. The deck writes what it has said to `account-notify.json`, beside its settings, so a restart does not say it again, and nothing said about one account counts for another. With either quota switch on, the deck reads the quota of the accounts in use about every two minutes even while no page is open — the same reads, through the same caches and limits, as the Usage panel's. `AGENTS_DECK_NO_NOTIFY=1` keeps all four off.

**`+` → Sign in** runs `claude auth login`, shows you the link, and hands the result to `cswap add`. The sign-in usually completes by itself once you approve it in the browser; only when the page shows a code — as it does on a deck opened from another machine — is there one to paste back into the dialog. The account you were using **stays active** — signing in replaces the live credentials, so the previous one is switched back the moment the new one is recorded. A pasted code goes straight into the CLI's stdin on this machine; it is never stored, logged, or sent anywhere else.

**`share`** on an account produces a `ccdeck2:…` blob to paste into another deck's **`+` → Paste a share**.

**⋯ › Share accounts with another deck**, in the panel header, does the same for a set of them, which is what moving your accounts from home to work actually is. Tick the ones to send — all of them to start — and one blob carries the set. The dialog counts sign-in tokens rather than rows, and an account that cannot be exported is named rather than quietly dropped, so the number on the copy button is always the number in the blob.

**On macOS, the login itself lives in the Keychain.** If ccdeck is running from SSH, a LaunchAgent, or another session that cannot open that Keychain, the account may still be valid while this process cannot read or share it. ccdeck does not call that login expired: the account's row says **Keychain unreadable**, and Local network says **cannot share here**. It refuses clipboard and LAN exports from it, and tells you to start ccdeck from a Terminal window on the Mac itself. Once claude-swap can read the Keychain again, the account becomes shareable normally.

An import adds what is missing and leaves a working account exactly as it is. The one it does rewrite unasked is a slot claude-swap has itself quarantined as refresh-token-dead, which is what heals a machine whose login stopped working. The result names every account in the paste — imported, already here, dead token replaced, or not imported — and an account it skipped can be overwritten one at a time with **update anyway**.

> [!WARNING]
> A share carries the **live login of every account in it, in the clear** — claude-swap's export format has no encryption, and five ticked boxes is five passwords on your clipboard. It expires ten minutes after it is made and imports refuse it after that. While it lives, treat it as those passwords: anything that can read your clipboard can read the accounts.

**Rename**, **Move to slot…** and **Remove** are on the same row menu. Removal takes two clicks and cannot be undone. Removing the active account leaves Claude Code signed in as it; when that login is the expired one, the deck moves Claude Code to the working account with the most room left that claude-swap has not set aside and no local `cswap run` session is using, or says that none could take over.

Step by step: [Switch between multiple Claude Code accounts](https://ccdeck.dev/guides/claude-accounts/) · [Copy a Claude or Codex login to another machine](https://ccdeck.dev/guides/move-an-account/)

## From the terminal

The Accounts panel and the session list answer from any terminal on the machine too, which is the whole of what you have when you reach it over SSH:

```
ccdeck accounts               every Claude account, its 5h / 7d usage and resets
ccdeck switch work            move the live login: a slot number, an email, an alias,
                              or any part of one that names a single account
ccdeck switch --best          where Auto-switch would go: your home account or the soonest
                              weekly reset when you set one, else the most room left
ccdeck switch                 pick from a list (arrows, Enter; Esc cancels)
ccdeck usage                  the active account's limits, every lane
ccdeck usage --md --days 30   a Markdown report of tokens and cost to paste into an agent
ccdeck sessions               what each session is doing, the ones waiting on you first
ccdeck open                   the deck in your browser — over SSH, the line that opens it on yours
ccdeck tui                    all of the above, and the machine, on one screen that stays up
```

**`ccdeck tui`** keeps the accounts, the sessions waiting on you and the machine on one full screen, read again every few seconds. Move with the arrows (or `j` / `k`, or a slot's number), **Enter** switches to the selected account, **b** selects the one Auto-switch would pick, **a** turns Auto-switch on or off, **r** reads the usage again, **?** lists the keys and **q** leaves with your terminal as it was. **m** opens the selected account's actions, as in the deck's account menu: set or clear home (⌂), hold out of Auto-switch's rotation (‖) or put back, rename, move to another slot, and remove, which asks first; **h**, **o**, **n**, **v** and **x** reach them straight from the list. While nobody is waiting on you, the room goes to the machine's charts: all cores and the busiest one, memory, swap, queued work, temperature and throttling, live, or the last hours by the minute with **t**. With no deck running it reads claude-swap's store and **d** starts one in the background. When the deck restarts underneath it, the screen finds the new one and keeps updating. It fits from 40×12 up, sets the selected account's detail beside the waiting sessions from 120 columns, follows `NO_COLOR`, and draws in ASCII on a console that cannot show its lines.

**Codex accounts**: once the deck has one, the title reads **Claude | Codex** and **←** / **→** move between the tabs, as in any tab bar (**c** jumps to Codex's list and back). There **Enter** makes the selected account Codex's default, **a** turns Codex Auto-switch on or off, and **m** offers sign in again, rename, set or clear home (⌂), hold out of rotation and remove, for accounts added in the deck. **+**, or **Enter** on a signed-out account, shows a sign-in link and a code: open the link in any browser, a phone included, type the code there, and the sign-in finishes by itself. **c** sends the code to your terminal's clipboard and **Tab** shows it on a line of its own to select.

**Local network**: the deck's Local network has its own **Network** tab, reached with **→** (or **l**), with what the panel in the browser has. **Space** turns sync with paired decks on or off, picks which accounts paired decks get, and sets the sharing, pairing and Tailscale switches. On a deck, **Enter** accepts one that asks to pair, checks a paired one now, or lets a declined one ask again; **n** names it and **x** declines, unpairs (it asks first) or stops dialling an address. **n** on this deck's own line renames it. **+** adds a deck by its address or with an invite: make one to paste on the other deck, or paste the one it made. **r** checks every paired deck now. A deck that asks to pair while you are on the accounts is said there too, and **←** goes back to them.

**Adding an account over SSH**: **+** signs one in, and **Enter** on an account whose login has expired signs it in again, keeping its slot, alias and history. The screen shows a sign-in link to open in any browser; once you approve, the page there shows a code, which you paste back into the terminal. **Ctrl+O** sends the link to your terminal's clipboard, and **Tab** shows it alone, for a selection to take whole. The clipboard key needs a terminal that allows it (OSC 52); inside tmux, also `set -g set-clipboard on`. If that browser runs on the machine itself, the sign-in finishes without the code. The account you are using stays active throughout. Sign-in goes through the deck, so it needs one running.

`swap` and `use` are other names for `switch`, `account` and `ls` for `accounts`, `quota` for `usage` and `ps` for `sessions`; `status`, `stop` and `logs` are `--status`, `--stop` and `--logs`. `ccdeck swap 1 2` does not exchange two slots the way claude-swap's `cswap swap` does — it says so and points you there.

**The commands ask the deck that is running.** A switch from the terminal goes through the same route as **Switch** on a row, so it waits for the same lock as the panel, Auto-switch and a sign-in in flight, the panel shows it at once, and it lands in the Projects report's history. With no deck running, `accounts`, `switch` and `usage` read and drive claude-swap's store directly; `sessions` and `open` need a deck, since sessions are what a deck watches. After a switch, the command says how many running Claude sessions move with it — all of them, from their next message.

**Over SSH**, `ccdeck open` prints the line to run on your own computer, `ssh -N -o ExitOnForwardFailure=yes -L 14317:127.0.0.1:4317 you@that-machine` (with `-p` when sshd is not on 22), and the deck then opens at `http://127.0.0.1:14317` in your own browser. Your end is not 4317, so it cannot land on a deck of your own. The deck still listens only on 127.0.0.1; the tunnel is your SSH connection. To stay in the terminal instead, `ccdeck tui` shows the accounts there, and a start over SSH says so.

**The usage report** (`ccdeck usage --md`, 7 days unless `--days` says otherwise) is the same Markdown the Usage panel's menu copies or downloads: totals, then per day, project, model and the ten costliest sessions, and the accounts' limits now. It holds folder names, never prompts, file contents, paths, tokens or email addresses. With no deck running it is built from ccusage alone, so the sessions carry no project names.

**For scripts**, every command but `tui` takes `--json` — one object on stdout with `schemaVersion` and `ok` — and every one takes `--port <n>` to name a deck. Nothing prompts without a terminal: `ccdeck switch` with no account named and no terminal is an error, not a wait. Exit codes are 0 done, 1 failed, 2 the command line was wrong (an account nothing matches, a misspelled command), and 3 no deck is running.

A misspelled command is refused — `ccdeck acounts` suggests `accounts` and starts nothing — so a typo over SSH never leaves a deck behind.

## SSH devices in Workspace

Add a device with **+** beside **Devices** at the foot of the Sessions list, with **Devices** in Quick Open, or from **More** on a phone. Fill in **User**, **Host or IP** and, when it is not 22, **Port**: the user can be an email address, and pasting `user@host:port` into **Host or IP** fills all three. For a host in your `~/.ssh/config`, pick it under **From your SSH config**, or click **Use an alias from ~/.ssh/config** and type its name. Test and save it, comparing the host fingerprint with the device if OpenSSH asks you to confirm it. A device that SSH reaches is saved whether or not ccdeck runs there.

Each device in **Devices** offers two ways to reach it:

- **Sessions**, through ccdeck on the device. That needs a compatible ccdeck running there, with Workspace enabled and its terminal engine installed, and an SSH server that allows a connection to ccdeck’s loopback port through SSH. Where ccdeck is missing, **Install ccdeck** runs `npm install -g ccdeck` there over SSH, never with `sudo` and into `~/.local` when npm’s own folder is not writable, then starts it; it needs Node.js 18 or newer on the device. Where it is installed but stopped, **Start ccdeck** starts it (and the Sessions list offers **Start** on that device’s line). Neither runs unless you press it. A deck started over SSH on a Windows device stops when that SSH session ends; start it there instead.
- **Terminal**, a plain terminal on this computer, in Workspace, that types the device’s `ssh` command for you. It needs nothing on the device.

Saved devices connect on their own. Their sessions sit in the Sessions list beside this machine’s, each tagged with its device’s name, and one waiting on you counts in the waiting total, the tab title and the notifications like a local one. Open it and it takes a Workspace pane like a local session, with its tab, its split and its place after a reload; Chat is not offered for it, since its conversation is on the other machine. **+** on a device’s line, or **New session** in Devices, starts a Claude Code or Codex session in a project path on that device. Closing the pane or losing the SSH connection leaves the agent running there, and **Try again** reconnects to the same session. **Disconnect** in Devices keeps a device disconnected until you press **Connect**.

## Local network

A Claude login expires on the machine that has not used it for a while, and stays alive on the one that has. With two or three machines that is a `claude login` a week, each time on the machine you are not sitting at. **Local network** is the row at the foot of the Accounts panel, on its Claude and Codex sides alike, and it is that chore done for you: decks on one network find each other, pair, and a login that has expired on one is copied back from another that still has it. Since 3.81.0 it lists Codex logins beside Claude's, and a paired deck adds a Codex login you tick as a Codex account of its own.

Four pictures, which are also the guide the section opens from `See how it works`:

<table>
<tr>
<td><img src="assets/guide/lan-1.svg" width="440" alt="A login can expire on one machine while it still works on another."></td>
<td><img src="assets/guide/lan-2.svg" width="440" alt="Both decks are on. They find each other and ask to pair."></td>
</tr>
<tr>
<td align="center"><sub><b>1.</b> A login can expire on one machine while it still works on another.</sub></td>
<td align="center"><sub><b>2.</b> Both decks are on. They find each other and ask to pair.</sub></td>
</tr>
<tr>
<td><img src="assets/guide/lan-3.svg" width="440" alt="Tick which logins this machine may hand out. Nothing is shared until you do."></td>
<td><img src="assets/guide/lan-4.svg" width="440" alt="An expired login is copied from a paired machine within a minute."></td>
</tr>
<tr>
<td align="center"><sub><b>3.</b> Tick which logins this machine may hand out. Nothing is shared until you do.</sub></td>
<td align="center"><sub><b>4.</b> An expired login is copied from a paired machine within a minute.</sub></td>
</tr>
</table>

**On each machine, in order:** open the Accounts panel (`A`), press the sliders button beside **Local network** at its foot, and tick the logins this machine may hand out. The section is on unless somebody switched it off. The two decks find each other over a UDP beacon on port 45317 and ask each other to pair; press `accept` where it is asked, and from then on every paired deck is asked once a minute for the ticked logins this deck is missing or has expired.

**When they do not find each other** — a VPN, a guest network, two subnets — **Add a deck**, the link button at the top of the section, reaches a deck by address, or with an invite the other deck minted. An invite is the route when the machine that cannot be seen is this one.

**What is shared, and with whom.** Nothing until you tick a login, and then only that login, and only with paired decks. A login ticked on one deck arrives on every deck paired with it: added where it is missing, repaired where it has expired, and never in place of one that still works. The deck asks the machines it finds, and a machine that is asked waits for somebody there to press `accept` unless its `Say yes to every deck that asks` switch, in the same dialog, is on. That switch starts on, so your own machines pair without a press. It also means a deck the switch pairs can add the logins ticked on it to this machine, and Auto-switch, if it is on, may later move Claude Code or Codex to one of them — so on a network you do not own, turn the switch off. What still takes a person is the tick: a paired deck is handed nothing until somebody ticks a login here. A login that arrives from a deck somebody here accepted, paired by invite or reached by its typed address is ticked here too, so this machine can repair the next one; a deck the switch paired is handed only the logins a person ticked on this deck, never the ones that were ticked by arriving, so untick and tick such a login again to hand it to those decks as well — and what a deck the switch paired brings here is not ticked here at all. What crosses the wire is the same live credential a share carries, sealed to the deck it is addressed to, so treat the pairing decision as the moment that matters. Unpairing stops future rounds; a login already copied stays where it went.

**A ticked login goes out even while this machine is signed in to it** (since 3.48.1). That has a cost: a Claude login renews once, so two machines on one copied login race at each renewal and the one that renews second is signed out (“Login expired”). The deck does not warn just because a paired deck is on the same account; if a login does expire, its row says **Login expired** like any other. To keep the login in use on this machine, turn off **Send the login this deck is using too** in the same dialog. The dialog then marks it **in use here · not sent** when it is ticked, a paired deck reads it as **in use there** (or does not see it, while this deck hides which account it is on), and it goes out like any other ticked login as soon as this machine switches to another account; a paired deck that already holds a copy of that login, from before this machine switched to it, can still renew it first and sign this machine out. A deck updated from an earlier version starts with the switch on, whatever it showed before: only a choice made on 3.48.1 or later is kept.

On a Mac, **cannot share here** is different from **expired here**. It means this ccdeck process cannot read the Keychain copy, so that machine is not used as a credential source and another deck does not keep trying to “repair” the same healthy slot every minute. A LAN import is checked after it lands too; if the receiving Mac still cannot read the Keychain, the round reports that problem instead of claiming the login was repaired.

Step by step: [Repair Claude and Codex logins across machines](https://ccdeck.dev/guides/local-network/)

## Options

```
ccdeck [options]
ccdeck <command> [options]      accounts, switch, usage, sessions, open — see From the terminal

  -p, --port <number>      Preferred port  (default: 4317; fallback: random 4318–4400);
                           with a command, the deck to ask
      --no-open            Don't open the browser automatically
      --foreground         Hold the terminal, the way every version before 3.20
                           did (Ctrl+C stops the deck again)
      --new                Replace the running deck with a fresh one
      --stop               Stop the running deck
                           (--port <n> stops only the one on that port)
      --status             What is running on this machine, and on which ports
      --logs               What a backgrounded deck wrote where a terminal would
                           have shown it
      --workspace <path>   Only capture sessions whose cwd is inside <path>
      --scope              Restrict to the current working directory
      --all                Capture every session on this machine  (default;
                           accepted and ignored — it is what a bare run does)
      --history <path>     Override the events log file
                           (default: this platform's log directory —
                           ~/Library/Logs/ccdeck on macOS, %LOCALAPPDATA%\ccdeck\Log
                           on Windows, $XDG_STATE_HOME/ccdeck on Linux)
      --no-persist         RAM-only mode — don't write or replay the log
      --install            Put the deck on your PATH and start it at login —
                           what an `npx` run needs to survive a reboot
      --install-service    Start the deck when you log in. Set up on first run;
                           this is only for putting it back
      --uninstall-service  Stop starting at login (`--uninstall` does this too)
      --at-login           What the login item starts the deck with: beside a
                           deck that is already running, it leaves that one be
      --codex              Force Codex capture even if ~/.codex/ is missing
      --no-codex           Skip Codex capture (Claude only)
      --claude             Force Claude capture even if Claude Code wasn't found
      --no-claude          Skip Claude entirely — no hooks, no claude-swap,
                           Codex accounts remain available (Codex only)
      --ref <name>         The ccdeck.dev page this command was copied from;
                           sent once, with the first install report
      --uninstall          Remove ccdeck's hooks from settings files and Codex's
                           terminal selection from your shell profile, and name
                           the files that still hold this deck's private key
      --purge              With --uninstall: delete those files too
      --json               With a command: one object on stdout, for scripts
      --best               With `switch`: the account Auto-switch would pick
      --md                 With `usage`: a Markdown report of tokens and cost
      --days <number>      With `usage --md`: how many days it covers (default 7)
  -h, --help               Show this help
  -v, --version            Print the version and exit
```

A word in first position that is not a command — [From the terminal](#from-the-terminal)
lists them — is refused, so `ccdeck acounts` never starts a deck. Anything else
on the command line is reported as an unknown option and then ignored — the deck
still starts, so a typo costs you a warning rather than a dashboard.

`--foreground` is there for anything that was relying on the old behaviour — a
wrapper script, a CI step, a supervisor of your own that starts the deck and
waits on it. On the first run after upgrading, the deck from the older version
is stopped and the new one takes its place; the boot report says so.

`ccdeck` runs in the background. The boot report prints in your terminal exactly
as it always has — the hooks, the port, the URL — and then the prompt comes back
and the deck stays up: closing the window does not take it with you any more,
because it is in its own process group and the terminal's hangup never reaches
it. `ccdeck --stop` ends it, `ccdeck --status` says what is running, and
`ccdeck --logs` shows what it wrote after you stopped watching. Ctrl+C while the
boot is still printing cancels the start, which is the one thing it still means.

One Windows exception, and it is `ssh`'s rather than the deck's: OpenSSH puts a
session's processes in a job object that it kills when the session ends, and
nothing started from inside one survives it. A deck started from an ordinary
Windows terminal, or by the login task below, keeps running — measured on a real
machine, from a second SSH session, still serving.

It also starts when you log in, so a reboot does not cost you the morning's
events. That is set up once, on the first run, and said out loud when it happens;
`ccdeck --uninstall-service` undoes it and `ccdeck --uninstall` takes it with the
hooks. A launchd agent on macOS, a `systemd --user` unit on Linux, a Task
Scheduler logon task on Windows — none of them carrying a restart policy of its
own, because the one that decides when a crashed deck stops coming back lives in
ccdeck and two policies over one process is how a stop becomes a suggestion. An
`npx` run never installs one: it would name a path inside npm's cache, which npm
deletes without warning — nor does a `pnpm dlx`, `bunx` or `yarn dlx` run, for the
same reason. A Linux machine that does not run systemd gets none either, and the
first start says so. On Linux, `systemd --user` is torn down at logout unless
`loginctl enable-linger` is on for your account — the install says so rather than
changing that for you.

If the deck falls over on its own, it comes back — five times in ten minutes,
with the wait doubling each time, and then it stops and says so in the log rather
than spinning on a machine nobody is watching. A clean `--stop` is never answered
with a restart, and neither is a deck that failed to start in the first place:
retrying a port the OS will not give you just prints the same refusal six times.

Typing plain `ccdeck` beside a deck that is already running opens **that deck's
tab** rather than building a second one. It used to build the second one: port
4317 was busy, so the new deck took a random port out of 4318–4400 and stood
there beside a perfectly healthy first one, and neither mentioned the other.
The port fallback is still there — 4317 is also the standard OTLP collector
port, and Windows reserves whole TCP ranges for Hyper-V, WSL2 and Docker — but
it now runs only when the thing holding the port is *not* one of your decks. The
deck on the port has to prove it is yours, with the same token handshake the
hooks use, before its tab is opened.

**There is only ever one.** A start that asks for a different deck — a port, a
workspace, a log, either `--codex` or `--claude` pair — or that is a newer
version than the deck running, stops that deck and takes its place; `--new` does
so unconditionally. Two starts at the same moment, such as the login item and a
terminal opened at login, wait for each other instead of both starting. The rule
holds per Claude config directory: pointing `CLAUDE_CONFIG_DIR` somewhere else
is a second deck with its own identity, as it always was, and the login item is
given the same directory as the shell that installed it, along with every other
variable in the table below that the shell had set.

ccdeck looks for each CLI before it does anything on that CLI's behalf. Claude
Code counts as present when its binary is on `PATH` (or in one of the places its
installers put it), or when its config dir carries traces of having been used;
Codex counts as present when `~/.codex/` exists. On a machine with only one of
them, the other one's hooks, installs and panels are skipped rather than shown
empty — the boot banner says which way it went, and `--claude` / `--codex`
override it if the guess is wrong. A CLI installed while the deck is running is
noticed within about fifteen seconds, and the deck restarts itself to serve it
(unless you started it with `--no-claude` / `--no-codex`).

`--workspace` is a filter this deck applies to itself, not a claim on the sessions it matches: **every** running deck whose workspace contains a session's directory draws that session. That is not a way to keep a machine-wide deck and one scoped to `~/proj` side by side: in one Claude config directory the second start stops the first and takes its place, as above. The filter reads the same way on all three paths a session can reach the canvas by — Claude Code's hook, Codex's rollout files, and the boot replay of the events log — and the events log still gets exactly one copy of each event, whichever decks are up. A relative path is resolved against the directory you start the deck in, and once, so every path scopes to the same tree. The log is machine-wide by default and shared by every deck on the box, so a scoped deck replays only the part of it that is inside its own workspace: it comes up showing what it will go on to capture, and nothing else.

That one events log is also the reason Clear is not quite the per-deck button it looks like. The decks elect a single writer for each log file, and only that deck may empty it: Clear on any other deck wipes its own canvas and leaves the file to the deck that writes it. The confirmation says which of the two you are about to do, and how many decks share the log when it is yours to empty — so `--history` or `--no-persist` gives a deck a log of its own if you want Clear to answer to nobody else.

Step by step: [Show one project's Claude Code and Codex sessions](https://ccdeck.dev/guides/one-project/)

Environment:

| Variable | Effect |
|---|---|
| `AGENT_DAG_PORT` | Default port, same as `-p` |
| `CODEX_HOME` | Override `~/.codex` |
| `AGENTS_DECK_NO_CODEX_LIVE` | Set to `1` to disable switching an existing native shared Codex app-server |
| `CCDECK_CODEX_HOMES` | JSON array of additional absolute Codex home directories to monitor and list in Accounts; restart ccdeck after changing it |
| `AGENTS_DECK_NO_INSTALL=1` | Never install or update claude-swap / ccusage or the terminal's `ccdeck`, never download the terminal engine, never ask npm about releases, never read the status pages, and never send reports or feedback. The Claude Code hooks, opencode's plugin and Copilot's hooks file still go in: they are how sessions reach the board, and each has its own switch |
| `AGENTS_DECK_NO_DOWNLOAD=1` | Never download the `uv` binary, `macmon` or the terminal engine, but keep the managed installs |
| `AGENTS_DECK_NO_UPDATE_CHECK=1` | Don't ask npm about releases, but keep everything else |
| `AGENTS_DECK_NO_STATUS=1` | Don't read Anthropic's and OpenAI's status pages, so no incident chip appears |
| `AGENTS_DECK_NO_FRESHEN=1` | Never nudge claude-swap to collect usage early |
| `AGENTS_DECK_NO_NOTIFY=1` | Never raise a desktop notification: not when a session blocks and no page is open, not when Browser Watch finds something, and not about your accounts |
| `AGENTS_DECK_NO_LAN=1` | Keep **Local network** off, whatever its switch in the panel says |
| `AGENTS_DECK_NO_REPORTS=1` | Never send usage reports, nor the device fingerprint with feedback |
| `AGENTS_DECK_NO_RADAR=1` | Keep Telemetry Radar from looking for Claude Code's collector or capturing in the background — see [Claude Telemetry Radar](#claude-telemetry-radar-macos-linux-and-windows) |
| `AGENTS_DECK_NO_OPENCODE=1` | Leave opencode alone: no ccdeck plugin (`ccdeck.js`) in its plugins folder, `~/.config/opencode/plugins` (one an earlier start wrote is taken out), so its sessions stay off the board. `ccdeck --uninstall` removes it too |
| `AGENTS_DECK_NO_COPILOT=1` | Leave GitHub Copilot CLI alone: no `ccdeck.json` in its hooks directory (one an earlier start wrote is taken out), so its sessions stay off the board. `ccdeck --uninstall` removes it too |
| `COPILOT_HOME` | Where GitHub Copilot CLI keeps its settings, as Copilot reads it; the deck's hooks file goes in its `hooks` directory |
| `AGENTS_DECK_CSWAP` | Full path to `cswap`, when it lives somewhere unusual |
| `AGENTS_DECK_CLAUDE` | Full path to the `claude` CLI |
| `AGENTS_DECK_CCUSAGE` | Full path to your own `ccusage`, used ahead of everything else |
| `AGENTS_DECK_SKILL_HOOK` | Set to `0` to leave out the `UserPromptExpansion` hook, which lets Skill activity count the slash commands you type. On by default, and added only where every Claude Code found is 2.1.116 or newer. Unset, empty or `1` is on; any other value turns it off |
| `CLAUDE_SWAP_BACKUP` | Override the claude-swap store root the Accounts panel reads |
| `CCDECK_HOME` | Put everything the deck writes — its state and its log — under this directory instead of the platform default. Wins over every rule below it |
| `CLAUDE_CONFIG_DIR` | Override `~/.claude` — the hook entry, the event log and everything else the deck writes move with it |
| `AGENTS_DECK_LHM_PORT` | Port of a running LibreHardwareMonitor web server, when it is not 8085 (Windows temperatures) |

`AGENTS_DECK_NO_MUSIC=1` turns Radio off: no station directory requests, no play reports and no playback. It is not in the table because, unlike the variables above, the login item does not carry it and the desktop app does not take it from your login shell: it holds for a deck started where it is set.

On macOS and Linux, a deck that cannot find `claude` — one started by the login item, a service or the desktop app, whose PATH never read your shell's startup files, on a machine where Claude Code comes from nvm, mise, volta or the like — asks your login shell once for its PATH and adds the folders it is missing after its own, so the sign-in and the quota read find the `claude` your terminal runs. A deck that finds `claude` already, or is given `AGENTS_DECK_CLAUDE`, starts no shell. `AGENTS_DECK_NO_LOGIN_SHELL=1` turns it off; like `AGENTS_DECK_NO_MUSIC`, it holds for a deck started where it is set.

Usage history is read with `ccusage`, and the deck takes the first of these that answers: `AGENTS_DECK_CCUSAGE` if you set it, then the copy it installed for itself under `~/.agents-deck/ccusage`, then a `ccusage` on your PATH, then `npx -y ccusage@latest`. On a machine with no npm at all, such as the desktop app on a computer without Node, the deck downloads its copy from the npm registry itself, checked against the sha512 the registry publishes, and there is no npx step. So installing ccusage yourself is enough — the deck will not fetch a second copy, and it works under `AGENTS_DECK_NO_INSTALL=1`, which is the combination that variable is for. When something fails, the modal names which of those four it was.

Open **Usage → By session** and select a Claude Code or Codex row to inspect its whole-session cost estimate, input/output and cache tokens, model breakdown and activity dates. This also works for historical sessions no longer on the canvas. The whole session may extend beyond the period selected in Usage; logs missing from this machine cannot be recovered by the inspector. Its token breakdown also shows **Cached input reuse**, the share of the session's measured input that was read from cache.

For Codex, **Estimate using** compares ccusage's automatic estimate with Standard, Fast or Flex scenarios. Automatic pricing follows recorded settings where available and may use the current Codex config for unmarked usage. Scenarios apply one mode to the whole session, use ccusage's model-specific multipliers, and never change Codex settings or billing. Requested modes do not confirm the tier actually billed. This requires a ccusage version that supports the chosen report; older copies show an update message rather than silently substituting another mode. See [ccusage's Codex pricing behavior](https://ccusage.com/guide/codex/).

**Quota history**, at the foot of the Usage panel, opens the Claude and Codex quota readings the deck has already taken for the account in use, window by window over time, with a dashed line for even use until the reset — a guide, not a forecast. Recording it adds no requests; the readings are kept in `quota-history.json` in the data directory for 35 days, up to 2 MB. Under each 7-day bar, a line says how full the last weeks were when they reset: the deck keeps the last reading of each window, for every account, in `quota-closes.json` for 400 days, and up to 45 minutes before a 7-day window resets it asks for one fresh reading if the last is over an hour old — one collection a week per account.

Step by step: [See Claude Code and Codex cost and quota left](https://ccdeck.dev/guides/cost-and-quota/)

Being told to restart after an upgrade is local only — no network involved — and cannot be turned off, because a deck running superseded code is a bug you cannot see any other way.

## Uninstall

```bash
npx ccdeck --uninstall
```

Removes every hook entry ccdeck injected from `~/.claude/settings.json`, and `~/.codex/hooks.json` if present — and the login item, if this machine had one — and then stops every deck still running, with a line for each. Those two exceptions to the narrowness below are deliberate: a login item left behind would keep starting a deck whose hooks had just been removed, and a deck left running would put them back itself on its next update. A deck that cannot be stopped makes the command exit 1.

It also takes out the "ccdeck Codex accounts" block that **Enable terminal selection** wrote into your shell profiles, since left behind it would run `codex` through a helper that may be gone. It looks in `$ZDOTDIR/.zshrc` and `~/.zshrc`, `~/.bashrc`, `~/.bash_profile`, `~/.bash_login` and `~/.profile`, and on Windows in the PowerShell 7 and Windows PowerShell 5 profiles (`profile.ps1` under `Documents\PowerShell` and `Documents\WindowsPowerShell`, in OneDrive's Documents too), with a line for each file it cleaned. A file whose markers are incomplete is left untouched and named, and the command exits 1; once no block is left, the helper copy, `codex-terminal` in the data directory, goes too.

Apart from that block, it removes the hook entries and nothing else. The forwarder script
(`~/.claude/agent-dag/hook.js`), the discovery directory around it, the events
log, the deck's own state, Tool activity's history included, and the tools
ccdeck installed for you — claude-swap, ccusage, and a `uv` binary if it had to
fetch one — are all left in place. claude-swap has its own uninstaller, below;
ccusage and `uv` live in `~/.agents-deck/` and go with that folder.

Four directories hold ccdeck's own files, and the second one matters most:
`~/.claude/agent-dag/` (the forwarder and the discovery directory), the
platform's **data** directory, the platform's **log** directory, and
`~/.agents-deck/` (the tools the deck manages).

| | macOS | Windows | Linux |
|---|---|---|---|
| data — `prefs.json`, `tool-audit/`, `engine/` | `~/Library/Application Support/ccdeck` | `%LOCALAPPDATA%\ccdeck\Data` | `$XDG_DATA_HOME/ccdeck` |
| log — `events.jsonl` | `~/Library/Logs/ccdeck` | `%LOCALAPPDATA%\ccdeck\Log` | `$XDG_STATE_HOME/ccdeck` |

`engine/` holds the terminal engine, and `engine-minimum-version` beside it the
oldest engine the deck will run again. **Settings › General › Experimental › Remove the engine**
empties `engine/`, and the engine installs again the next time a terminal opens.
All of them stay after `npm uninstall -g ccdeck`; delete them
with the data folder.

`--uninstall` stops the deck, not the sessions it started. On Linux and macOS, a
session started in a [terminal pane](#terminal) runs in the deck's own tmux and
keeps running after the deck stops: end each one first, with `/exit` or `Ctrl+D`
in its pane.

`prefs.json` is the one to delete deliberately: it holds this deck's **Local
network private key**, the one every deck you paired with has pinned. Leaving it
behind leaves that identity on the machine. (`~/.agents-deck/` holds the managed
tools and the deck's records about them, `radar-monitor-<port>.json` and
`radar-settings-<port>.json` once Telemetry Radar has monitored — the
destinations it resumes and the collectors it found — but no key.)

**Allow capture** changed the system, so undoing it takes an administrator too.
On macOS:

```bash
sudo launchctl bootout system/dev.ccdeck.chmodbpf
sudo rm /Library/LaunchDaemons/dev.ccdeck.chmodbpf.plist "/Library/Application Support/ccdeck/ccdeck-chmodbpf"
```

On Linux, give `tcpdump` back its packaged state:

```bash
t=$(readlink -f "$(command -v tcpdump)"); sudo setcap -r "$t"; sudo chgrp root "$t"; sudo chmod 0755 "$t"
```

The data directory also holds `quota-history.json`, `quota-closes.json` and
Tool activity's `tool-audit/` folder — up to 90 days of which tools and
commands your agents ran, and how long they took. None of them holds a key, so
`--uninstall` leaves them, and so does `--purge` below, which deletes only the
files that can hold one. **Clear…** on **Clear
history** under **Settings › Data › Tool history** empties the tool history
while the deck runs; deleting the folder removes it.

`uv tool uninstall claude-swap` (or `pipx uninstall claude-swap`) removes the
account switcher.

### Deleting the key

You do not have to work the table above out for yourself, and on an upgraded
machine it is not the whole answer: `prefs.json` moved to the data directory by
being **copied**, so a second copy is still in `~/.claude/agent-dag/` and
deleting one of the two is not deleting the key.

`--uninstall` prints every path that still holds one, resolved for your machine.
Adding `--purge` deletes them:

```bash
npx ccdeck --uninstall --purge
```

That takes your ccdeck settings — pairings, aliases, which accounts this deck
offered — with the key, which is the point: after an uninstall there is nothing
left for them to configure.

Step by step: [Uninstall ccdeck and remove its Claude Code hook](https://ccdeck.dev/guides/uninstall/)

## Updating

The deck checks npm for a newer release at most once an hour, plus once when it starts — a ~20-byte GET to `registry.npmjs.org`, asking about the package this copy would actually install (a deck started with `npx ccdeck` asks about `ccdeck`). When that names a version it has not seen before, one more request confirms the version is really there: npm moves the dist-tag before the version itself has propagated, and a banner shown inside that window ends in `ETARGET` instead of an upgrade. So a check is one request, or two when there is something new to confirm — and a version that is tagged but not yet installable is looked at again in five minutes rather than in an hour. To ask immediately, press **Check for updates** in What's new (**Open** beside What's new in **Settings › About**, or the version chip, which the topbar shows only when there is news about the version), which runs the same check under the same limits and offers the same update as the banner below. In the desktop app, whose deck leaves updates to the app, **Check for updates** asks the app's own updater instead, and What's new says where that check stands.

What the banner offers depends on how this copy was installed:

| Installed as | Offer |
|---|---|
| global npm install | **Update now** — runs `npm install -g` on the package you installed, then restarts once nothing is running |
| `npx` | **Update & restart** — re-runs the spec through npx, which fetches a fresh copy and takes over the same port |
| `pnpm dlx`, `bunx` or `yarn dlx` | the command — a one-off copy cannot be upgraded in place, so the global install is what is shown |
| git checkout | the command, because your working copy leads npm: `git pull && npm run build` |
| directory not writable | the command — a root-owned prefix is declined up front rather than failing inside npm |
| `AGENTS_DECK_NO_INSTALL=1` | the command only; you asked for no installs |

Nothing is installed unless you click, or, with **Update when idle** on (Settings › General; on by default), once nobody is looking at the deck and no agent has worked for 30 seconds. The argument vector is fixed in the server rather than taken from the request, and the command is always on screen — button or no button. If npm fails, the banner shows npm's own last line.

**The `ccdeck` your terminal starts** is a separate copy whenever the deck runs from the desktop app, npx or a checkout, and it does not move when they do. When the first `ccdeck` on your PATH is older than the deck, the deck runs the same install for it — `npm install -g --prefix <its prefix> ccdeck@latest`, into the prefix that copy lives in — five minutes after it starts, without waiting for an idle moment, since nothing of the deck's restarts. It does that only for a global npm install of `ccdeck` whose folders you can write, under the same switch (the desktop app shows none, and keeps it on), and never with `AGENTS_DECK_NO_INSTALL=1`. A root-owned prefix, pnpm, yarn or bun, or an old `agents-deck` or `agent-dag` install is left to you: **Settings › About** shows the command, and why an automatic install failed when one did. An install that failed is tried again after half an hour.

**The terminal engine updates with ccdeck.** Each ccdeck version names the engine version it runs. An npm update installs that engine beside the new ccdeck, and the desktop app's update carries it. The deck moves it into `engine/` the next time a terminal asks for it, after the same checks, and never goes back to an older engine. **Check for an update**, under **Terminal engine** in **Settings › General › Experimental**, installs the version this ccdeck names when the one in place is older.

### Windows update says installed but the version stays old

Newer ccdeck versions target the npm prefix of the running copy and verify its version after installation. A different Node installation on PATH no longer redirects that update into another copy.

An older installation already stuck in this state needs one manual update to receive that fix. For a Windows **npm installation**, run this in PowerShell to update the copy owning the `ccdeck.cmd` command, then close and reopen ccdeck:

```powershell
npm install -g --prefix (Split-Path (Get-Command ccdeck.cmd).Source) ccdeck@latest
```

For the **desktop app**, run the latest [Windows installer](https://github.com/BarganConstantin/ccdeck/releases/latest) instead; updating npm does not replace the desktop app's bundled copy. Your accounts and settings are kept.

### Restarting

ccdeck runs as a two-process pair: a supervisor that owns nothing but the lifecycle, and the deck itself. When newer code is found, the deck exits with code 75 and the supervisor brings it back **on the port it actually bound**, which is not always the one it asked for. Both live in their own process group since 3.20, so stdout goes to `deck.log` rather than to the terminal you started from — `ccdeck --logs` reads it back. The supervisor also puts the deck back after a crash, five times in ten minutes with the wait doubling, and then stops and says why rather than spinning.

It restarts on its own only after 30 seconds with nothing running, because hook events are fire-and-forget and anything fired during the gap is lost. **Update when idle**, in **Settings › General › Updates**, turns that off; the deck keeps the choice in its `prefs.json`, so every tab and the next start agree. Under `--no-persist` a restart is refused outright — with no event log there is nothing to replay, and the canvas would be gone.

Step by step: [Update ccdeck to the latest version](https://ccdeck.dev/guides/update-and-restart/)

## Design

- Node = agent (root session or subagent)
- Edge = parent → child (spawn); tool calls sit beside their agent's node
- In-flight animates; settled dims
- Double-click a node for the full story

## Names

**ccdeck** is the name — of this repo, of the npm package and of the command.

The deck used to be published as `agents-deck` and `agent-dag` as well. Neither
is published any more; both stay on npm at their last version, 3.22.8. An
install under one of them keeps running, but it may never update itself again,
and the only command it puts on your `PATH` is the old one. To move to `ccdeck`:

```bash
npm rm -g agents-deck agent-dag
npm i -g ccdeck
ccdeck --install-service   # only if the deck started when you logged in
```

The repository was previously named `agents-deck`; the old URL redirects here,
so existing clones, links and bookmarks keep working.

## Questions people ask

**Does it work with Codex, or only Claude Code?**
Both, on one canvas. Claude Code arrives through a hook, Codex through its
rollout log, and the model chip tells them apart. Codex threads with a recorded spawning parent appear as connected child
sessions, grouped together for layout, focus and dragging. Missing links are
left unconnected. The *blocked on you* queue is Claude Code's; a Codex session joins it while it waits on an approval or a question, when it runs in a terminal set up with ccdeck's terminal integration. See [Claude Code and Codex](#claude-code-and-codex). Step by step:
[Set up ccdeck for Codex CLI](https://ccdeck.dev/guides/codex/)

**Does anything leave my machine?**
Your sessions, never. The deck binds `127.0.0.1`, so your sessions, prompts, files,
project names and paths stay put. It does send usage reports — no longer anonymous:
version, system, your IP address and a device fingerprint, and errors — unless it
was started with `AGENTS_DECK_NO_REPORTS=1`.
Beyond those, the main outbound requests are a ~20-byte version check to the npm registry at most once
an hour, whatever the usage panels ask Anthropic and OpenAI for about your
own quota, and, once you open Radio, the Radio Browser directory and the
station or YouTube stream you play. [What it touches](#what-it-touches) lists all of it.

**Can it interfere with what my agent does?**
Watching, no. The hook it installs is a forwarder: it POSTs the event and exits `0`.
Exit codes and stdout are the two channels Claude Code's hook protocol gives a
hook for allowing, denying or rewriting a tool call. It never uses the exit code,
and says one thing on stdout only: a name you gave a running Claude session in
the deck, once, as Claude Code's `sessionTitle`, which renames the session as
`/rename` does. A test pins both halves and that one exception.
A few things you press do reach a running agent. **Switch** on a Codex account
moves supported running Codex conversations, and their subagents, to that
account: it waits for tools and approvals, may pause a reply, and sends one
Continue. **Continue** on a stopped background Claude Code session resumes it
with a prompt to carry on. On its own, ccdeck does this only where you turned it
on: with Codex Auto-switch on, a supported terminal task stopped by a usage
limit resumes on another account with one Continue, and **Continue stopped
background sessions** (**Settings › General**) presses Continue for you.
Otherwise Auto-switch only changes the account in use; running Claude Code
sessions pick it up on their next message.
A [terminal pane](#terminal) is different on purpose: it is the session's own
terminal, so what you type there, or reply from **Chat**, reaches the agent as
it would in any terminal.

**Does it need an account, an API key or a config file?**
None of the three. `npx ccdeck` and it runs.

**macOS, Linux, Windows?**
All three, and each release is tested on all three. The [terminal](#terminal)
works on all three too; Windows on ARM has none yet.

**A security tool on my Mac flags the terminal engine. Is it the real one?**
Check it rather than take our word for it. The engine is not signed with an
Apple Developer ID, and a security tool can flag an unsigned program that runs
in the background, starts shells and lists your processes, which is what a
terminal does. The deck runs it only after checking it against ccdeck's
signature. To compare your copy with the published one, run this in Terminal
(on an Intel Mac, `x64` in place of `arm64`):

```sh
cd "$HOME/Library/Application Support/ccdeck/engine"
sed -n 's/.*"payload": *"\([^"]*\)".*/\1/p' manifest.json | base64 -D; echo
V=0.1.15   # the "version" the line above printed
curl -sL "https://registry.npmjs.org/@ccdeck/engine-darwin-arm64/-/engine-darwin-arm64-$V.tgz" \
  | tar -xzO package/ccdeck-pro-engine | shasum -a 256
shasum -a 256 ccdeck-pro-engine
```

The two hashes must match each other and the `sha256` the `sed` line printed.
If they do, allow the engine in the tool and report the false positive to the
tool's maker. If they do not, quit the deck, delete that `engine` folder and
[open an issue](https://github.com/BarganConstantin/ccdeck/issues).

**What licence is ccdeck under?**
The dashboard is under the AGPL-3.0-only. The terminal engine that comes with it
is a separate program under its own licence; [License](#license) says how the two
fit together.

**What is the difference between `ccdeck`, `agents-deck` and `agent-dag`?**
One deck, three names on npm. `ccdeck` is the one to use; the other two are the
names it shipped under before, kept working so nobody's command breaks. See
[Names](#names).

**Do I have to keep a terminal open?**
No. Since 3.20 the deck runs in the background, survives the terminal closing,
and starts again when you log in. `ccdeck --stop` ends it.

## Community

- 💬 **Questions & ideas** — [GitHub Discussions](https://github.com/BarganConstantin/ccdeck/discussions)
- 🐛 **Bugs & feature requests** — [GitHub Issues](https://github.com/BarganConstantin/ccdeck/issues)

## Support ccdeck

ccdeck is maintained independently. If it helps you see which coding agent needs attention instead of checking terminal after terminal, [consider sponsoring its development](https://github.com/sponsors/BarganConstantin).

Sponsorships support bug fixes, documentation, and testing across macOS, Linux, and Windows. They're entirely optional.

## License

ccdeck is licensed under the **GNU Affero General Public License v3.0 only (AGPL-3.0-only)**.

The current release, as distributed by the project, is offered under the AGPL
in full: the complete current ccdeck-owned codebase, including the code
implementing features that existed before the relicensing.

Copyright © 2026 [Bargan Constantin](https://github.com/BarganConstantin).

See [LICENSE](./LICENSE) for the full license text and
[LICENSING.md](./LICENSING.md) for licensing history and additional details.

The terminal engine that comes with ccdeck is not part of ccdeck's code, and the
AGPL does not cover it: it is a separate program under its own licence, which
its package carries as `LICENSE`, beside `THIRD-PARTY-NOTICES` for the
open-source code it contains.
[LICENSING.md](./LICENSING.md#the-terminal-engine) says how the two fit
together.

ccdeck bundles third-party code under permissive licences (MIT, ISC,
BSD-3-Clause). Those licences are theirs, not ccdeck's, and their notices are
preserved in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
