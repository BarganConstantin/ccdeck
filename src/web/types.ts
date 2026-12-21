// Shared types between client modules.
import type { StopFacts } from "../server/stop-failure.mjs";
import type { InterruptFacts } from "../server/interrupt.mjs";

export type AgentState = "active" | "done" | "err";

/** Which CLI emitted the events for this agent. opencode and Copilot are
 *  heard through forwarded events only: no transcript, accounts or terminal of
 *  theirs (src/server/provider-ids.mjs). */
export type Provider = "claude" | "codex" | "opencode" | "copilot";

export interface ToolCall {
  id: string;                 // tool_use_id when available, else generated
  name: string;
  inputPreview: string;
  input?: unknown;            // full input (kept for modal)
  response?: unknown;         // full response (kept for modal)
  startedAt: number;
  endedAt?: number;
  ok?: boolean;
  errorPreview?: string;
  /** Owning agent id, so callers (modal) can navigate back to source. */
  agentId?: string;
  /** The subagent node id this call's OWN payload named (`${session}::${agent_id}`),
   *  when it named one. Absent means the payload named nobody, which is what the
   *  root's own calls look like.
   *
   *  Not the same question as `agentId`: with a Task in flight the reducer
   *  attributes an unattributed tool call to the deepest live subagent, because
   *  CC's tool hooks did not always carry an agent_id — a heuristic, and the
   *  right one for drawing the call on the canvas. #361's clear rule cannot use
   *  a heuristic: it decides whether a permission block survives, and it must
   *  read what the payload actually said, exactly as it does for the events that
   *  clear the block. */
  explicitSubagentId?: string;
  usage?: TokenUsage;
  /** Set once this call fell out of the reducer's blob window and its `input`
   *  / `response` were released to keep the tab's heap bounded. The previews
   *  survive; the modal tells the user the full payload is gone. */
  trimmed?: boolean;
  /** Set once a `PostToolUse` / `PostToolUseFailure` event has been applied to
   *  THIS call, which is a different fact from `endedAt != null` and is the only
   *  one that answers "may a new outcome still change this record?".
   *
   *  Two writers settle a call and only one of them saw evidence. A real outcome
   *  event reports what the tool did; `sweepStaleTools` stamps a verdict on a
   *  call whose session went quiet, and that verdict is a guess #436 explicitly
   *  allows a late outcome to overturn. `endedAt` cannot tell the two apart —
   *  both write it — and neither can "missing from `toolIndex`", because the
   *  sweep and the settle both delete the entry. So a second delivery of one
   *  outcome and a genuinely late first one arrive at the reducer looking
   *  identical, and `PostToolUse` used to be the one event whose handler did
   *  arithmetic: it added the call's usage to its owner, so telling them apart
   *  was the difference between a session's spend and twice a session's spend.
   *  #685 removed that addition — tokens now have a single writer that assigns
   *  — but the flag stays, because `endedAt`, `ok` and the un-reaping of a call
   *  the sweep gave up on still have to happen exactly once.
   *
   *  Only an outcome event sets this, so it is exactly that discriminator. It is
   *  the `ToolCall` counterpart of `reaped` on a root (#350) and it exists for
   *  the same reason that flag does: both record WHO settled the node rather
   *  than THAT it is settled, because only the "who" says whether later evidence
   *  is allowed to reopen it. */
  outcomeApplied?: boolean;
  /** Set when the deck KNOWINGLY discarded events while this call was in
   *  flight — today only a pause that overflowed its hold (#676) — so a
   *  missing outcome may be the deck's own doing rather than the session's.
   *
   *  It exists because `sweepStaleTools` asserts a cause, and the cause it
   *  asserts is only sound when nothing has gone missing on the deck's side of
   *  the wire: a Claude session emits `PostToolUse` for every call it
   *  completes, so ninety minutes of total silence really does mean the session
   *  died mid-call — unless the deck threw the answer away, which is not
   *  something the sweep can see from the graph. This flag is the only record
   *  that it happened, and the sweep reads it to choose between naming a cause
   *  and naming a gap.
   *
   *  Deliberately a superset of the calls actually harmed. At the moment a hole
   *  is applied the deck cannot know which of the events it dropped were
   *  outcomes, so every call open at that instant is flagged and the flag is
   *  cleared by the first real outcome that lands — which is most of them, on
   *  the next event. What survives to the sweep is exactly the set where the
   *  deck has no idea, and "no result reached the deck" is true of all of it. */
  outcomeGap?: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /** Claude-only: how `cacheCreateTokens` splits across cache TTLs, from
   *  `usage.cache_creation.{ephemeral_1h,ephemeral_5m}_input_tokens`. A
   *  1-hour write costs 2× base input against the 5-minute 1.25×, and CC
   *  writes 1-hour caches for most of its prefix, so the two are not
   *  interchangeable. Left undefined when the source carried no split
   *  (Codex, transcripts written before CC emitted one) — pricing.ts bills
   *  everything the split doesn't cover at the 5-minute rate. */
  cacheCreate1hTokens?: number;
  cacheCreate5mTokens?: number;
  /** Codex-only: reasoning_output_tokens from o-series / gpt-5 reasoning
   *  models. Carried separately so the UI can surface it without polluting
   *  Claude usage math (Claude doesn't emit this bucket). */
  reasoningOutputTokens?: number;
  /** The share of these tokens estimated at a speed other than
   *  standard, keyed by Claude usage.speed or recorded Codex settings. A subset of
   *  the counts above, never an addition to them, the way the TTL split is a
   *  subset of `cacheCreateTokens`. Present only on a per-model bucket whose
   *  transcript recorded such a speed; pricing.ts prices each share at its own
   *  speed's rates (#754). */
  bySpeed?: Record<string, TokenUsage>;
  /** Haiku 5.5 tokens from individual requests whose full prompt exceeded
   *  100K tokens. A subset of these totals, never the cumulative session size. */
  longContext?: TokenUsage;
}

export interface PromptEntry {
  at: number;
  text: string;
}

