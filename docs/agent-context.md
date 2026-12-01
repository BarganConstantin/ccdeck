# Owner's ccdeck work — continuation context

## Devices made clear — 2026-11-30

Branch `feature/devices-clarity` (worktree `~/.cache/ccdeck-wt/devices-clarity`),
from `development` at #2833 and brought up to date with it at #2846 (4.7.0)
before its pull request.

The owner found the devices UI (SSH machines) unintuitive. Decisions taken,
after comparing Herdr, VS Code Remote-SSH, Zed, the Codex app and Paseo:

- A remote session is a row of the ordinary attention groups, named by a
  quiet device tag; no "This device" wrapper and no group per device.
- Every saved device is read on its own while Workspace is on (the store is
  reference-counted and held by App, not only by the list). Not a device a
  person disconnected (`link.paused`, server memory) nor one whose last answer
  needs a person (`NEEDS_SETUP`). Unreachable backs off to two minutes.
- Remote waits feed the waiting pill, its queue, the tab title, the spoken
  announcement, OS notifications and the empty pane; `openRemoteRef` in App
  routes a `remote:` id to that device's Workspace. Stage asks, Chat alerts
  and N stay local.
- Devices live at the foot of the Sessions list (dot, name, state in words,
  one action). The left-rail Devices door was removed at the owner's request;
  Quick Open and the phone's More still open the dialog.
- The Devices dialog: selecting never connects; one state with one action;
  Rename and Remove at its foot; adding offers `~/.ssh/config` Host aliases
  (`GET /api/devices/ssh-hosts`) and one address field. ccdeck missing on the
  device is reported as not installed or not running (`link.detail`).
- The dialog keeps development's status marks (every state a mark and a word,
  `devices-dialog-rules.test.ts`) and lists the picked device's sessions live
  from the devices store, in the list's order, with no Refresh button. A
  device's word and tone come from `deviceWord` in `device-groups.ts`, so the
  Sessions list and the dialog never say a different thing.

