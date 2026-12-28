# ccdeck agent instructions

## Working context

ccdeck is a local dashboard for Claude Code and Codex sessions. The web UI uses
React, TypeScript and React Flow; the local server uses Node.js ES modules.
This repository is separate from VacationCRM / `vcrm-core`, even when the agent
starts its session there. Locate the ccdeck checkout before making changes.

Before changing anything, read
[`docs/release-workflow.md`](docs/release-workflow.md). It is the authoritative
workflow for branches, parallel agents, public pull requests, approvals and
releases, and it wins over any other instruction file that disagrees. When you
delegate work to another agent, pass its rules on in that agent's instructions.

For continuation of the owner's UI and telemetry work, read
[`docs/agent-context.md`](docs/agent-context.md). It records dated worktrees,
decisions and verification pitfalls; its older branch notes predate the current
release workflow. Recheck its dated runtime details before using them; update
it when those details change.

## Owner preferences and delivery

- Communicate in concise Romanian unless the owner switches language. Explain
  results plainly and keep progress updates useful.
- Work autonomously within the requested scope. Finish implementation, local
  execution and verification; a proposal alone does not complete a change.
- Make regular, focused commits on your own branch and worktree. Inspect branch,
  worktree and remote state first, and preserve unrelated work. Pushing,
  opening a pull request, merging, tagging and publishing follow the approvals
  in [`docs/release-workflow.md`](docs/release-workflow.md).
- Clean up after a merge without being asked. Once a branch's PR is merged,
  remove the worktree you made for it and delete the local branch. First
  confirm that the PR is merged and the worktree has nothing uncommitted or
  unpushed. Delete a branch on `origin` only with the owner's approval. Leave
  every other worktree and branch alone.
- The unfinished Git View and separate CLI work are protected from unrelated UI
  edits until the owner explicitly requests work on those features. New CLI
  work stays on its own `feature/cli-*` branch until the owner approves it
  (see the release workflow).
- Aim for the clarity and comfort of Rider / VS Code: compact icon rails with
  discoverable labels, readable contrast, consistent panel widths and spacing,
  clear statuses, and useful information rather than technical clutter.
- Rider Black is the default for a fresh installation. Preserve a user's valid
  stored theme choice. New palettes belong in the JSON theme catalog; consult
  [`src/web/themes/README.md`](src/web/themes/README.md) when editing themes.

## Jira

The maintainers track every change in Jira, in project **ccdeck (`CCD`)**. If you are not a maintainer you need no ticket: open the pull request, and a maintainer links it.

- Every change has a ticket under the epic that fits: CCD-1 Desktop app, CCD-2 Chat, CCD-3 Accounts, CCD-4 Engine, CCD-5 CLI and TUI, CCD-6 Local network, CCD-7 Site, CCD-8 API and admin, CCD-9 Releases and CI.
- When work on a ticket starts, it moves to In Progress, and it stays there while its pull request is open.
- When the pull request merges, the ticket gets a comment (what changed, the PR link, the merge commit and the release if there is one) and moves to Done. A ticket is never deleted: it is closed as Done with a comment.
- **Branch:** `feature/<last-name>/<KEY>` (`bugfix/` the same way), for example `feature/bargan/CCD-12`. Release, hotfix and sync branches keep the names that [`docs/release-workflow.md`](docs/release-workflow.md) gives them.
- **Pull request title:** `<type>(<scope>): <subject> (<KEY>)`, for example `fix(chat): keep the draft on reload (CCD-12)`.
- People and coding agents follow this alike.

## Verification and local running

Use `package.json` for build, typecheck and test commands, and `README.md` for
startup flags. In this environment Node 22 is the verified test runtime; a Node
26 streaming-test failure has previously reproduced on an unchanged baseline.
Investigate failures before attributing them to your change.

- Reproduce a reported bug before fixing it; add a regression test when the
  behavior warrants one. Run relevant tests, typecheck and build after editing.
- When fixing a bug on one supported OS, check the equivalent paths on macOS,
  Linux and Windows. Fix the same defect wherever it is confirmed. Test the
  affected paths on native systems when available, or use platform fixtures
  and the CI matrix. Report which platforms were verified and how.
- For visual or interaction changes, also run the app and inspect it in a real
  browser. Brave and Chrome DevTools MCP are authorized for this project. Test
  the affected interactions at desktop and narrow widths, including 390 and
  320px when layout changes, and check relevant light/dark themes.
- Test moving elements over time and after resizing, not just their initial
  position. Check control interactions and keyboard behavior as well as geometry.
- The locally served release UI comes from `dist/web`; rebuild and refresh the
  browser to test it. A frontend-only build does not require restarting the
  server. Confirm the serving process belongs to the intended worktree before
  stopping or replacing it. Use isolated browser contexts for QA and preserve
  the owner's personal tabs and preferences.
- Report exactly what was verified, any remaining limitation, the commit/push
  result and the local URL when relevant. Passing tests alone do not establish
  that an external telemetry stream is being captured.

## Heavy tests run in CI, not on the maintainer's PC