/** The call a permission prompt is most likely asking about.
 *
 *  READ THE WORD "LIKELY". `Notification` names no tool, so this is inferred
 *  from position in the stream by the same rule `subagentId` uses, and it is a
 *  guess for the same reasons — see that field. The difference is what a wrong
 *  guess COSTS. `subagentId` decides which later events may clear the block, so
 *  being wrong there shortens or lengthens an alarm the human can see is still
 *  standing. This is printed, so being wrong here shows somebody the name of a
 *  command their agent is not actually asking about, and they answer the prompt
 *  believing they know what it was.
 *
 *  That is why this one carries a window `subagentId` does not need
 *  (`BLOCK_GUESS_WINDOW_MS` in waiting-block.ts) and why every surface that
 *  renders it hedges the wording. When the window rejects the call the field is
 *  absent and the deck says only what CC said, which is the behaviour before this
 *  existed. */
export interface BlockedTool {
  /** The tool as CC named it — `Bash`, `Edit`, `WebFetch`. */
  name: string;
  /** The one-line preview the deck already keeps for the call, or "" when the
   *  call had no arguments worth showing. Never the full input: this is read in
   *  a sidebar row, a tooltip and an OS notification, none of which can hold a
   *  file's worth of JSON, and two of which are drawn by somebody else. */
  preview: string;
  /** The preview is a file's path (tool-input.ts salientField), kept whole:
   *  the session list's row shortens it to fit, the tooltip keeps it whole. */
  path?: true;
  /** An AskUserQuestion call that lets you pick more than one answer. */
  multi?: true;
}

/** Claude Code is blocked on a human, and which chore that is. `Notification`
 *  emits exactly two kinds and they are different jobs: `permission_prompt` is
 *  a decision you owe a session that is still mid-turn, `idle_prompt` is a turn
 *  that ended about a minute ago and is waiting for your next instruction. */
export interface WaitingBlock {
  /**
   * What kind of stop this is, and only two of the three are an alarm.
   *
   * `permission` — Claude Code is asking to run a tool and will not proceed.
   * `asked`      — the agent asked the human a QUESTION and stopped for the
   *                answer (`agent_needs_input`). Just as stuck as a permission
   *                prompt and, on a machine running `bypassPermissions`, the
   *                only kind that ever fires: measured on one real log, 1683
   *                events all in bypassPermissions, one permission prompt in
   *                the whole history against five of these. The deck used to
   *                drop them on the floor, which made the blocked chip, the
   *                notification and everything built on them dead code for that
   *                setup.
   * `idle`       — the input box has been empty for a minute. A turn that
   *                ended, not a session that is stuck, and deliberately not an
   *                alarm since #348.
   */
  kind: "permission" | "asked" | "idle";
  /** CC's own wording, shown verbatim — it is the only human sentence we get.
   *  The payload carries no tool_name and no tool_input, so this and the kind
   *  are the whole of what the deck honestly knows about the block ITSELF.
   *  `tool` below adds what the stream around it implies, marked as the guess
   *  it is; this field stays the only thing quoted without a hedge. */
  message: string;
  /** Which call the prompt is most likely about, when the stream implies one
   *  and the window accepts it. Absent on an idle block, which is nobody's tool
   *  call, and absent whenever the guess is not safe to print. */
  tool?: BlockedTool;
  /** When the block started, from the envelope's `receivedAt`. Never re-stamped
   *  by a duplicate delivery, or the "waiting 4m" readout on the card resets to
   *  zero every time a second deck's copy of the same notification lands. */
  since: number;
  /** Which SUBAGENT this permission prompt is about, as that agent's node id
   *  (`${session_id}::${agent_id}`), or absent when the root asked — which is
   *  also what an idle block always is, and what a prompt we could not attribute
   *  falls back to.
   *
   *  The payload names nobody: `Notification` carries no agent_id, no tool_name
   *  and no tool_use_id (see `message` above). What it does have is a position in
   *  the stream — CC runs the PreToolUse hook before it asks for permission, so
   *  the tool call that is about to block is the newest one still in flight on
   *  this session when the notification lands. That is the guess, and it is a
   *  guess; both ways of being wrong land on behaviour the deck already had
   *  before #361, never on something worse.
   *
   *  It exists because #361's rule — subagent-attributed traffic must not clear
   *  the block — otherwise leaves nothing to clear a prompt a SUBAGENT raised:
   *  the human answers, the subagent's own PostToolUse is the next thing that
   *  arrives, and it carries an agent_id. Naming the subagent lets exactly that
   *  event, and nothing its siblings do, take the block away. */
  subagentId?: string;
  /** Raised by a source that reports the answer itself: the deck's own Codex
   *  bridge, which sees the approval request and the response to it
   *  (src/server/codex-approval-signal.mjs), and arrives as a `Notification`
   *  carrying `waiting_held`. Such a block is exact, so the session's other
   *  traffic says nothing about it — a call line the rollout delivers a tick
   *  late, a parallel call finishing — and only the bridge's own
   *  `CodexApprovalState`, or the turn or session ending, takes it down
   *  (waiting-block.ts). Absent on every block a hook raised. */
  held?: true;
  /** Raised by the bridge saying a standing prompt again (`waiting_repeat`):
   *  one already announced, so the OS notifier stays quiet for it (notify.ts). */
  restated?: true;
}

export interface ContextBreakdown {
  msgsUser: number;
  msgsAssistant: number;
  toolUses: number;
  toolResults: number;
  systemReminders: number;
  /** Tokens loaded into the model on the most recent assistant turn —
   *  the actual current context size. Sum-across-calls double-counts the
   *  cached prefix every turn, so we read the LAST usage block instead.
   *
   *  Claude: the last usage block in the transcript, input + cache_read +
   *  cache_creation. Codex: `last_token_usage.total_tokens` off the newest
   *  `token_count` record, which is the CLI's own count rather than an
   *  estimate — see codexObjToPayload in src/server/codex-translate.mjs for
   *  why that field and not `input_tokens` beside it (#399). */
  currentContextTokens: number;
  /** Provider-reported Codex sample. An older record can have no timestamp. */
  codexSample?: { at?: number };
  /** The memory files this session loaded, nearest-first from cwd outwards.
   *
   *  BOTH ECOSYSTEMS, WHICH IS WHY IT IS NOT CALLED `claudeMdFiles` ANY MORE.
   *  It held CLAUDE.md paths and only ever could: the sole producer walked for
   *  CC's filenames, and the Codex path never reached it. Codex reads AGENTS.md
   *  and does not read CLAUDE.md at all — verified against every rollout under
   *  this machine's CODEX_HOME, where `AGENTS.md` appears on 9 lines across 5 of
   *  the 8 files and `CLAUDE.md` on none — so the field now carries whichever of
   *  the two the session's own CLI loads, and ContextModal titles the section
   *  from `provider` rather than asserting one name at both. */
  memoryFiles: Array<{ path: string; bytes: number }>;
  /** Claude Code's own breakdown of the window from the session's newest
   *  `/context`, as src/server/context-snapshot.mjs reads it off the
   *  transcript. Absent when the session never ran it; on a ContextObserved,
   *  absent means "nothing new" and null means a /clear or /compact dropped it. */
  snapshot?: ContextSnapshot | null;
}