QA pitfall, verified the hard way: `node bin/deck.js` with another
`CCDECK_HOME` STOPS the deck already serving 4317 ("started with different
settings"). For an isolated preview run `node src/server/index.mjs` with
`AGENT_DAG_PORT`, its own `HOME`, `CCDECK_HOME` and `TMUX_TMPDIR`, and
`AGENTS_DECK_NO_REPORTS=1`; seed sessions by POSTing hook events to
`/api/event`. A stand-in `ssh` early on `PATH` that answers `--version`,
`sessions --json` and a control-socket master from a fixtures file exercises
every device state without touching a real machine.


## Single development host and main conversations — 2026-11-18

The owner requested one ccdeck instance, serving the merged development code.
The installed desktop shell now uses the built `ccdeck-ui-dev-preview` checkout
on port 4317 with the normal local data. The synthetic preview on port 4479
and the extra TUI client were stopped; provider sessions remain in tmux.
The desktop shortcut `ccdeck dev.command` and the former v4 shortcut both use
the same dev launcher. Its current commit and checkout are recorded locally
in the user's cache under `ccdeck-dev/runtime.json`; recheck that marker and
the listening process before changing the runtime.

The owner also found Codex child threads in the main Sessions list. Their
independent lifecycle makes them graph roots, but a known parent identifies
them as delegated work. The list omits those children, including nested ones
and children whose parent has not loaded yet. Their graph identities, tools
and usage remain available inside the conversation. The regression exercises
real lineage events and the list's row builder.

## Workspace UI integration requested — 2026-11-17

The owner explicitly requested merging the reviewed UI batch into development.
The earlier local-only approval notes below describe the preceding review phase.
The integration base is development `b3a0687b6`, including the Codex account
handoff correction from PR #2599, next/v4 and engine 0.1.5.
Preserve its session chrome and keyboard work alongside the
compact rows, direct Chat composer and quiet active-pane styling. Validate the
combined tree and required PR checks before merging; no release tag or package
publication was requested.

During integration the owner clarified that compact named rows should not repeat
project labels when heading and provider already identify the session. Keep
project/prompt information in accessible text and tooltips, and show additional
context only for remaining same-provider collisions or actionable waiting rows.
The integrated UI follows the shared type, spacing and keyboard-focus tokens.

PR #2600 is the integration boundary. After its verified merge, the isolated
port 4479 preview moves to a detached merged commit in `ccdeck-ui-dev-preview`;
the feature worktree is then removed. Its helpers remain in the temporary
preview directory. Recheck the PR, checkout and process before relying on that
planned runtime transition. The local `development` branch contains archived
history: do not reset it or merge that history into the recreated remote branch.


## Workspace compact preview — earlier review on 2026-11-17

- Branch `feature/v4-terminal-chat`, worktree `~/Desktop/ccdeck-v4-terminal-chat`,
  based on `next/v4` `13d1d45c1`. First batch awaits the owner's visual review
  before integration; do not merge or start the next batch before that review.
- Isolated built-app preview: `http://127.0.0.1:4479/batch1-preview.html`, with
  synthetic sessions and transcripts. Terminal fixtures cannot attach to real
  agents; component-only local echo is on port 5197. Recheck processes before use.
- Preview launch/rebuild/stop helpers are under `/tmp/ccdeck-batch1-preview/`;
  `stop.py` checks recorded processes before stopping them. The preview HTML is
  ignored build output; regenerate with `make-review-page.py` after rebuilding.
- Scope, verification and limitations: `docs/research/herdr-batch1-verification.md`.
  Preserve the separately served session-chrome worktree and other agents' work.

## Intel CPU readings and pending Codex switches — 2026-11-17

The Intel CPU proximity reader is merged into `next/v4` through PR #2596,
merge `31b001723`. The optional installed `osx-cpu-temp` reader supplies CPU
degrees independently of the existing GPU and throttling sources. Actual
Intel Mac readings were verified in the API and Thermal panel; the eight
required CI checks passed. The merged runtime checkout is `v4-cpu-runtime`.

The follow-up branch `fix/codex-account-handoff-stall` targets `development`
after `next/v4` was integrated there through PR #2598. It includes the
development engine 0.1.5 pins. A native
account read confirmed the previous account while the selected default had
already changed: running command items kept deferring the shared-server
handoff. Supported direct-input sessions now use the existing durable
checkpoint protocol while tools run, with one steer and one continuation.
Unknown activity, approvals and user input remain guarded. The Accounts
panel names the account still in use above the list while switching.

The follow-up also reproduces a second gap: an explicit usage-limit failure
just before authentication was idle and omitted from the paused-turn list.
New account switches can capture the latest direct-input usage failure from
the preceding five minutes, retain it across other conversations' checkpoints,
and continue it once after a different login is confirmed. Same-account
refreshes, old errors, manual interruption, new input and uncertain sends do
not replay it. The owner's existing limited conversation was inspected only;
do not resume it as a verification step.

Read the local runtime marker before restarting: the desktop may be serving
this follow-up checkout on port 4317 instead of the merged runtime. Do not
equate a selected default with a completed native login, or synthetic protocol
tests with a live account handoff on every provider version.

## Local single Done group — 2026-11-16

Owner requested one Done section instead of separate new/seen sections.
Local branch `fix/v4-single-done-group`, based on next/v4 `49d95fb8`, runs
from `~/.cache/ccdeck-wt/v4-single-done-group` on port 4317 through the
installed desktop wrapper. New results retain their priority and seen state;
the list combines their header, count and fold, with an accessible dot on
unseen rows. No changes have been pushed or merged. Relevant tests (86),
typecheck and build passed. Isolated browser fixtures verified combined
counts and clearing the dot after selection, Rider Black/Light and 390/320px.
The temporary Vite preview was stopped; keep one owner-facing v4 backend.

Updated: 2026-10-29. This is a handoff, not a claim that processes or remote
branches still have the same state. Verify them at the start of a new session.

The notes below that deliver work to `development` describe an earlier branch
flow. Branches, pull requests and releases now follow
[`release-workflow.md`](release-workflow.md).

## Local memory audit — 2026-10-29

- Owner requested lower memory use with existing behavior and retention intact.
  Audit branch: `fix/memory-retention`; its completed commits are also applied
  to `feature/jira-write-actions`, reviewed in public PR #2314. Check the
  current PR and branch state before treating this as an integration record.
- At verification time the single dashboard backend on `127.0.0.1:4317` served
  a dedicated `development-runtime-2314` checkout of the reviewed Jira source.
  After integration, that checkout follows the development merge commit so the
  feature worktree can be removed. The installed desktop shell connects to it.
  Inspect the current listener, commit and worktree before replacing anything.
- Confirmed fixes cover compressed-asset cache bounds/backing buffers, consumed
  Radar buffers, oversized backing strings behind tool previews, stale canvas
  dimensions and tracker request cancellation. Tests and controlled measurements
  are documented in [the memory audit](features/memory-retention-audit.md).
- Settings cycles, 720 populated detail visits per tracker, 90 large Jira
  boards, 330 paginated forge lists and 240 job-log expansions were measured
  in isolated Chromium. The shared JSON reader now retains cancellation and
  deadlines through body consumption; 80 real browser streaming requests
  verified both paths. Native desktop sampling was short and uncontrolled;
  several-hour real-traffic stability and an overall before/after RAM percentage
  remain unverified. Do not add individual synthetic savings into a total.
- Reusable checks: `scripts/verify-ui-memory.mjs` and
  `scripts/verify-tracker-memory.mjs`. Both use synthetic API answers and an
  external Playwright installation; preserve personal browser tabs and data.

## Tool activity redesign on Linux — 2026-10-15

- Issue #2122, PR #2125, branch `feat/2122-tool-audit`, worktree
  `~/Desktop/personal/ccdeck-wt/tool-audit`, merged with
  development `87137340`.
- The owner asked for a much simpler, more useful page, allowing a full UI
  redo. The report was rebuilt: one summary sentence, up to three "Worth a look"
  findings, one tool list with four orders and search, a details panel, and the
  measurement caveats folded under "How this is counted". P95, custom dates, the
  four comparison charts, the operations table, help popovers and the glossary
  qualifications were removed. Collector, API and Settings behaviour unchanged.
- The shared `useHint` and `AnchoredPopover` options the old page added were
  reverted to development, since nothing uses them now.
- Contract: `docs/features/tool-audit.md`, `DESIGN.md` → Tool activity,
  `.impeccable/surfaces/tool-audit.md`. The nine iteration documents and the
  old Playwright QA scripts were deleted with the design they described.
- Preview used an isolated backend on 4555 with a seeded journal
  (`CCDECK_HOME` in the session scratchpad); the installed app on 4317 was untouched.

## Account Capacity reliability and UI skill integration — 2026-10-13

- Owner authorized merging the completed reliability audit and `product-ui-craft`
  skill into development. Integration checkout:
  `~/Desktop/ccdeck-capacity-integration`, branch
  `integrate/capacity-reliability`, based on development `a07b7202`.
- Subsequently synchronized development `f0641fcb`, including its shared
  quality-gate corrections and 3.41.0 version preparation. Delivery and final CI:
  https://github.com/BarganConstantin/ccdeck/pull/2124.
- Preview Vite port 5193; API forwarding remains on the existing 4388 backend.
  Browser verification intercepted account APIs and used only synthetic data.
- Typecheck/build, 1,205 tests in 94 files, Chromium capacity regressions and
  official skill validation passed on the integrated tree. A stale shared Radio
  selector inventory was updated without weakening contrast checks.
- Audit results and known live-provider/timezone limitations:
  `docs/features/account-capacity-reliability-audit.md`. Portable skill package:
  `.agents/skills/product-ui-craft/`; usage and validation report:
  `docs/features/product-ui-craft-skill.md`.
- The earlier audit preview on 5192 and skill checkout remain separate. Preserve
  unrelated Git View, Codex-account and other worktrees.

## Usage insights preview on Mac — 2026-10-13

- Issue #2121: quota history and session cached input reuse.
- Worktree: `~/Desktop/ccdeck-usage-insights`, branch
  `feat/2121-usage-insights`, based on development `a467d552`.
- Vite serves `http://127.0.0.1:4525/`, with `CCDECK_DEV_SERVER_PORT=4526`.
  The direct Node backend listens on 4526 with
  `CCDECK_HOME=/tmp/ccdeck-usage-insights-preview` and reports/install disabled.
- Preview quota history is actual observed Claude/Codex data, isolated from the
  installed app on 4317. Browser fixtures used for QA were not persisted.
- Usage history opens from the header chart icon; bars remain display-only.
  Header spend/minute and the Codex 7-day token/session summary were removed.
- Owner approved delivery to development on 2026-10-13. The feature is integrated
  with the current development baseline, including the account reset calendar.
  Details and verification: `docs/features/usage-insights.md`.

## Current Linux preview — 2026-10-12

- Primary checkout: `~/Desktop/personal/ccdeck`, on `development`.
- Published `main` and `development` are synchronized at 3.40.2.
- Country-flag fix preview: `~/Desktop/personal/ccdeck-wt/radio-svg-flags`,
  branch `fix/radio-svg-flags`, targeting `development` by PR.
- Vite runs at `http://localhost:5174/`, proxying this worktree's backend on 4318
  (`CCDECK_DEV_SERVER_PORT=4318`, `AGENT_DAG_PORT=4318`). Keep the installed
  desktop app on 4317 separate. Inspect processes before restarting anything.
- The paths and release state below describe earlier work on the Mac.

## Checkout and running app

- Original checkout: `~/Desktop/agents-deck`, with separate
  unfinished Git View work. Preserve that checkout and its changes.
- Current Radar worktree: `~/.cache/ccdeck-wt/radar-cross-platform`.
  Earlier UI worktree: `~/.cache/ccdeck-wt/finish-left-column`.
- Working branch: `feat/radar-cross-platform`. Under the earlier flow its
  commits were pushed straight to the old `development`; never push to
  `development` that way now. Integration follows
  [`release-workflow.md`](release-workflow.md). Other worktrees also exist, so
  inspect `git worktree list`.
- The owner's local app has been served at `http://127.0.0.1:4317` from the Radar
  worktree, using `~/.nvm/versions/node/v22.14.0/bin/node`.
  Inspect the actual listener and process before assuming this is still true.
- Launch the built UI with `node bin/agent-dag.js --port 4317 --no-open` from the
  intended checkout. Consult `--help` before changing server lifecycle behavior.
- `main` and `development` were synchronized for the published 3.39.1 release.
  Radar platform support and the Electron update button subsequently went to
  `development` only. Package version is still 3.39.1; these later changes need
  a future release to reach installed desktop apps.

## UI decisions

The owner wants a polished development-tool experience. Icon rails replace
awkward rotated labels; Accounts and Sessions should feel consistent. Keep
controls discoverable with labels/tooltips and keyboard access.

Themes are versioned JSON with generated CSS/catalog output. The existing set
includes Light, Dark, Rider Black, VS Code Black, Omarchy, Matrix, Black Contrast,
White Contrast and Catppuccin Mocha. Rider Black is the fresh-install preference;
Dark is the CSS fallback. Shared light-theme behavior follows `data-color-scheme`
rather than matching just one theme ID. The theme README owns the format and
generation instructions. A custom-theme importer/editor is a future possibility,
not an implemented feature.

UI organization (owner, 2026-10-23, after a user wrote the deck has a lot in
it but is not organized; branch `feature/ui-organization`):
- Both edge stripes follow one rule (`rail-items.tsx`): runs of doors that
  answer one question each, every run of two or more a named group, all 13
  doors kept in the owner's order. Radio is a dialog door now, with no blur.
- Usage and the machine panel float over the board, as #910 left them. A
  dock beside the right stripe was built (full-height columns, then cards in
  a lane) and the owner turned both down on 2026-10-24: they want the panels
  over the board, and asked instead that the reader can move each one by its
  header (`panel-place.ts`): the place is remembered per panel, a double
  click puts it back, and a phone does not move them. One put below the
  other shortens the upper one with a scroll, as the window's foot does. Do not dock them again
  without a new request.
- Every dialog is `--dialog-s` 560, `--dialog-m` 820 or `--dialog-l` 1120
  and has the one `.modal-head`. The integration trackers' full-page panel
  stays 90vw by the owner's own spec for it.

Quick open (owner, 2026-10-24, "like Raycast, pleasant, with animation,
comfortable"; branch `feature/quick-open`): ⌘K on a Mac, Ctrl+K elsewhere, and
Search first in the topbar's utility run and under the phone's More. Rules in
`quick-open.ts`, rows built from the presses the chrome already has in
`quick-open-items.tsx`, drawn by `components/QuickOpen.tsx`. It reaches single
settings through Settings' own search index and lands on the row
(`openSettings(section, landOn)`). Keep it built from the existing doors: a row
must never offer something the chrome does not.

T steps through every theme from inside any dialog too (owner, 2026-10-23):
only a field being typed in or a `<select>` keeps the letter, and every other
single-key shortcut stays blocked behind a dialog. One path answers it,
`keepsThemeKey` in `shortcuts.ts`; Settings has no T handler of its own.

The minimap drawing was reduced from 200 × 150 to 140 × 105 (about 30% smaller;
142 × 107 including borders). Character ledge travel must use the measured map
and sprite widths, not the previous 148px travel range. Walk planning, runtime
clamping and cleanup must agree. Intentional floor walks, falls and climbing
remain part of the animation; distinguish these from accidental floating beyond
the map's ledge. The regression test is `fm-ledge-bounds.test.ts`.

The bottom Fit all button (while auto-fit is off) and temporary Layout re-arranged / Undo notice
share a horizontal `.canvas-notices` row. Keep them side by side at narrow widths,
with readable controls, and use the whole row for character obstacle detection.

## Telemetry Radar product intent

The owner needs three understandable views, already represented by the modal:

1. Configuration: whether Claude telemetry is enabled, relevant settings / env
   values, and the actual configured collector destinations, with clear colors.
2. Monitor: traffic to those destinations, a readable message list, contents and
   full decoded JSON where capture supports it, like a focused packet inspector.
3. File: the rows and contents of a telemetry file.

Keep a session filter alongside an all-sessions view. Settings can apply to
multiple Claude processes; do not imply that each export belongs to one session
unless the observed data establishes that association. Explain unattributed
messages honestly.

The owner wants monitoring to remain active, and questioned an empty monitor
despite believing Claude sends telemetry. Treat this as a requirement to verify,
not proof of continuous capture. Configuration, observed connections and decoded
messages are different evidence. Check the live API/helper status and capture
coverage before reporting "not sending" or "working". Preserve Claude settings
during passive inspection. Avoid filling the modal with setup jargon; show a
clear next action when capture needs assistance.

## Radar UI finish handoff — 2026-10-09

- Finish-review disposition: ship after both scored fixes. Partial readiness uses
  amber, a listening count and per-address readiness; decoded type labels are
  neutral metadata. The code-led inspector stays within the existing theme system;
  backend and capture protocol are unchanged.
- Help is disclosed and settings evidence moved to Configuration. Monitor combines
  decoded exports and observations chronologically, with separate counts, pinned
  initial/explicit selection and Pause list arrivals. Filters reset inspection.
  `JsonInspector.tsx` uses lazy details branches, batches of 50 and a 200,000-character
  raw highlighting budget; raw JSON stays complete. `radar-monitor-state.ts` is
  the pure state helper. Radar geometry is scoped in `traffic-radar.css`.
- Supplied QA passed: 216 tests / 11 files, TypeScript and final build; Brave in
  White Contrast / Rider Black at 1280, 1235, 900, 390 and 320px covered monitoring,
  pause/selection, filters/sessions, JSONL, JSON tree/raw/copy, keyboard navigation,
  2,000 events rendered as 100 then 200, and destination/permission/error/read-retry
  states. Documentation pass inspected source and the five `radar-redesign-*.png`
  screenshots in `/private/tmp/ccdeck-rail-qa/`; it did not rerun runtime QA.
- Real local snapshot: one listening address `192.168.88.16:4317`, **0 decoded
  messages / 2 observations**. Genuine Claude JSON capture remains unverified;
  decoded browser fixtures are separate evidence. Recheck live status next session.
  See `DESIGN.md` and `.impeccable/surfaces/telemetry-radar.md` for the UI contract.

## Radar platform support and desktop updates

- `src/server/traffic-radar-platform.mjs` owns native inspection and capture-tool
  setup. macOS uses ps/lsof and route/tcpdump. Linux uses ps plus owned `/proc`
  sockets and tcpdump `any`, including loopback. Windows uses PowerShell native
  process/connection APIs and Wireshark dumpcap with Npcap. Windows cwd may be
  unknown; do not infer a workspace or session from an address.
- Capture now runs directly in ccdeck with one supervised child per destination,
  using binary pcap stdout (`-F pcap` for dumpcap). Failed children retry, with a
  fresh interface and decoder. `traffic-radar-monitor.mjs` owns this supervision
  and per-port preferences. App startup resumes the saved destinations. Tokens
  and packet contents are not saved.
  The older helper command remains for CLI smoke tests and compatibility.
- Monitoring is always on, with no switch, Start or Stop (owner, 2026-10-23,
  reversing v3.44.0's opt-in; `docs/features/radar-automatic-monitoring.md`).
  Capture privileges are granted once, on the person's press of **Allow
  capture…**, through the system's own password prompt
  (`traffic-radar-permission.mjs`): on macOS ccdeck's own ChmodBPF-style
  LaunchDaemon, on Linux `tcpdump` installed when missing and given
  capabilities for the user's own group. Never open that prompt by itself.
  Windows stays the person's own Npcap install: no drivers are installed
  automatically there. On 2026-10-09 the owner explicitly approved installing all
  dependencies on `rdp`. Wireshark 4.6.9 and Npcap 1.89 were installed from
  official, signed packages; the Npcap driver runs without a reboot. The free
  Npcap installer was completed through its GUI, not an OEM silent switch.
- `scripts/verify-radar-platform.mjs` is an OS smoke probe. `--live --managed` creates only
  synthetic loopback traffic and verifies real packet capture, decoded JSON and
  collector acceptance. It requires capture privileges and dev dependencies.
  The live Linux check passed in an isolated Docker container. The live Windows
  check passed on `rdp`, executing managed capture and capturing
  real Npcap loopback packets: decoded JSON matched the synthetic export, its
  session ID was recovered, and the collector response was `accepted`. This
  verifies the capture path; it does not prove Claude sent that test payload.
- Monitoring has no ten-minute expiry. It continues while ccdeck runs and resumes
  after a restart on the same port. Retention remains bounded to 2,000 exports /
  24 hours / 32 MiB encoded payloads. History is cleared by restart or Clear
  messages. The
  UI reports capacity evictions and renders history in batches of 100. Permission failures remain visible.
- On 2026-10-09 Wireshark's signed, notarized ChmodBPF package was installed on
  the owner's Mac through the system administrator prompt. This grants packet
  capture access; ccdeck itself remains unprivileged. Real managed capture and
  restart/Stop persistence were verified on macOS, Windows and Linux with synthetic
  OTLP traffic. Do not claim that a synthetic fixture came from Claude.
- What's new now has a Check for updates button inside Electron. It asks the
  existing updater through the authenticated tray stream; it does not use npm
  to update a bundled app. Modern desktop reports include `canCheck: true` so a
  request to an older desktop app is refused instead of claiming a check ran.
  The full click-to-native-check flow was verified in an isolated Electron app.

## Verification lessons

- A still screenshot missed the character's old movement bounds after shrinking
  the map. Exercise animation over time and inspect the sprite against the map.
- Validate both bottom notices while visible together, then test Undo and Resume.
  Manual zoom disables auto-fit only after the initial fit suppression window;
  wait for initial layout to settle before reproducing this state in browser QA.
- Node 22 passed the relevant tests. A streaming-test RangeError on Node 26 was
  reproduced on an unchanged baseline; use the verified runtime for comparison.
- Use current tool availability for browser QA. A previous in-app browser skill
  bootstrap failed because its service was absent; the owner explicitly
  authorized Brave / Chrome DevTools. Do not rely on temporary QA scripts or
  hardcoded browser page IDs surviving into another session.

Keep this handoff concise: update decisions and unresolved requirements, and use
source files and Git history for implementation details rather than recording
the entire conversation.

- Continuous-monitor QA also exercised the actual local daemon restart from Brave,
  real synthetic JSON and collector acceptance, modal close/reopen, and Stop in
  Rider Black / White Contrast at 1280, 390 and 320px. A pcap header alone is
  readiness, not traffic; verify the status again after the first real export.
- Restart QA exposed canvas measurement feedback. Keep Flow's previous sizes
  separate from DOM measurements in `use-node-measurements.ts`; compare each
  source with itself. Commit moving chrome measurements on the next frame in
  `SessionClusters.tsx`, rather than recursively updating layout state.

- The owner rejected the orbital empty-canvas illustration as overly decorative.
  Keep this surface minimal: a terminal outline without a tile, rings or glow. The owner later requested
  subtle motion: only its cursor blinks while connected and visible, with a
  steady cursor under reduced motion. Preserve readable text rather than lowering
  text opacity; the helper details and tour remain available.

## Radar flag controls — Linux handoff, 2026-10-12

- Radar implementation worktree: `~/Desktop/personal/ccdeck-wt/radar-setting-toggles`,
  branch `feat/radar-setting-toggles`. The separate `electron-polish` worktree
  remains on `codex/release-3.39.3-live`.
- Preview: `http://127.0.0.1:4329`, started with
  `CLAUDE_CONFIG_DIR=/tmp/ccdeck-radar-toggles-qa node scripts/preview-traffic-radar.mjs`.
  It uses disposable settings, not the owner's Claude configuration.
- Flags use the shared switch and press rules. The working control stays enabled
  and busy, sibling flags are disabled, and the handler rejects repeated presses.
  Unreadable sources are Unavailable; organization policy remains Managed.
  Unknown values offer explicit Enable/Disable actions.
- Configuration has one scroll area; navigation stays reachable at 320/390px.
  Saving updates the server cache and rejects older client polls, so an in-flight
  read cannot undo a confirmed save.
- The complete suite passed (1,036 files / 13,069 tests), typecheck and production
  build passed. A subsequently added BOM regression also passed. Chrome DevTools
  checked light/dark desktop and 320/390px layouts, saving, failure/retry, focus,
  duplicate presses, unknown values, policy rejection and file-view retention.
- The installed `~/Applications/ccdeck-linux-x86_64.AppImage`
  has not been replaced with this branch. These preview checks do not prove
  capture of a real external Claude telemetry stream.

## Radar Monitor simplification — 2026-10-12

The owner requested a simpler Monitor screen. With no history it now shows one
empty workspace, the destination and Start monitoring. The inspector appears
when retained activity exists; filters, Pause/Resume and Clear history sit in
a closed native Filters and history disclosure. Session filtering appears only
when sessions or captured exports make it relevant. Capture limits remain
available in the footer. Capture APIs and settings behavior are unchanged.

Validated by typecheck, production build and the full suite (1,036 files,
13,071 tests), plus Chrome DevTools at 1280px, 390px and 320px with light/dark
themes. Synthetic browser activity verified the populated inspector, disclosed
filters, Pause/Resume and clear confirmation. Preview remains port 4329 with
disposable settings; this does not establish real Claude traffic capture.

## Next-session starting point — 2026-10-12

The Radar flag controls and simplified Monitor are integrated into local
`development` in `~/Desktop/personal/ccdeck`.
Continue modal work from that checkout (or create a new branch/worktree from
`development`). The feature worktree remains available. Port 4329 now serves the
merged development checkout with the same disposable Radar settings. Rebuild `dist/web` in the checkout being served after
frontend edits. The installed AppImage has not been replaced.

Merge validation: all 1,050 test files / 13,158 tests passed, along with
typecheck and production build. Browser smoke checks on port 4329 confirmed
the merged v3.40.2 UI has the simplified Monitor and individual Configuration
switches. The only merge conflict was the switch-count regression test:
development removed the Music switch, so the combined source contains 17.

## Local v4 UI and terminal investigation — 2026-11-10

The owner requested the v4 preview and compact account/usage UI. The local
runtime worktree is `v4-runtime-20261110`, branch
`feature/v4-compact-account-cards`, based on `next/v4` at `843eb0768`.
It serves rebuilt `dist/web` on `http://127.0.0.1:4317/`; recheck the serving
process before restarting it. The desktop wrapper points to that worktree.
The package still reports 3.82.2; this preview is not a published v4 release.

Local UI commits through `364f690b0` compact account cards and disclosed
details, restore quota colors, simplify the Other accounts header, move
video help to header icons, and put the version at the bottom right.
`657277ae6` makes Check again use target lookup for a known live external
session before offering Reopen, and explains uncertain terminal identity.
The focused terminal/i18n suite passed 145 tests, with typecheck and build
passing. An isolated browser tab confirmed the displayed refusal copy.
No existing personal session was stopped or resumed during verification.

An active terminal in another app cannot be transferred by this change.
The installed terminal engine has not been replaced; do not claim this
preview resolves every unsupported external-session case. No new changes
from this work have been pushed, merged, tagged or published.

## Workspace and Chat review — 2026-11-17

The owner's current visual batch lives in worktree `ccdeck-v4-terminal-chat`,
branch `feature/v4-terminal-chat`, based on `next/v4` at `13d1d45c1`.
It is a local review branch; the owner requested visual confirmation before
integration into v4. No public push, pull request or merge is authorized by
the repeated requests to continue implementing.

The built preview is `http://127.0.0.1:4479/batch1-preview.html`, with six
synthetic sessions and disposable configuration. Its own backend was restarted
for the Chat review; recheck its PID and command before touching it. The runtime
on port 4317 and the owner's personal sessions were left alone. Preview launch
scripts live outside the checkout in a temporary directory. Rebuilding removes
the ignored preview HTML; regenerate it with that preview's make-review-page
script before opening its URL. Transcript mapping now initializes in the
isolated backend, rather than depending on the earlier separate seeder.

The batch adds compact project context, transparent provider avatars, rotating
Working indicators, structured Chat responses, native tool disclosures, copy,
reading-position retention and an explicit handoff to Term. Chat still reads
Claude only. This earlier revision's terminal handoff is superseded below.
Details and exact verification are in
`docs/research/herdr-batch1-verification.md`. The latest revision passed 438
focused tests, typecheck, build and isolated Chromium interaction/responsive QA.
Neither live agent typing nor an external telemetry stream was verified.

### Direct replies and visual polish, later on 2026-11-17

The owner rejected the handoff-only footer and requested a direct reply input,
then a calmer, more polished Workspace with several panes. The composer now
uses the existing writable terminal connection to paste and submit, remaining
in Chat. It preserves per-session drafts in stage memory and refuses stale
targets, read-only/disconnected states and pending confirmation requests.
Transport acceptance is not an agent acknowledgement; partial sends are never
retried automatically. No provider endpoint or new Chat provider was added.

The compact composer replaces the repeated labels/instructions of its first
variant. Tool groups no longer each wear a box. Pane titles and mode controls
follow reading-size settings. Under 400px, the existing More menu carries the
header actions with instance-specific IDs; it keeps one header row. The rail
keeps the full prompt accessible while drawing less duplicate context.

The same preview URL now opens Reply demo alongside synthetic sessions.
Reply demo is a local fixture process launched through the installed terminal
engine. It echoes input and writes a real fixture transcript; no AI process
or paid request runs. Its launcher and identity file live with the isolated
preview scripts. Check these current files/processes before restarting or
cleaning them up; do not use the older PID notes above.

Latest validation: 574 focused tests in 20 files, typecheck and build passed.
Chromium checked direct multiline Unicode input through the actual engine,
draft retention, IME, keyboard menus/focus and 1/2/4-pane light/dark layouts,
text enlargement, narrow component widths and the existing mobile route.
An agent AI session and external telemetry capture remain unverified.

### Provider accents and independent visual review, later on 2026-11-17

The owner requested orange Claude and blue-violet Codex marks, including in
headers and Chat. They now use light/dark provider tokens in the JSON theme
catalog; SVG masks remain unchanged. The visible keyboard hint is removed
(still accessible), and composer focus uses a single 1px edge without a halo.

Two independent Impeccable assessments found four P2 defects, now corrected:
waiting duration truncation (More threshold now 480px), lost project context
in urgent same-name rows, enabled Send contrast in Light, and fixed user-message
leading under Largest. Identical twin clocks yield to a distinct suffix;
the full start time remains in the tooltip. Final rendered marks passed all
12 themes (minimum 3.99:1); enabled Send minimum 5.21:1 after theme transitions
settled. Final focused validation: 157 tests across ten files, typecheck,
themes:check and build, plus isolated browser layouts, focus and header edges.

Four-pane preview: `http://127.0.0.1:4479/batch1-four-preview.html`.
The local backend and demo process remain isolated. Do not reuse dated PIDs.
No push, public PR, v4 merge or release has been performed. Owner visual
confirmation and integration validation remain outstanding; real-model and
external telemetry behavior are not certified by this UI review.

## Session controls and local shell — 2026-11-17

Branch `fix/v4-session-chrome` includes `next/v4` through `7324d79e`.
It keeps the owner’s one Done heading when integrating the upstream inbox
ordering; unread finished results still carry their marker.
It restores one Done group, follows native Codex titles without requiring a
rollout append, and makes UI renames update provider metadata before saving
the local display override. Clearing removes only the local override.
Codex renaming requires its existing local server; a refusal is reported
instead of silently saving a local-only name. Claude uses the documented
custom-title transcript operation, without typing into the active prompt.
An already-running Claude terminal may retain its old in-memory caption until
it rereads the session; persisted provider metadata is updated.

Terminal hints use the global bottom row when available and retain one local
row on phone layouts. Unrequested wheel-to-arrow translation on alternate
screens is blocked; alternate screens themselves have no local scrollback.
Native normal-buffer output retains the terminal's existing scrollback.
Scrollbars retain their drag target with a thinner painted thumb. Workspace
uses one divider stroke between the navigator and terminal.

Codex account selection is the default for new sessions; it is not proof that
an open native session has changed account. During a live change the panel
keeps polling and identifies the account still in use. Long-running tools can
delay the existing controlled handoff. Never bypass that guard to make the UI
claim an account change succeeded.

The local macOS shell was rebuilt from the same V4 source because the installed
older shell had neither the New session folder-picker bridge nor its IPC
handler. The app signature was verified with the same signing identity; the
provider engine package was not modified. Actual native folder selection is
not fully tested in automation (macOS Accessibility is disabled).

Verification: Node 22 typecheck and production build; focused title, rename,
account polling/handoff, terminal controls, rail and status-bar tests. Browser
checks used an isolated context with real xterm/React components at desktop,
390 and 320 px: one hint row, contextual typing hint and phone fallback.
Trusted Electron wheel events moved normal-buffer scrollback and produced no
input in the alternate screen. Temporary browser fixtures were removed.
Recheck current process IDs before replacing a runtime.


### Shared sidebar, session setup and native file drops

Sessions and Accounts now use the same persisted width and the same column
resize handle. The title has a full first row; provider, model and age sit
below it. The New session dialog uses project rows, agent choices and a
closed Session options disclosure with native model/permission selects.
Its placement follows content changes so expanded options and the primary
action remain reachable at narrow widths.

The terminal no longer reserves a second footer when its contextual hints
are in the global status bar. Initial palette colors accompany recovery
requests so native agents can draw their composer and warning colors
correctly from startup.

The desktop preload resolves only native File objects explicitly dropped
by the reader. The terminal pastes bounded, quoted absolute paths once,
without reading file contents, uploading files or submitting the command.
A browser without a native path bridge explains that limitation.

Verification on Node 22: 37 relevant test files / 1,050 tests, typecheck and
production build passed after integrating the latest upstream inbox changes.
The signed macOS wrapper was rebuilt; its signature was verified. In its
actual Electron renderer a disposable two-file drop (spaces and apostrophe
in filenames) produced one correctly quoted paste with no input submission.
Pointer dragging resized both sidebar panels and switching retained the
width. Real terminal geometry left only 2–9px below the last cell row, and
the desktop had one global status bar with no local duplicate. Earlier
isolated visual checks covered desktop, 390/320px and light/dark palettes.
The native folder bridge is present, but selecting a folder through the
system dialog is not fully automated. External foreground-session transfer
remains a separate engine capability; this UI validation does not prove it.


### Codex prompt bands after a theme change — 2026-11-17

The native Codex TUI caches its startup background and emits explicit RGB
fills for its composer and submitted prompts. Changing the deck palette
updates the terminal defaults but leaves those fills dark on light paper.
A disposable native 0.169.0 session reproduced the unchanged RGB band after
the tmux background changed.

Codex display output now maps dark/pale near-neutral RGB bands to the
existing theme-owned indexed band. This also lets already rendered messages
follow later theme changes. DIM is suppressed only while such a band is
active, restoring the requested intensity afterwards, because xterm halves
its contrast floor for dim text. Foreground colors, chromatic backgrounds
and other providers pass through. Stream boundaries, Unicode and OSC/DCS
strings are preserved, with bounded escape buffering and fresh state on a
reseed. Wire acknowledgements count original bytes, not adapted display
bytes. No provider restart or input is needed.

Regression checks exercise real controller seed/output paths, original-byte
acknowledgements and switching back to Claude. An isolated browser replayed
actual native output through xterm and changed light/dark themes without
rewriting the output; both the prompt and composer remained readable. This
is a display correction, not a change to provider authentication or handoff.


### Terminal surface polish and shared divider — 2026-11-17

The sidebar divider disappeared in split Workspace: the column border had
been disabled on the assumption that the stage supplied it, while split
stages also disable their own left border. The column now owns that single
stroke; the adjacent stage suppresses its border only while that column is
present on desktop. The phone drawer keeps its existing edge behavior.

The Codex band uses the quieter existing 7.5% control wash instead of the
stronger 13% band. This reduces the slab effect in light and dark palettes
while retaining readable prompt text and the pane header's focus indication.
References were Herdr's shipped terminal palette and Ghostty's documented
background/padding configuration; native terminal geometry is preserved.

### Live Board and main-conversation terminals — 2026-11-17

Board pause is withdrawn at the owner's request. The menu, command palette,
keyboard sheet and status hints offer no pause action, and Space has no
Board-wide binding. The production event gate rejects legacy pause requests,
so updates continue immediately. Native Space on cards, buttons and terminal
input keeps its existing behavior. Other tools' pause controls are unrelated.

Native terminals resolve Codex child threads through their parent chain to
its main conversation, using the same ancestry rule as canvas grouping.
Claude subagents continue to use their shared main session. Opening beside
or dropping a child reuses the parent's pane; the stage display also resolves
saved child IDs. Graph identities and tool attribution are retained.

Branch `fix/v4-session-chrome` integrates `next/v4` through `5b6e8ebe`.
Regressions reproduced child-ID terminal targets and an extra split before
these fixes. Node 22 validation passed 75 files / 2,056 tests, typecheck and
production build. Real-browser synthetic graph checks covered both providers,
nested children, pane reuse, uninterrupted events and the pause-free menu;
light/dark and 390/320px checks passed. This does not claim to add external
foreground terminal attachment support to the installed engine.

## Two ways to a device — 2026-12-01

Branch `feature/devices-ways` (worktree `~/.cache/ccdeck-wt/devices-ways`),
from `development` at #2850 (4.8.0). The owner asked for a terminal option
beside the deck-to-deck connection, and an Install button where ccdeck is
missing.

- The device body in the Devices dialog has two titled groups, each with one
  button: **Sessions** (through ccdeck there: Install, Start, Connect, Retry
  or New session) and **Terminal** (shown only when the engine says
  `shell: true`, `use-shell-available.ts`).
- Install (`POST /api/devices/install`) runs npm's global install over the
  device's SSH, never sudo, into `~/.local` when npm's own prefix is not
  writable, then starts it; Start (`POST /api/devices/start`) runs
  `ccdeck --no-open` there, which detaches itself. Both are presses only, one
  at a time per device (`link.busy`), never asked by a read. Failures are
  typed (`install_failed` npm_missing / node_too_old / no_permission /
  npm_failed / timeout, `start_failed`) and the store keeps the last one
  (`setUpFailed`) so the dialog words it even after a press in the list.
- The terminal is a local plain shell (`agent: "shell"`): the engine starts
  only shells and agents, so the page types the device's `ssh` line into it
  once its prompt goes quiet (`terminal-typed.ts`, `TYPE_QUIET_MS`), and the
  tab is named "SSH · device" from a per-browser map. The command comes from
  `POST /api/devices/terminal` (`terminalCommand` in `device-ssh.mjs`), with
  the deck's enrolled key when there is one.
- A device is saved once SSH reaches it, ccdeck or not; the list says
  "No ccdeck" or "ccdeck stopped" and offers Start on a stopped one.

QA: the isolated deck's `TMUX_TMPDIR` must be short (the scratchpad path is
too long for tmux's socket); a terminal opened there runs the real login
shell and the real `ssh`, so only names that resolve nowhere belong in QA
fixtures. Emulated viewports draw xterm's canvas small; check terminals
without emulation.

## Remote sessions in Workspace panes — 2026-12-01

Branch `feature/devices-remote-panes`, on top of #2856. A remote session's row
id (`remote:<device id>:<session id>`) is now an ordinary pane target: the
pane's open goes through `remote-terminal.ts` (`openAnywhere`), which asks
`POST /api/devices/workspace` for a ticket on the same terminal socket, so
tabs, splits, reconnects and restore are the pane's own. `terminal-api.ts`
keeps its single `./i18n` import (a test pins it), which is why the routing
sits a layer above it. `remote-panes.ts` names the pane from the devices
store and keeps provider and name per browser for a reload; `use-stage.ts`
counts remote ids as known so restore does not wait for the board. Chat is
not offered (a row id fails `TRANSCRIPT_SESSION_ID`). A new session on a
device still opens in `DeviceWorkspace`. The live remote stream was not
exercised in QA: the stand-in ssh refuses `workspace-ssh`.
