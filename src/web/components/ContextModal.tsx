// Read-only modal showing the breakdown of a session's context window — message
// counts, tool calls, the memory files in scope, and the token totals split by
// billing bucket.
//
// HOW MUCH OF IT IS KNOWN DEPENDS ON THE PROVIDER, and every section below says
// which it is rather than rendering the same layout over two different degrees
// of certainty. For Claude Code this is an approximation: the real `/context`
// view is not exposed to a hook, so the counts come from a regex scan of the
// transcript JSONL on the server — until the session runs `/context`, whose
// own breakdown lands in the transcript and leads the view from then on
// (ContextSnapshot.tsx). For Codex the occupancy and the window are the
// CLI's own numbers, stated on every `token_count` record and exact — while the
// composition counts are not available at all, because there is no transcript to
// scan and the rollout watcher skips a session's history when it attaches. That
// section says so instead of printing five zeroes (#399).
import { useRef, useState } from "react";
import { currentLanguage, t, useT } from "../i18n";
import { formatPercent } from "../i18n/format";
import type { AgentNodeData, Provider } from "../types";
import { fmtBytes } from "../byte-format";
import { fmtCost } from "../pricing";
import { effectiveContextWindow } from "../context-window";
import { contextFill, contextUsageKnown } from "../context-figure";
import { fmtTokens } from "../token-format";
import { agentCost, usesPublicModelRates } from "../usage-models";
import { Dialog, DialogPresence } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import PathText from "./PathText";
import ContextSnapshotView from "./ContextSnapshot";
import MemoryFileDialog from "./MemoryFileDialog";
import SkillsDialog from "./SkillsDialog";
import McpServersDialog from "./McpServersDialog";
import type { MemoryFileTarget } from "../memory-file";
import { liveSnapshot } from "../context-snapshot";
import { isEventOnly } from "../../server/provider-ids.mjs";
import { providerLabel } from "../provider-copy";

/** Every line in this modal whose truth depends on which CLI the session is.
 *
 *  One function rather than four inline ternaries, and exported, because the
 *  suite runs in bare node with no DOM and cannot render the component to read
 *  its copy — the same reason codex-approval.ts holds a rule rather than a
 *  fragment. `compositionCounted: false` is the load-bearing field: it is the
 *  admission that replaces five numbers, and a test that could only check the
 *  strings would not notice the grid coming back. */
export interface ContextCopy {
  /** Under the title. What kind of number the percentage above is. */
  subtitle: string;
  /** Parenthetical on the token count: which moment it describes. */
  windowScope: string;
  /** Whether the five transcript-composition counts mean anything here. */
  compositionCounted: boolean;
  /** Shown instead of those counts when they do not. */
  compositionUncounted: string;
  /** Heading of the memory-file section, naming the file this CLI reads. */
  memoryHeading: string;
  /** Shown when that scan found nothing, naming where it looked. */
  memoryEmpty: string;
}

export function contextCopy(provider: Provider | undefined): ContextCopy {
  // Anything that is not explicitly Codex is treated as Claude, which is the
  // same default `provider` itself carries: events persisted before multi-
  // provider support have no provider field and are Claude sessions.
  if (provider === "codex") {
    return {
      // The Codex admission is the better news of the two and must not be
      // spelled as the Claude one. Codex states its occupancy and its window
      // itself, on every token_count record, so nothing here is reconstructed —
      // but both figures describe the CLI's most recent request rather than
      // this instant, and that is the only caveat they carry.
      subtitle: t("insights.context.codex.subtitle"),
      windowScope: t("insights.context.codex.scope"),
      compositionCounted: false,
      compositionUncounted: t("insights.context.codex.uncounted"),
      memoryHeading: t("insights.context.codex.memory"),
      memoryEmpty: t("insights.context.codex.memoryEmpty"),
    };
  }
  return {
    subtitle: t("insights.context.claude.subtitle"),
    windowScope: t("insights.context.claude.scope"),
    compositionCounted: true,
    compositionUncounted: "",
    memoryHeading: t("insights.context.claude.memory"),
    memoryEmpty: t("insights.context.claude.memoryEmpty"),
  };
}