/** One row of a /context list: what it is, and its tokens. */
export interface ContextSnapshotMore { count: number; tokens: number }

/** What `/context` said fills the window, in Claude Code's own words and
 *  numbers. Category names are Claude Code's ("Messages", "System tools",
 *  "MCP tools (deferred)"); free space and the compact buffer are kept apart
 *  from them. Each list is the one /context printed, ten rows and an "and N
 *  more" in `more` when it was bounded. */
export interface ContextSnapshot {
  /** When the transcript line was written, as an ISO time. */
  at: string;
  model: string;
  used: number;
  max: number;
  pct: number;
  /** /context said its token count is an estimate. */
  estimated: boolean;
  categories: Array<{ name: string; tokens: number; pct: number; deferred: boolean }>;
  free: number;
  buffer: { name: string; tokens: number } | null;
  mcpTools: Array<{ name: string; server: string; tokens: number }>;
  mcpServers: Array<{ server: string; tools: number; tokens: number }>;
  agents: Array<{ type: string; source: string; tokens: number }>;
  memory: Array<{ type: string; path: string; tokens: number }>;
  skills: Array<{ name: string; source: string; tokens: number }>;
  more: Partial<Record<"mcpTools" | "mcpServers" | "agents" | "memory" | "skills", ContextSnapshotMore>>;
}

/** How a background workflow ended: it finished, failed, or was stopped. */
export type BackgroundWorkflowEnd = "done" | "failed" | "stopped";

/** A dynamic workflow the session launched in the background. Claude Code
 *  hands the deck its existence, name and end, never its steps: `steps` is
 *  there for a provider that does, and nothing fills it today. */
export interface BackgroundWorkflow {
  /** Claude Code's task id for the run. */
  id: string;
  /** meta.name from the workflow script, when it was said. */
  name?: string;
  runId?: string;
  state: "running" | BackgroundWorkflowEnd;
  startedAt: number;
  endedAt?: number;
  steps?: { done: number; total: number };
}