The maintainer's PC runs many agent sessions at once, and one heavy run there
slows all of them (the owner's rule of 2026-12-28).

- Heavy here: the whole Vitest suite (`npm test`, over 1,900 test files, many
  of which boot real decks), `npm run build` again and again, and the desktop
  builds. CI (`publish.yml`) runs them on Linux, macOS and Windows for every
  pull request, opened as `docs/release-workflow.md` allows. Read its result.
- Locally: `npm run typecheck`, one `npm run build` when you test the served
  UI, and only the test file that covers the change
  (`npx vitest run src/web/__tests__/<name>.test.ts`).
- If a heavy run here is really needed (CI cannot show the failure, or the
  owner asks): prefix it with `nice -n 10`, give Vitest at most 2 workers
  (`--maxWorkers=2`), run one heavy run at a time on the PC, and stop every
  deck, server and browser you started.

## Code navigation

- Canvas composition and controls: `src/web/components/BoardFlow.tsx`,
  `CanvasControls.tsx`, `src/web/styles/canvas.css`.
- Character / Claude FM: `ClaudeFm.tsx`, `FmSprite.tsx`,
  `src/web/use-fm-scene.ts`, `src/web/claude-fm.ts`.
- Side panels: `EdgeRails.tsx`, `AccountsPanel.tsx`, `SessionList.tsx`.
- Telemetry Radar: `TrafficRadar.tsx`, `TelemetryCapture.tsx`, `TelemetryFile.tsx`
  under `src/web/components/`; hooks and inspection logic under `src/web/`;
  `traffic-radar*.mjs` under `src/server/`.
- Themes: `src/web/themes/`, `src/web/theme.ts`, `scripts/theme-compiler.mjs`.
- Web and many server regression tests: `src/web/__tests__/`.

Paths without a directory above refer to `src/web/components/`. Inspect existing
code and nearby tests before extending a surface.

## Product release notes

When preparing release notes for ccdeck, write them as concise product communication for the person using the app.

- Start from the actual release diff, merged issues, and user-visible behavior. Ask: **what would a user notice?**
- Select only the meaningful changes. Do not turn the notes into a commit log, issue list, PR dump, or implementation summary.
- Say only what the person sees in the app. Usage reports, telemetry and environment variables are documented in README, not in release notes.
- Describe the result in user language: what is new, what got easier, what was fixed, or what changed in behavior.
- Keep the tone polished, calm, and direct. Prefer a few strong lines over a long exhaustive changelog.
- Mention implementation details only when a user needs them to understand a behavior change, migration, compatibility issue, or action they must take.
- Invisible refactors, internal cleanup, test changes, and fixes that only preserve expected behavior usually do not deserve a product note.
- Emoji are welcome when they help scanning, but keep them restrained and meaningful.

The precise in-app authoring contract lives in `release-notes.json`'s `//`
instructions. Use its optional release summary and explicit note priorities:
no more than three verified highlights, other improvements disclosed, and all
breaking changes, settings changes, safety/privacy impact and mandatory actions
visible. Keep titles specific and bodies to one or two useful sentences, retaining
compatibility conditions and opt-outs. Separate essential technical details into
always-visible `notice` text; the schema validates highlight length and metadata.
Optional semantic icons must match the change and use the native glyph family.
Use a short factual `noticeLabel` where useful (for example, Setup change).
Keep a highlight body to one useful sentence; secondary `details` can expand
below it. Consequential qualifications always belong in a visible `notice`.
Manual notes are a running-release digest, with Release history linking to the
full changelog. Upgrade notes retain all consequential changes in the actual range;
unclassified legacy notes remain visible. Historical notes remain intact.

For a release with no meaningful change the user would notice, use exactly
`🐛 Bug fixes and performance improvements.` as the annotated tag message and
the entire GitHub release body. Keep it to that one line, including after any
workflow-generated footer is added. In the app, use the `//nothing-to-say`
convention below so this version creates no new What's new dialog.

`release-notes.json` is the source of truth for release-note data, version handling, formatting constraints, and the `//nothing-to-say` convention. Follow its embedded authoring rules exactly when editing that file.

## Brand

Every logo and icon in this repo is a file copied unchanged from the ccdeck brand kit. `assets/brand/README.md` says which file serves which slot, how a new kit is copied in (`node assets/brand/kit.mjs <kit-dir>`) and what has to be regenerated afterwards; `assets/brand/kit.json` records the kit version and every copy. The name and the brand files are not under the AGPL: see LICENSING.md, "Name and logo".

- Never recreate the logo: no CSS, canvas, hand-written SVG, emoji or text redraw of it.
- No other gradients: the mark's own gradients live only inside the kit's artwork.
- One kit file per context; never shrink the app icon for the tray, and use the `*-small-optical` masters up to 32px.
- Status is an overlay on an unchanged mark, never a recolouring: the tab wears the kit's own state files.
- The name is `ccdeck`, lowercase, in text and alt text; never copy the kit's own text files.

**Brand (desktop):** the app icon and tray images come only from `desktop/brand/` — read `desktop/brand/README.md` (rules, which file serves which slot, how to take a new kit); never draw the mark in code, never use the app icon for the tray.