function fmtN(n: number): string { return n.toLocaleString(currentLanguage()); }
/** One decimal in the language's own separator: 12.0 reads "12,0" in German. */
const fmt1 = (n: number): string => n.toLocaleString(currentLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

interface Props {
  agent: AgentNodeData;
  onClose: () => void;
}

export default function ContextModal({ agent, onClose }: Props) {
  const t = useT();
  // Opened from the .ctx-donut on a node header, which is where a keyboard
  // user has to end up again — this modal used to answer neither Escape nor
  // the question of where focus went when it closed.
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalDismiss(onClose, { focusRef: closeRef });
  const scrimPress = useScrimDismiss(onClose);
  const copy = contextCopy(agent.provider);

  return (
    <Dialog scrim={scrimPress} dialogRef={dialogRef} className="ctx-modal" aria-label={t("insights.context.aria")}>
        <header className="modal-head">
          <div className="modal-tool-name">{t("insights.context.title", { label: agent.label })}</div>
          <button type="button" ref={closeRef} className="glyph-btn ctx-modal-close" onClick={onClose} aria-label={t("insights.audit.closeEsc")} title={t("insights.audit.closeEsc")}>×</button>
        </header>
        <div className="modal-body ctx-modal-body">
          <ContextView agent={agent} meta key={`${agent.provider ?? "claude"}:${agent.sessionId}`} />
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn primary" onClick={onClose}>{t("shell.done")}</button>
        </footer>
    </Dialog>
  );
}

// contextFill lives in context-figure.ts (no component behind it), and stays
// importable from here for the callers that read it with the modal.
export { contextFill };

/** What the context breakdown says, without the dialog around it: the modal
 *  wraps it in a header and a close, and the Inspector's Context tab sets it
 *  under its own head. One body, so the two cannot drift apart. */
export function ContextView({ agent, meta = false }: {
  agent: AgentNodeData;
  /** The modal's line under the meter: the percent and the token count. The
   *  panel leaves it out, its head prints the figure, and says the kind of
   *  number there instead. */
  meta?: boolean;
}) {
  const t = useT();
  // The memory file open to read, from either list below. One viewer for the
  // view, held above the early return so the hooks run in the same order.
  const [memory, setMemory] = useState<MemoryFileTarget | null>(null);
  // The project's skills or MCP servers, opened from the foot of /context's
  // Skills list or MCP tools list.
  const [inventory, setInventory] = useState<"skills" | "mcp" | null>(null);
  // opencode and Copilot send the deck events and nothing else: no token
  // count, no window, no transcript to scan, no memory file it looks for. Every
  // section below would print a zero or Claude's CLAUDE.md line as if it had
  // been read, so the panel says that once instead.
  if (isEventOnly(agent.provider)) {
    return (
      <div className="ctx-view" data-inspector={!meta || undefined}>
        <p className="ctx-empty">{t("insights.context.eventsOnly", { agent: providerLabel(agent.provider) })}</p>
      </div>
    );
  }
  const ctx = agent.context;
  const usage = agent.usage;
  const { used: current, limit: window, pct } = contextFill(agent);
  // Per model, not at `agent.model` — this panel prints a cumulative token
  // count for the whole session, and a session that switched model has that
  // count spread over two rate cards (#686).
  const cost = agentCost(agent);
  // THE FOUR ROWS IT IS PRINTED UNDER, and not three of them plus a double
  // count. This read `input + cacheRead + cacheCreate`: it omitted output,
  // which is one of the rows immediately above it, and for a Codex session the
  // three it did add overlap — pricing.ts and codex-usage.mjs both record that
  // OpenAI's `input_tokens` already CONTAINS `cached_input_tokens` and
  // `cache_write_input_tokens`, and the reducer stores total_token_usage
  // verbatim.
  //
  // A Codex session with input 300,000 (280,000 of it cached) and output
  // 10,000 printed 580,000 under four rows whose real total is `total_tokens`
  // = 310,000 — nearly double, on the one panel whose job is saying what is in
  // the window. A Claude session read 290,000 where the rows sum to 300,000.
  //
  // The provider split is already solved in billedInputTokens; this asks the
  // same question rather than writing a third copy of the rule.
  // Keyed on the PROVIDER rather than on the model id. `isCodexModel` would
  // answer the same for every real session, but #383 deliberately took it off
  // pricing.ts's public surface — and the fact this line needs is about which
  // CLI reported the numbers, not which model produced them. `agent.provider`
  // is that fact, and it is already what `applyTurnEnd` (session-lifecycle.ts)
  // branches on for the turn-end sweep.
  const cumulative = agent.provider === "codex"
    ? usage.inputTokens + usage.outputTokens
    : usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreateTokens;
  // Which CLI's memory file, and which of this panel's sections are answerable
  // at all. The two ecosystems fill this modal from different sources and one of
  // them cannot fill a whole section, so every line below that names a file, a
  // directory or a provider reads it from here rather than asserting Claude's
  // answer at a Codex session (#399).
  const copy = contextCopy(agent.provider);
  // Claude Code's own breakdown from the session's newest /context, which
  // takes the meter's place when there is one. Only Claude Code has /context.
  const claude = (agent.provider ?? "claude") === "claude";
  const snapshot = liveSnapshot(agent);
  const usageKnown = contextUsageKnown(agent);
  const sampleAt = ctx?.codexSample?.at;
  const contextNote = agent.provider === "codex" && sampleAt !== undefined
    ? t("insights.context.codex.reportedAt", { time: new Date(sampleAt).toLocaleString(currentLanguage()) })
    : copy.subtitle;
  const estimatedCapacity = agent.provider === "codex" && !(agent.contextWindow && agent.contextWindow > 0);
  const showSkillsAction = !snapshot?.skills?.length;
  const showMcpAction = !snapshot?.mcpTools?.length && !snapshot?.mcpServers?.length;

  const files = ctx?.memoryFiles ?? [];
  const memoryList = files.length > 0 ? (
    <ul className="ctx-md-list">
      {files.map(f => (
        <li key={f.path}>
          <button type="button" className="ctx-md-open" aria-haspopup="dialog" onClick={() => setMemory({ path: f.path, source: "disk" })}>
            {/* Every file here has one name (CLAUDE.md, or AGENTS.md for Codex),
                so the folder above it is kept whole too: that is what tells two
                rows apart. */}
            <PathText className="ctx-md-path" path={f.path} cwd={agent.cwd} keep={2} />
            <span className="ctx-md-size">{fmtBytes(f.bytes)}</span>
          </button>
        </li>
      ))}
    </ul>
  ) : <div className="ctx-empty">{copy.memoryEmpty}</div>;

  return (
    <div className="ctx-view" data-inspector={!meta || undefined}>
        {/* V4's first line: what kind of number the window figure is. The panel
            leaves it for its head. */}
        {/* Not over /context's breakdown: its foot says where the numbers
            came from, and "estimated from the transcript" would contradict it. */}
        {meta && !snapshot && usageKnown && <p className="ctx-approx">{capitalFirst(contextNote)}</p>}
        {snapshot ? <ContextSnapshotView snapshot={snapshot} currentUsed={ctx?.currentContextTokens ?? 0} cwd={agent.cwd} head={meta}
          onOpenMemory={path => setMemory({ path, source: "loaded" })} onOpenSkills={() => setInventory("skills")} onOpenMcp={() => setInventory("mcp")} /> : (
        usageKnown ? <section className="ctx-window-row">
          {meta && (
            <div className="ctx-window-top">
              <span className="ctx-window-label">{capitalFirst(copy.windowScope)}</span>
              <span className="ctx-window-pct">{Math.round(pct)}%</span>
            </div>
          )}
          {/* A progressbar needs a name of its own (4.1.2): the percentage
              beside it is a sibling, not a label, so without one a reader
              heard "progress bar, 42" with nothing to say what was 42. */}
          <div className="ctx-window-bar" role="progressbar" aria-label={t("insights.context.used")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
            <div className="ctx-window-fill" style={{ transform: `scaleX(${Math.min(100, Math.max(0, pct)) / 100})` }} data-level={pct >= 90 ? "full" : pct >= 70 ? "high" : undefined} />
          </div>
          {/* The panel's head already prints the figure, so under the meter it
              says only what kind of number it is. The modal keeps the count
              here, in the deck's compact figures, with the exact ones on a title. */}
          {meta ? (
            <div className="ctx-window-meta" title={t("insights.context.tok", { current: fmtN(current), window: fmtN(window), scope: copy.windowScope })}>
              <span>{t("insights.context.tokShort", { current: fmtTokens(current), window: fmtTokens(window) })}</span>
            </div>
          ) : (
            <p className="ctx-window-note">{contextNote}</p>
          )}
          {/* The one line that says the breakdown exists, on a session that
              could have one: Claude's, and the session itself rather than a
              subagent inside it. */}
          {claude && agent.kind !== "subagent" && <p className="ctx-window-note ctx-snap-hint">{t("insights.context.snap.hint")}</p>}
          {estimatedCapacity && <p className="ctx-window-note">{t("insights.context.codex.estimatedCapacity")}</p>}
        </section> : <p className="ctx-window-note">{t("insights.context.codex.pending")}</p>
        )}

        {(showSkillsAction || showMcpAction) && (
          <div className="ctx-source-actions">
            {showSkillsAction && <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setInventory("skills")}>{t("insights.context.skills.all")}</button>}
            {showMcpAction && <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setInventory("mcp")}>{t("insights.context.mcp.open")}</button>}
          </div>
        )}

        <section className="ctx-usage">
        <h3 className="ctx-section-title">{t("insights.context.cumulative")}</h3>
        <div className="ctx-grid">
          <Row meta={meta} label={t("insights.context.inputTokens")}        n={usage.inputTokens} />
          <Row meta={meta} label={t("insights.context.outputTokens")}       n={usage.outputTokens} />
          <Row meta={meta} label={t("insights.context.cacheReads")} n={usage.cacheReadTokens} />
          <Row meta={meta} label={t("insights.context.cacheWrites")}        n={usage.cacheCreateTokens} />
          <Row meta={meta} label={t("insights.context.total")}    n={cumulative} />
          <Row meta={meta} label={t("insights.context.cost")}      val={usesPublicModelRates(agent) ? fmtCost(cost.total) : t("insights.cost.notPriced")} />
        </div>
        </section>

        <section className="ctx-composition">
        <h3 className="ctx-section-title">{t("insights.context.composition")}</h3>
        {/* Five counts, or the reason there are none. On Claude they come from a
            regex scan of a transcript the server has read from byte zero. Codex
            has no transcript to scan — the deck reconstructs the session by
            tailing the rollout JSONL, and at startup it deliberately skips
            whatever was already in the file, so a count kept from the moment the
            deck attached would be short by however much of the session happened
            first and would carry no sign of it.

            Printing five zeroes there was the option this rejected. The card
            beside this modal already shows a real tool count, so zeroes would
            not even read as "nothing happened" — they would read as a broken
            panel, and the one thing a context breakdown cannot afford is being
            confidently wrong about what is in the window. This is the shape #398
            gave a Codex session's approval state and #416 gave an unpriced
            model: say what cannot be known, in the slot the answer would have
            occupied. */}
        {copy.compositionCounted ? (
          <div className="ctx-grid">
            <Row meta={meta} label={t("insights.context.userMsgs")}       val={fmtN(ctx?.msgsUser ?? 0)} />
            <Row meta={meta} label={t("insights.context.assistantMsgs")}  val={fmtN(ctx?.msgsAssistant ?? 0)} />
            <Row meta={meta} label={t("insights.context.toolUses")}           val={fmtN(ctx?.toolUses ?? 0)} />
            <Row meta={meta} label={t("insights.context.toolResults")}        val={fmtN(ctx?.toolResults ?? 0)} />
            <Row meta={meta} label={t("insights.context.reminders")}    val={fmtN(ctx?.systemReminders ?? 0)} />
          </div>
        ) : (
          <div className="ctx-empty">{copy.compositionUncounted}</div>
        )}
        </section>

        {meta || files.length === 0 ? (
          <section className="ctx-files">
            <h3 className="ctx-section-title">{copy.memoryHeading}</h3>
            {memoryList}
          </section>
        ) : (
          <details className="ctx-files">
            <summary className="ctx-files-toggle">
              <span>{copy.memoryHeading}</span><span className="ctx-files-count">{fmtN(files.length)}</span>
            </summary>
            {memoryList}
          </details>
        )}
        {/* The session the files are read for is the root's: a subagent's
            card carries its session's id, and the server notes the scope by it. */}
        <DialogPresence when={memory}>{target => (
          <MemoryFileDialog target={target} session={agent.sessionId} provider={agent.provider === "codex" ? "codex" : "claude"}
            onClose={() => setMemory(null)} />
        )}</DialogPresence>
        {/* Inventory requests use the same session scope as memory files. */}
        <DialogPresence when={inventory === "skills"}>{() => (
          <SkillsDialog session={agent.sessionId} codex={!claude} snapshot={snapshot} onClose={() => setInventory(null)} />
        )}</DialogPresence>
        <DialogPresence when={inventory === "mcp"}>{() => (
          <McpServersDialog session={agent.sessionId} codex={!claude} snapshot={snapshot} cwd={agent.cwd} onClose={() => setInventory(null)} />
        )}</DialogPresence>
    </div>
  );
}