export interface AgentNodeData {
  id: string;                 // session_id or `${session}::${parent_tool_use_id}`
  sessionId: string;          // root session id (same as id for root agents)
  label: string;              // human label (workspace basename, subagent_type, etc.)
  kind: "root" | "subagent";
  parentId?: string;
  /** Canvas grouping only; sessionId still owns tools, usage and lifecycle. */
  canvasSessionId?: string;
  state: AgentState;
  startedAt: number;
  endedAt?: number;
  tools: ToolCall[];
  /** WHEN THE MODEL LAST FINISHED A BLOCK OF ITS OWN OUTPUT.
   *
   *  The 16.5% of measured time the hooks cannot see: between a tool's result
   *  and the next tool's call, the model is reading, reasoning and writing, and
   *  every one of those minutes used to draw as an idle card. The server's
   *  transcript watch supplies this — see output-watch.mjs for why it is a
   *  stamp and a kind rather than a verdict.
   *
   *  This is the block's OWN timestamp, not when the deck heard about it, so a
   *  block read late is not reported as having just happened.
   *
   *  The KIND is deliberately not kept. It decides what reaches the chart —
   *  a `tool_use` block is the tool call, which the card already marks — and
   *  nothing else reads it, so storing it would be state with no reader. */
  lastOutputAt?: number;
  /** The stamps of the recent blocks, oldest first and bounded.
   *
   *  The activity spark counted tool calls alone, so a minute of thinking drew
   *  as a flat line — the chart said "nothing is happening" on a card where
   *  something was. This is the other half of what it counts. Bounded because
   *  the chart only ever looks at the last sixty seconds and a session can run
   *  for hours. */
  outputs?: number[];
  cwd?: string;
  cwdBasename?: string;
  firstPrompt?: string;
  /** Subagents only: the Task or Agent call that started this one, as the
   *  reducer paired it when the subagent announced itself, and the call's own
   *  `description` — "Find every public route" — which the card shows as what
   *  the subagent is for. Absent when no such call reached the deck; the card
   *  then says the kind and the folder. See subagent-lifecycle.ts. */
  spawnCall?: { id: string; description?: string };
  /** The session's name: the one Claude Code prints under its prompt, from
   *  the transcript's `agent-name` records — e.g. "account-management-oauth-flow"
   *  — else its `custom-title` records. Claude's own /rename writes both. The
   *  server picks (transcript-scan.mjs, claudeSessionName). Session root only, and Claude only:
   *  a Codex rollout carries no such record, so the field stays undefined there
   *  and the card renders exactly what it always did.
   *
   *  RARE. Present on 18 of the 7,743 transcripts under ~/.claude/projects on
   *  this machine — 0.2%, and 1.1% of the ones over 50 KB. Nothing may be built
   *  on it alone; see `sessionTitle` and session-display.ts.
   *
   *  It is a description, not an address. It is rewritten as the session moves
   *  and two sessions may well share one, which is why it is shown NEXT TO the
   *  session id rather than in place of it.
   *
   *  THE NAME DRAWN (internal #101): the provider's, `providerSessionName`,
   *  when there is one, else the reader's own from the deck, `deckName`. A
   *  rename in the deck goes to the provider first, so a tab reads what Claude
   *  prints. Every surface reads this field, so the list, the card, the header,
   *  the Inspector and quick open all say the same name. */
  sessionName?: string;
  /** The name the reader typed for this session in the deck — any provider,
   *  Codex included — kept by the deck (session-deck-names.mjs). Drawn only
   *  while the provider has no name of its own. */
  deckName?: string;
  /** The provider's own name for the session (/rename, `--name`, Claude
   *  Code's slug), as the transcript last said it: what `sessionName` reads
   *  whenever there is one. */
  providerSessionName?: string;
  /** The session's `ai-title` — a sentence, e.g. "Inspect repository to
   *  understand current state".
   *
   *  The COMMON one, by a factor of seventeen: 318 of those 7,743 transcripts
   *  carry it and 25.3% of the ones over 50 KB do, and not one transcript here
   *  has a `sessionName` without also having this. So it is what the card and
   *  the cluster header actually draw most of the time — `sessionName ?? this`,
   *  decided in session-display.ts — rather than tooltip-only as #520 had it.
   *
   *  Often EQUAL to `sessionName` rather than a longer form of it. CC overwrites
   *  the title with the slug once a session has a name — measured at 353 of 685
   *  records in one transcript here, and across the whole sweep every one of the
   *  18 named sessions ends up with the two byte-identical — so the reducer
   *  drops this one when they match, or the tooltip just repeats the card. */
  sessionTitle?: string;
  /** Claude Code's recap: the "※ recap:" line it writes into the transcript
   *  once a finished turn has sat for three minutes with the terminal out of
   *  focus. Root only — the newest one no later turn has retired yet, as the
   *  server last read it. Whether it still describes the session is a question
   *  for session-recap.ts, which every surface that draws it asks. */
  recap?: SessionRecap;
  /** The task list this agent keeps for itself, as its own calls last left it
   *  (#2157) — TodoWrite's and update_plan's on the agent that made them, the
   *  Task tools' on the session's root, whose list its subagents share. Absent
   *  until the agent writes one. Held apart from `tools`, whose inputs are
   *  released after a window of calls: a plan written in the first minute is
   *  still the plan an hour later. See agent-plan.ts. */
  plan?: AgentPlan;
  /** What the session's newest reply says it is doing, as the server's
   *  transcript watch last read it. Root only, Claude only. Whether it still
   *  describes the session is session-status.ts's question. */
  activity?: SessionActivity;
  /** Claude Code's own line for this session when it is a background job.
   *  Root only; absent on every interactive session. */
  job?: BackgroundJob;
  /** Dynamic workflows this session launched in the background, oldest first
   *  (background-work.ts). Root only; absent when it never launched one. */
  workflows?: BackgroundWorkflow[];
  /** How background tasks the session was told about ended, by task id: the
   *  half of a workflow's life that arrived before its launch did. Root only. */
  taskEnds?: Record<string, { state: BackgroundWorkflowEnd; at: number }>;
  prompts: PromptEntry[];
  toolCount: number;
  /** How many of the calls `toolCount` counts failed, over the same lifetime
   *  rather than over the window `tools` keeps (#1809) — a long session's early
   *  failures slide out of that window long before the session is recapped.
   *  Kept by tool-calls.ts wherever a call's `ok` changes. Absent is none. */
  toolErrorCount?: number;
  /** The calls `toolCount` counts, by tool name, for the same reason (#1809).
   *  One entry per tool this agent has used, however many calls, so it grows
   *  with the tool vocabulary and not with the session. A Map because the keys
   *  are whatever the payload named. Absent is none. */
  toolCountByName?: Map<string, number>;
  /** Root nodes only. True when this session's node was created by something
   *  other than a `SessionStart` — the deck is drawing a session it joined
   *  after the beginning, so the start time, prompt history and early tool
   *  calls this card shows are incomplete rather than empty. Set at creation
   *  in `resolveOwner`, cleared only by a `SessionStart`, and drawn as the
   *  dashed border and `?` chip on the card.
   *
   *  Subagents never carry it: only `SubagentStart` creates one, so a subagent
   *  node exists precisely when its beginning WAS observed. */
  synthetic?: boolean;
  /** Restored from an unfinished log turn; cleared when live traffic arrives. */
  restoredFromLog?: boolean;
  /** Real session traffic, excluding startup snapshots and transcript scans. */
  recoveryLiveAt?: number;
  /** Number of direct subagents spawned by this agent. */
  childCount: number;
  usage: TokenUsage;
  /** The same tokens, split by the model that produced them (#686).
   *
   *  `usage` above is a cumulative total for the whole transcript and `model`
   *  below is the LAST model observed, so multiplying one by the other prices
   *  a session's entire history at whichever model happened to write its final
   *  line. That is not a rounding error: a mostly-Opus session that ends on
   *  Sonnet reads 60% under, and its mirror reads 150% over, with the sign of
   *  the mistake decided by the last line of the file.
   *
   *  Present on the session ROOT, from the transcript scan that carries the
   *  totals; absent on subagents, on Codex sessions (the rollout reports one
   *  running total and no per-model split), and on any session whose server is
   *  older than this field. Everything that needs dollars goes through
   *  `usage-models.ts` rather than reading this directly, so all three of those
   *  cases land on the single-model arithmetic the deck has always done.
   *
   *  The buckets do NOT have to sum to `usage` — usage added by a path the scan
   *  does not see (a `Task` result's tokens folded into its owner) lands in the
   *  flat total alone. `usageByModelEntries` prices that remainder at `model`,
   *  so no token is ever counted twice and none loses its dollars. */
  usageByModel?: Record<string, TokenUsage>;
  /** Model id observed in this agent's hook payloads. Claude: e.g.
   *  "claude-opus-4-7-20250101". Codex: e.g. "gpt-5.3-codex". Surfaces on
   *  the card as a short label ("Opus 4.7", "GPT-5.3").
   *
   *  The model this agent is on NOW, not the model its history was spent on —
   *  see `usageByModel` above for why the two are different questions and why
   *  no cost surface may answer the second with this. */
  model?: string;
  /** The reasoning effort this agent runs at now — "xhigh", "medium" — as the
   *  session itself reported it (#2155): Claude Code's `effort.level` on its
   *  tool-call hooks, Codex's `turn_context`. Absent when nothing said it,
   *  never filled in from a setting or a model's default. Shown after the
   *  model in its chip. */
  effort?: string;
  /** Which CLI ecosystem this agent belongs to. Set from the hook payload's
   *  `provider` field on first event; defaults to "claude" for back-compat
   *  with replay events written before multi-provider support, and for a
   *  provider name this build does not know. */
  provider?: Provider;
  /** The context window the CLI itself reports, which takes precedence over the
   *  static table in context-window.ts when present.
   *
   *  NOT from `session_meta`, as this said until #399 went looking: that record
   *  does carry a `context_window` key, but it holds `{ window_id }` — the id of
   *  the terminal window — and no token count at all. The number comes from
   *  `event_msg/task_started` and from every `event_msg/token_count`, which is
   *  why a session now has it from its first usage record rather than from its
   *  next turn.
   *
   *  It is a property of the model and does not move: 258,400 on all 236
   *  records that carry it across the rollouts sampled here, two CLI versions
   *  and two models, changing mid-session in none of them. "Live" means the CLI
   *  said it rather than the deck guessed it — and the guess for the same model
   *  is 1,050,000, so the difference is the whole readout. */
  contextWindow?: number;
  /** Codex-only: `approval_policy` off the newest `turn_context` in the rollout
   *  — "never", "on-request", "on-failure", "untrusted". Only the root carries
   *  it, because it is a property of the session and not of any one agent.
   *
   *  It exists because it is the only recorded fact that says whether this
   *  session can stop and ask a human AT ALL, and the deck has no other way to
   *  know: Codex emits no notification and writes no approval record, so
   *  `waiting` below stays null for every Codex session the deck's own bridge
   *  does not relay (`approvalsRelayed`), and every alarm surface is blind to
   *  it. This does not make the block visible — nothing in the rollout can —
   *  it makes the BLINDNESS visible, on the sessions where it can cost
   *  something. codex-approval.ts holds the rule
   *  and the reason it is never fed into `isAlarming`. */
  approvalPolicy?: string;
  /** Codex-only: the deck's own Codex bridge relays this session, so its
   *  approval prompts DO reach `waiting` above (codex-approval-signal.mjs) and
   *  the card's "approvals not visible" caveat would be false. Set by the
   *  bridge's events and cleared once no live wrapper names the session;
   *  absent everywhere else. */
  approvalsRelayed?: boolean;
  /** Set to the timestamp at which this agent should disappear (e.g. a new
   *  turn has started and this subagent already finished). UI plays an exit
   *  animation, then drops it from the canvas. */
  exitAt?: number;
  /** Set while Claude Code is blocked on a human. Rides ALONGSIDE `state`
   *  rather than being a fourth AgentState, because waiting is orthogonal to
   *  running and folding it in would destroy information in both directions: a
   *  permission prompt arrives mid-turn and the session is still active, an
   *  idle prompt arrives after Stop and the session is still done. Null (or
   *  absent) whenever the session is not blocked. Only the root agent carries
   *  it — `Notification` has no parent_tool_use_id to attribute to a subagent,
   *  and the block is on the session as a whole. Always null for Codex, which
   *  reconstructs its stream from rollout files and emits no notification at
   *  all; absence of the signal there is not evidence of no block. */
  waiting?: WaitingBlock | null;
  /** Why the root's newest turn stopped, when Claude Code ended it on an API
   *  error — its `StopFailure`, which runs INSTEAD of `Stop` — rather than on
   *  a finished reply: an expired login, a usage limit, or any other error
   *  (src/server/stop-failure.mjs). Beside `state` for the reason `waiting` is:
   *  the turn is over, so the card is `done`, and this is what that `done`
   *  does not say. Null or absent once the session does anything again — its
   *  next prompt, a tool call of the root's own, a `Stop`, a new start — and
   *  never cleared by a subagent's traffic: a background Task working on does
   *  not run the turn that failed again. Root only. */
  stopFailure?: StopFacts | null;
  /** That the root's newest turn was cut short — Claude Code's `Interrupt`
   *  (src/server/interrupt.mjs), which runs INSTEAD of `Stop` — rather than
   *  finished. The turn is over, so the card is `done` and sorts with the
   *  finished ones; this is what that `done` does not say. It is NOT a finished
   *  turn: nothing is told about it (notify-finished.ts). Null or absent once
   *  the session does anything again — its next prompt, a tool call of the
   *  root's own, a `Stop`, a new start — and never cleared by a subagent's
   *  traffic. Root only. */
  interrupted?: InterruptFacts | null;
  /** The key of the Command Panel launch on this tab that started this
   *  session, kept for its life (panel-launch.ts). Root only. A session the
   *  reader started from the panel is never the do-nothing ghost the board
   *  hides while it runs (visibility.ts), and on Windows the stage says one
   *  it cannot reach is the deck's own launch (stage-board.ts). */
  panelLaunch?: string;
  /** When this session was last heard from: the newest `receivedAt` of any
   *  event carrying its session id, whichever agent that event was attributed
   *  to. Only the root carries it, for the same reason only the root carries
   *  `waiting` — a subagent's tool call is still the session moving, and being
   *  stale is a property of the session as a whole.
   *
   *  Nothing else on this type answers the question. `startedAt` never advances
   *  after the first event, `endedAt` is set only by a Stop the dead session
   *  never sent, and the `lastActivity` SessionList derives from
   *  `endedAt ?? startedAt` therefore stands still for the entire life of a
   *  RUNNING session — which is precisely the window `sweepStaleSessions` has
   *  to measure. */
  lastEventAt?: number;
  /** Set when `sweepStaleSessions` settled this root, rather than a `Stop` or a
   *  `SessionEnd` doing it honestly. The flag is what lets a late event undo the
   *  guess: a session reaped after 90 minutes of silence and then heard from
   *  again was alive the whole time, and goes straight back to `active`. Without
   *  it there is no way to tell a reaped root from a genuinely finished one, and
   *  a transcript scan landing after a real `Stop` would un-finish the session. */
  reaped?: boolean;
  /** When the SESSION ended, as opposed to when its last TURN did. Only the
   *  root carries it, and only a real ending writes it: `SessionEnd`, or
   *  `sweepStaleSessions` giving up on a session nothing has been heard from
   *  for `STALE_SESSION_MS`.
   *
   *  It exists because `endedAt` cannot answer that question and was being
   *  asked to (#445). Both providers end a TURN with `Stop` — Claude's Stop hook
   *  fires when the main agent finishes responding, and the Codex watcher maps
   *  `task_complete` / `turn_aborted` onto the same name, deliberately and per
   *  turn (#395) — so `endedAt` on a root means "the last turn finished", which
   *  is true of an idle terminal the user is still sitting in front of and about
   *  to type into. `pruneDoneSessions` read it as "this session is over" and
   *  evicted the terminal two minutes into thinking time; the next prompt then
   *  rebuilt it as a brand-new node with no prompt history, no tool history, no
   *  `firstPrompt`, no model, and `startedAt` reset to now. On this machine's
   *  logs (20,864 envelopes, 22 sessions), 223 of 250 `Stop`s were followed by
   *  another turn on the same session and only 89 of those came back inside the
   *  two-minute grace — so for 60% of turn boundaries the deck was holding a
   *  still-open terminal in the eviction queue.
   *
   *  `reaped` is the neighbouring flag and answers a different question: it says
   *  the ENDING was a guess, so a late event can undo it. This one says the
   *  ending was of the session rather than of a turn, so the pruner can prefer a
   *  session that is genuinely over to one that is merely between turns. A
   *  reaped session sets both — the sweep's whole judgement is that the session
   *  is gone — and the un-reap clears both, because an ending that has been
   *  withdrawn was not an ending.
   *
   *  Absence means "not known to be closed", never "still open": a killed CLI
   *  sends no `SessionEnd` and Codex has no such record at all, which is the
   *  same reason the server refuses to use it as a cache-eviction signal. That
   *  is why it only ever ranks the eviction order and never gates it — the cap
   *  still holds exactly, so a board of nothing but idle sessions still settles
   *  at `cap` with the oldest going first.
   *
   *  Nothing on screen reads it. `state`, `endedAt` and `waiting` are untouched
   *  by it, so the card, the session list, `runningSessionCount` and the favicon
   *  show exactly what they showed before. */
  closedAt?: number;
  /** Claude-only: when this session ended on a `/clear`, a `/resume` or a
   *  `/branch` (its `SessionEnd` said `reason: "clear"` or `"resume"`), until
   *  it begins again. Claude Code goes on in the same terminal under another
   *  id, which `clearBeganAt` marks; the pane follows from one to the other
   *  (cleared-session.ts). */
  clearedAt?: number;
  /** Claude-only: when this session began on a `/clear`, a `/resume` or a
   *  `/branch` (its `SessionStart` said `source: "clear"`, `"resume"` or
   *  `"fork"`). */
  clearBeganAt?: number;
  /** Claude-only: how many live Claude Code processes hold this session, when
   *  two or more do (SessionHolders). They all write one conversation. */
  sharedBy?: number;
  /** Claude-only: the `prompt_id` of the hook that left this session, and of
   *  the one that began it: the two ends of one /resume or /branch carry the
   *  same one, which pairs them exactly. */
  leftOnPrompt?: string;
  beganOnPrompt?: string;
  /** When the newest turn-ending event this root has accepted said the turn
   *  ended — `Stop` or `SessionEnd`, whichever landed last — and the ONE field
   *  here that the next turn does not clear.
   *
   *  `endedAt` cannot answer "have I already been told this turn ended", because
   *  `UserPromptSubmit` wipes it the moment the next turn opens, which is
   *  exactly the window in which a re-delivered `Stop` does its damage (#1022):
   *  the second copy lands mid-turn-two, settles the live tool call as failed,
   *  flips the card to `done` and drops the attribution stack, and the deck has
   *  nothing left to recognise it by. This survives that wipe and is read for
   *  that one comparison only.
   *
   *  Never rendered, never ranked on, never cleared. It is a re-delivery
   *  fingerprint, the root's counterpart of `outcomeApplied` on a `ToolCall` —
   *  a record of WHO settled the node rather than THAT it is settled. */
  lastTurnEndAt?: number;
  /** Set on a root once a subagent of its session has named itself on its own
   *  traffic — an `agent_id` on a call, never on the `SubagentStart` or
   *  `SubagentStop`, which carry one on every version. From then on an event
   *  that names nobody is the root's, and `resolveOwner` stops reading the
   *  attribution stack for this session.
   *
   *  The stack rule was written for Claude Code versions whose subagent calls
   *  carried no agent_id, and for those it is still the only evidence there is.
   *  Current versions put one on every call a subagent makes and none on the
   *  main thread's, so with a background Task running beside the root the rule
   *  handed the root's own Read, Edit and Bash to the subagent: drawn and
   *  counted on its card, and still in flight there after it had finished.
   *  Learned per session rather than assumed, so a session on an older version
   *  keeps the rule it needs. Never rendered. */
  keyedSubagents?: boolean;
  /** Server-derived breakdown of what's in the context window. Only the root
   *  agent carries this — subagent context isn't separately observable.
   *
   *  How much of it is filled in depends on the provider, and the modal says so
   *  rather than printing the gaps as zeroes. Claude: an approximation, from a
   *  regex scan of the transcript JSONL plus a cwd walk for CLAUDE.md. Codex:
   *  `currentContextTokens` is the CLI's own figure and exact, `memoryFiles`
   *  comes from a cwd walk for AGENTS.md, and the five composition counts are
   *  not populated at all — the rollout watcher skips a pre-existing session's
   *  history, so counting from the moment the deck attached would be five
   *  confident numbers that are all short (#399). */
  context?: ContextBreakdown;
}

/** Where one step of an agent's plan stands — the three states both CLIs use. */
export type PlanStatus = "pending" | "in_progress" | "completed";

/** One step of an agent's plan, in the agent's own words. */
export interface PlanItem {
  /** The Task tools' id, which TaskUpdate addresses; absent for TodoWrite and
   *  update_plan, which rewrite the whole list every time. */
  id?: string;
  text: string;
  status: PlanStatus;
  /** How the agent words the step while doing it ("Writing the migration"),
   *  when it gave one. */
  active?: string;
}

/** An agent's plan, as its newest call left it. */
export interface AgentPlan {
  items: PlanItem[];
  /** When the call that last changed it was received. */
  at: number;
  /** Codex's `explanation` for its newest update, when it gave one. */
  note?: string;
}

/** Claude Code's recap of a session — the "※ recap:" line, as a card can show
 *  it (the terminal's "(disable recaps in /config)" taken off) — and when
 *  Claude Code wrote it. See src/server/session-recap.mjs. */
export interface SessionRecap {
  text: string;
  /** The transcript line's own timestamp, epoch ms. */
  at: number;
}

/** What a session's newest reply says it is doing — the sentence the model
 *  wrote, or the description on the call it made — and when that reply was
 *  written. The rule is Claude Code's agent view's, with no model call; see
 *  src/server/session-activity.mjs. */