/** A row of the breakdown. In the modal (V4) the label is lower-case in English
 *  and a token count is compact ("12.4k") with the exact count on its title; the
 *  Inspector's tab keeps its full numbers. */
function Row({ label, val, n, meta = false }: { label: string; val?: string; n?: number; meta?: boolean }) {
  const shown = n !== undefined ? (meta ? fmtTokens(n) : fmtN(n)) : val;
  return (
    <div className="ctx-row">
      <span className="ctx-row-label">{meta ? lowerEnglish(label) : label}</span>
      <span className="ctx-row-val" title={meta && n !== undefined ? fmtN(n) : undefined}>{shown}</span>
    </div>
  );
}

/** V4 writes the rows' labels in lower case; only English, where that is how a
 *  label is written (German nouns keep their capital). */
function lowerEnglish(label: string): string {
  return currentLanguage().startsWith("en") ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}
function capitalFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase(currentLanguage()) + text.slice(1);
}

/** Compact ring and its percent, "◔ 17%" — on the root agent's card foot,
 *  beside the token figure. It was in the head beside the state mark, where
 *  two circles meant two things; it says its number in text now as well. */
interface DonutProps {
  currentContextTokens: number;
  modelId?: string;
  /** Live window reported by the CLI, when the provider sends one. */
  contextWindow?: number;
  size?: number;
  onClick?: () => void;
}
export function ContextDonut({ currentContextTokens, modelId, contextWindow, size = 14, onClick }: DonutProps) {
  const t = useT();
  const window = effectiveContextWindow(contextWindow, modelId);
  const pct = Math.min(1, currentContextTokens / window);
  return (
    <button
      type="button"
      className="ctx-donut"
      // The donut sits inside a card, and React Flow runs the node's click for
      // a press on any button in it: the card was selected, a detail panel on
      // another agent closed, the camera moved and auto-fit went off, all
      // behind the modal this opens (#1765). The recap pin beside it stops the
      // click for the same reason.
      onClick={e => { e.stopPropagation(); onClick?.(); }}
      title={t("insights.context.donutTitle", { current: currentContextTokens.toLocaleString(currentLanguage()), window: window.toLocaleString(currentLanguage()), pct: fmt1(pct * 100) })}
      /* THE NUMBER, not only the verb. `aria-label` on a button overrides its
         contents, so the percentage the svg used to print was never read, and
         `title` is not consulted once a label is present — leaving a screen
         reader with "Show context breakdown, button" on every root card and no
         way to tell a session at 12% from one at 94%, including the amber and
         red escalations that exist so you know a session is about to compact.
         Inside the modal the same value is a role="progressbar" with
         aria-valuenow; this is the surface that was silent. */
      aria-label={t("insights.context.donutAria", { pct: Math.round(pct * 100), window: window.toLocaleString(currentLanguage()) })}
    >
      <ContextRing fill={pct} size={size} />
      <span className="ctx-donut-pct">{formatPercent(Math.round(pct * 100))}</span>
    </button>
  );
}