export interface SessionActivity {
  text: string;
  /** "said" when the model wrote it as text, "tool" when it came off a call. */
  source: "said" | "tool";
  /** The transcript line's own timestamp, epoch ms. */
  at: number;
}

/** A background session's line as Claude Code's agent view shows it, read off
 *  `<config dir>/jobs/<id>/state.json` — Claude Code's classifier wrote every
 *  word of it. See src/server/claude-jobs.mjs, and session-status.ts for which
 *  of these a surface draws. */
export interface BackgroundJob {
  /** The job's short id, the folder name and what `claude agents` prints. */
  id: string;
  state: "working" | "blocked" | "done" | "failed" | "stopped";
  /** The one-line summary: what it is doing, or why it stopped. */
  detail: string;
  /** Blocked only: the question it is stuck on. */
  needs?: string;
  /** Blocked only: the reply Claude Code would suggest typing. */
  suggestedReply?: string;
  /** The headline of what a finished job did. */
  result?: string;
  /** When Claude Code last wrote the file, epoch ms; 0 when it did not say. */
  updatedAt: number;
}

export interface HookEnvelope {
  seq: number;
  receivedAt: number;
  source: string;
  /**
   * NULLABLE, because the server has a path whose entire purpose is to send
   * null here.
   *
   * A payload it cannot serialize — a 5,000-deep body was the observed case
   * (#1009) — is contained as `{"payload":null,"unserializable":true}` rather
   * than dropped, so the seq is still spent and no resuming client is left with
   * a hole it cannot ask about. `envelopeJson` repeats it on the
   * `GET /api/events` and SSE-replay paths.
   *
   * This was declared required and non-nullable, and the client's entry is a
   * declared-type assertion on `JSON.parse` — the same hole as an `as`. Nobody
   * was caught by it because three separate authors had already written around
   * it: `reducer.ts`'s `const p = env.payload ?? {}`, `settlesInFlightCall`'s
   * `env?.payload`, and `chimeFor` in sound.ts, which gave up on this interface
   * and declared its own nullable shape. Those guards now typecheck as the
   * guards they are, and the next person to write `env.payload.session_id` is
   * told at compile time instead of throwing into the `catch { }` that swallows
   * it and loses the event silently.
   */
  payload: HookPayload | null;
  /** Set beside a null payload: the event happened, and what it carried could
   *  not be represented. See `payload`. */
  unserializable?: boolean;
  /** Server stamps `true` on events re-sent during the SSE-connect ring-
   *  buffer drain. App.tsx's SSE handler is what reads it, for two things:
   *  the coalescer holds a replay to one render at `replay-end`, and
   *  `chimeFor` stays quiet for it, so a reconnect does not play every Stop in
   *  the ring.
   *
   *  The reducer does NOT read it. `applyEvent` never branches on replay: its
   *  turn cleanup keys on event time, which comes out right for live and
   *  replayed events alike (see `applyUserPromptSubmit` in
   *  session-lifecycle.ts). A `replay` branch there would bring back the
   *  flash-then-vanish that approach fixed. */
  replay?: boolean;
  /** Identifies the server process that assigned `seq`. The counter restarts
   *  at 1 on every boot, so a changed epoch means "the numbering restarted,
   *  don't compare this seq with the previous one". Absent on older servers. */
  epoch?: string;
}

/** Loose shape — different hook events deliver different keys. Claude Code
 *  and Codex CLI share most fields (session_id, cwd, hook_event_name,
 *  tool_name, model). Codex adds turn_id / permission_mode; Claude adds
 *  transcript_path / agent_id. */
export interface HookPayload {
  hook_event_name?: string;
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: any;
  tool_response?: any;
  tool_use_id?: string;
  /** Real CC SubagentStart/Stop payloads. */
  agent_id?: string;
  agent_type?: string;
  parent_session_id?: string;
  agent_nickname?: string | null;
  agent_role?: string | null;
  /** Synthetic / older alias used by some test fixtures. */
  parent_tool_use_id?: string;
  subagent_type?: string;
  message?: string;
  /** Claude-only, on `StopFailure`: Claude Code's value for the error that
   *  ended the turn (`authentication_failed`, `rate_limit`, …), the details it
   *  had, and the error line the terminal printed. Read through
   *  src/server/stop-failure.mjs, never directly. */
  error?: string;
  /** Claude-only, on `PostToolUseFailure`: the failure reached Claude Code as an
   *  abort (an interrupt) rather than as an error the tool reported. */
  is_interrupt?: boolean;
  /** Claude-only, on `Interrupt`: where the request came from (`source` and
   *  `reason` say who and why). Read through src/server/interrupt.mjs. */
  via?: string;
  error_details?: string;
  last_assistant_message?: string;
  /** Claude-only, on `Notification`: which of the two blocks this is —
   *  "permission_prompt" or "idle_prompt". `message` beside it is the sentence
   *  CC would have printed in the terminal. */
  notification_type?: string;
  /** Claude-only, on `SessionStart`: how it began ("startup", "resume",
   *  "clear", "compact"). */
  /** The prompt a hook ran under (Claude Code 2.1.336 and later): the
   *  `SessionEnd` and `SessionStart` of one /resume or /branch carry the same
   *  one. */
  prompt_id?: string;
  /** On the synthetic `SessionHolders`: how many live Claude Code processes
   *  hold the session (session-holders.mjs). */
  holders?: number;
  source?: string;
  /** Claude-only, on `SessionEnd`: why it ended ("clear", "logout",
   *  "prompt_input_exit", "other"…). */
  reason?: string;
  prompt?: string;
  /** Stamped by hook.js when forwarding. Lets the reducer branch without
   *  re-sniffing payload shape. */
  provider?: Provider;
  /** Claude-only, on the synthetic `SessionNamed`: the session's `agent-name`
   *  and `ai-title` as the transcript cursor last folded them. Either may be
   *  null on a session that has one record but not the other; an absent field
   *  means the scan has nothing to say, never that the name was cleared. */
  sessionName?: string | null;
  sessionTitle?: string | null;
  /** On `SessionNamed`, any provider: the name the reader typed in the deck,
   *  or null once they cleared it (internal #101). Absent says nothing, so the
   *  transcript's own naming never clears or replaces it. */
  deckName?: string | null;
  /** Claude-only, on the synthetic `SessionRecapped`: Claude Code's recap as the
   *  transcript last showed it, or null once a later turn has retired it. */
  recap?: SessionRecap | null;
  /** Claude-only, on the synthetic `ActivityObserved`: what the session's newest
   *  reply says it is doing (src/server/session-activity.mjs). Never null — the
   *  next prompt is what retires it, and the client holds that rule. */
  activity?: SessionActivity | null;
  /** Claude-only, on the synthetic `JobObserved`: a background session's line,
   *  read off Claude Code's own job folder (src/server/claude-jobs.mjs), or null
   *  once the job is gone. */
  job?: BackgroundJob | null;
  /** Codex-only: per-turn identifier for tool-call attribution. */
  turn_id?: string;
  /** Codex-only: emitted by sessions/<sid>/event_msg/task_started events,
   *  surfaced by the server-side rollout reader. */
  model_context_window?: number;
  /** Codex-only: the session's approval policy, read off `turn_context` by the
   *  rollout watcher and spread onto every payload it emits — see
   *  `AgentNodeData.approvalPolicy`. */
  approval_policy?: string;
  /** From the deck's Codex bridge (src/server/codex-approval-watch.mjs), on
   *  its `Notification` and its `CodexApprovalState`: whether a live terminal
   *  wrapper relays this session through the bridge. */
  approvals_relayed?: boolean;
  /** On `CodexApprovalState`: always null — the session is not waiting on
   *  anything the bridge raised. A raise is a `Notification`. */
  approval_pending?: null;
  /** On the bridge's `Notification`: the block is exact (`WaitingBlock.held`),
   *  and has stood since this time on the wrapper's clock. */
  waiting_held?: boolean;
  waiting_since?: number;
  /** The bridge saying a prompt it has already announced again — for a page
   *  that lost it, or a block taken down meanwhile. No chime, no notice
   *  (sound.ts chimeFor, block-notify.mjs isChimeEvent, notify.ts). */
  waiting_repeat?: boolean;
  /** Codex-only: the newest `turn_context`'s reasoning effort, spread onto every
   *  payload as `approval_policy` is, and on a hook-delivered session's
   *  `ModelObserved`. Null when that turn named none, which clears the chip;
   *  absent before the first turn — see `AgentNodeData.effort`. */
  reasoning_effort?: string | null;
  /** Claude-only: the effort level in effect when the hook ran, on the events
   *  Claude Code fires inside a tool-use context (PreToolUse, PostToolUse,
   *  Stop, SubagentStop) whenever the model supports effort. See
   *  payload-effort.ts. */
  effort?: { level?: unknown } | null;
  /** Codex-only: how much of the context window is occupied right now, taken
   *  from `token_count.info.last_token_usage.total_tokens` and carried on the
   *  `UsageObserved` the same record produces. It rides along rather than
   *  arriving as its own event because it is measured by the same record at the
   *  same instant as the usage totals beside it (#399). */
  context_tokens?: number;
  context_sample_at?: number;
  /** On the synthetic `UsageObserved`: the transcript's totals
   *  broken out by the model that produced them, in the same snake_case shape
   *  as `usage` beside it. Null when the scan attributed nothing, and null
   *  CLEARS whatever the root already held — both fields are cumulative, so a
   *  pass that saw no split must not leave an old one standing (#686). */
  usageByModel?: Record<string, Record<string, unknown>> | null;