/** The donut's ring alone, `fill` of the way round (0 to 1). The pane's header
 *  draws it beside its percent (terminal/StageHeader.tsx), where there is no
 *  breakdown to open and so no button; one drawing, so the two read alike. */
export function ContextRing({ fill, size = 14 }: { fill: number; size?: number }) {
  const pct = Math.min(1, Math.max(0, fill));
  // The foot's 14px icon box: a 2px ring 12 across, 8 clear inside.
  const r = size / 2 - 2;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  const dash = circ * pct;
  // Color shifts from accent → warning as we close on the ceiling. The middle
  // step is --warn: it was --inflight, the one hue that means "running right
  // now", and a window filling up is a level, not something running (#1649).
  const stroke = pct > 0.9 ? "var(--err)" : pct > 0.7 ? "var(--warn)" : "var(--accent)";
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={c} cy={c} r={r} stroke="var(--line)" strokeWidth="2" fill="none" />
      <circle
        cx={c} cy={c} r={r}
        stroke={stroke} strokeWidth="2" fill="none"
        strokeDasharray={`${dash} ${circ - dash}`}
        strokeDashoffset={circ / 4}
        strokeLinecap="round"
        // Named here, valued in styles.css. The literal `stroke-dasharray
        // 400ms ease` this used to hold was an inline style, which outranks
        // every selector, so no `prefers-reduced-motion` rule could reach it
        // (#357) and the arc swept around the circle on every turn however
        // the reader had set their OS. `--ctx-arc-transition` becomes `none`
        // under that preference, and the arc simply is its new length.
        style={{ transition: "var(--ctx-arc-transition)" }}
      />
      {/* NO FIGURE INSIDE (owner, 2026-11-10). It was 8px, under the deck's
          11px floor, and 11px does not fit. The figure is beside the ring,
          in the foot's own type. */}
    </svg>
  );
}