  // ─── The six the reducer reads every second and this file never named ────
  //
  // Each of these was load-bearing, emitted by the server, and read by the
  // reducer at `any` — because the index signature below answers for every
  // field nobody declared, so `tsc` had nothing to check them against. The
  // point of declaring them is not that the reads were wrong; every one of
  // them is guarded. It is that a file called the wire contract described
  // about three-quarters of the wire, and the undeclared quarter was where
  // any future drift would land silently.

  /** On the synthetic `ModelObserved` (maybeResolveModel, in
   *  src/server/session-enrichment.mjs): the model the ROOT of this session is
   *  running, resolved from the transcript. Also stamped by pushEvent onto any
   *  payload that carries a session id and no model of its own, so the
   *  client's recursive scanner finds it. */
  model?: string;
  /** Beside it on the same event: each live subagent's resolved model, keyed by
   *  agent id. Sent whenever the resolved SET changes, which is what stops a
   *  late subagent model from never landing. */
  subagentModels?: Record<string, string>;
  /** On the synthetic `UsageObserved` (maybeResolveUsage, in
   *  src/server/session-enrichment.mjs): the session's cumulative token totals
   *  as the transcript reports them, in the provider's own snake_case. Read
   *  through `usageFromWire`, which is why this is not the camelCase `Usage`
   *  the client uses internally. */
  usage?: Record<string, unknown> | null;
  /** On the synthetic `ContextObserved` (maybeResolveContext and
   *  maybeResolveCodexMemory, in src/server/session-enrichment.mjs): the
   *  context breakdown plus the memory files this session loaded, assembled
   *  from two reads of the same moment. Partial by construction — the scan can
   *  produce the file list with no breakdown behind it — so every reader gates
   *  per field rather than on the object. */
  context?: Partial<ContextBreakdown> | null;
  /** On the synthetic `OutputObserved` (outputWatchOnce, in
   *  src/server/session-tracking.mjs): what the transcript watch saw land. One
   *  of "thinking", "text" or "tool_use"; the reducer refuses anything else
   *  rather than widening on a string off the wire. */
  kind?: string;
  /** Beside it: when it landed, in wall-clock milliseconds. The reducer falls
   *  back to its own `now` when this is not a finite number, because a bad
   *  timestamp here would reorder the waiting indicator. */
  at?: number;

  /**
   * And the escape hatch, kept on purpose.
   *
   * The wire really is open-ended: `/api/event` accepts any hook payload Claude
   * Code or a future CLI sends, and the deck forwards fields it has no opinion
   * about. What changed with the six above is that the DECLARED set is no
   * longer arbitrary — a field this file does not name is now a field nothing
   * in the client reads, rather than a field somebody forgot.
   */
  [key: string]: any;
}
