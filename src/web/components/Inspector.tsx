// The Inspector: the detail panel's header with its tabs, and what each tab shows.
//
// V4 turns the detail panel into one column with a tablist at the top (its
// Inspector / Header) over a body that scrolls. The Agents tab draws a session
// with subagents as a tree of the very cards the board draws, and then
// everything the detail panel shows about the selected agent, in its order. The
// Context tab is the context breakdown the modal shows, set in the panel.
//
// The Time tab is "where the time went" for the session's current turn, or its
// last: the three lanes come from /api/tool-audit?session=, the spans from the
// calls the session holds (InspectorTime.tsx).
import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import SheetHandle from "./SheetHandle";

import { agentAriaLabel } from "../agent-copy";
import { agentTree, sessionRoot, subagentCount, type TreeRow } from "../inspector-tree";
import { elapsed } from "../duration";
import { useNow } from "../use-now";
import {
  INSPECTOR_TAB_LABEL, INSPECTOR_TABS, loadInspectorTab, saveInspectorTab, type InspectorTab,
} from "../inspector-tab";
import { INSPECTOR_REGION_ID } from "../inspector-corner";
import { modelChipText } from "../model-label";
import { tabStripMove } from "../tablist-keys";
import { contextFigure, contextFill, contextUsageKnown } from "../context-figure";
import { isEventOnly } from "../../server/provider-ids.mjs";
import type { AgentNodeData, BackgroundWorkflow } from "../types";
import { AgentCard } from "./AgentNode";
import { ContextView } from "./ContextModal";
import HoverHint from "./HoverHint";
import InspectorTime from "./InspectorTime";
import { KitIcon } from "./kit-icons";
import { useT } from "../i18n";

// The tabs' icons are the kit's Agents, Time and Context (V4's Figma).
const TAB_GLYPH: Record<InspectorTab, () => ReactNode> = {
  agents: () => <KitIcon name="agents" className="glyph" />,
  time: () => <KitIcon name="time" className="glyph" />,
  context: () => <KitIcon name="context" className="glyph" />,
};

export default function Inspector({ selected, agents, revision = 0, onSelectAgent, onClose, detail }: {
  /** The primary selection, which is what the panel is about. */
  selected: AgentNodeData;
  /** Every agent on the board, from which the session's tree is read. */
  agents: ReadonlyMap<string, AgentNodeData>;
  /** The selected session's version (agentVersion, graph-state.ts). The reducer
   *  mutates agents in place and keeps their identity, so this is what says the
   *  tree's rows, and the cards in them, may have changed: it moves with that
   *  session's events and with anything that may touch every session, and not
   *  with another session's. */
  revision?: number;
  /** A card in the tree was pressed: select that agent, as pressing it on the board does. */
  onSelectAgent: (id: string) => void;
  /** Fold: what the panel's close has always done. */
  onClose: () => void;
  /** The detail panel's own sections (Detail.tsx), shown under the tree. */
  detail: ReactNode;
}) {
  const tr = useT();
  const [tab, setTab] = useState<InspectorTab>(loadInspectorTab);
  const tabRefs = useRef<Partial<Record<InspectorTab, HTMLButtonElement | null>>>({});
  const choose = (next: InspectorTab) => { setTab(next); saveInspectorTab(next); };
  // Roving tabindex: only the chosen tab is in the Tab order, and the arrows
  // (with Home and End) move the choice and the focus together.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = tabStripMove(e, INSPECTOR_TABS.indexOf(tab), INSPECTOR_TABS.length);
    if (move.kind !== "select") return;
    e.preventDefault();
    const next = INSPECTOR_TABS[move.index];
    choose(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <>
      <header className="insp-h">
        <div className="insp-tabs" role="tablist" aria-label={tr("board.inspector.label")} onKeyDown={onKeyDown}>
          {INSPECTOR_TABS.map(t => {
            const Glyph = TAB_GLYPH[t];
            return (
              <button
                key={t}
                type="button"
                role="tab"
                id={`insp-tab-${t}`}
                className="insp-tab"
                aria-selected={tab === t}
                aria-controls={`insp-panel-${t}`}
                tabIndex={tab === t ? 0 : -1}
                ref={el => { tabRefs.current[t] = el; }}
                onClick={() => choose(t)}
              ><Glyph /><span>{INSPECTOR_TAB_LABEL[t]}</span></button>
            );
          })}
        </div>
        <button
          type="button"
          className="glyph-btn insp-fold"
          title={tr("board.inspector.fold")}
          aria-label={tr("board.inspector.fold")}
          onClick={onClose}
        >
          <KitIcon name="chevron-right" />
        </button>
      </header>
      {INSPECTOR_TABS.map(t => (
        <div
          key={t}
          role="tabpanel"
          id={`insp-panel-${t}`}
          aria-labelledby={`insp-tab-${t}`}
          className="insp-b"
          hidden={tab !== t}
        >
          {tab === t && t === "agents" && <AgentsTab selected={selected} agents={agents} revision={revision} onSelectAgent={onSelectAgent} detail={detail} />}
          {tab === t && t === "time" && <InspectorTime selected={selected} agents={agents} revision={revision} />}
          {tab === t && t === "context" && <ContextTab agent={selected} />}
        </div>
      ))}
    </>
  );
}

/** Workspace's sheet (1100 to 1319) is drawn off the right edge first and moved
 *  in on the next style flush (a style read in between makes the browser take
 *  the start as computed), so the entry is a transition and not a pop. The
 *  aside's ref, and its data-sheet: "pre", "in", or "out" while `leaving`;
 *  none off the sheet. */
export function useSheetEntry(sheet: boolean, leaving: boolean) {
  const asideRef = useRef<HTMLElement>(null);
  const [entered, setEntered] = useState(!sheet);
  useLayoutEffect(() => {
    if (!sheet) return;
    void asideRef.current?.offsetWidth;
    setEntered(true);
  }, [sheet]);
  const sheetState = !sheet ? undefined : leaving ? "out" : entered ? "in" : "pre";
  return { asideRef, sheetState };
}

/** THE INSPECTOR WITH NO SESSION TO SHOW. The same header and tabs, none of
 *  them pressable, over one muted line: no title, no button (the owner's call,
 *  2026-11-18).
 *
 *  The door or D with nothing selected and no session to pick, a first run's
 *  empty board above all, opened nothing at all and a new user pressed it
 *  again. The Inspector opens there, wherever D opens it (the Board's column,
 *  Workspace's sheet, a phone's sheet), until the door, D or Escape closes it
 *  or a session is chosen. Workspace's column (1320 up) draws it too with its
 *  pane empty (Figma, "Empty workspace"), with no Fold: the Inspector is a
 *  column there (workspace.css), not a panel to close. It said two lines of its
 *  own there, "No session in focus" over "Open one from the list."; the deck
 *  now says the one line at every width. */
export const NOTHING_INSPECTOR_LINE_MSG = "board.inspector.chooseSession";

export function EmptyInspector({ leaving = false, sheet = false }: {
  /** On its way out, as DetailAside's (a phone's sheet down the bottom edge,
   *  Workspace's off the right). */
  leaving?: boolean;
  /** Workspace's sheet width (1100 to 1319), as DetailAside's. */
  sheet?: boolean;
} = {}) {
  const tr = useT();
  const { asideRef, sheetState } = useSheetEntry(sheet, leaving);
  return (
    <aside ref={asideRef} id={INSPECTOR_REGION_ID} className={leaving ? "detail leaving" : "detail"} data-sheet={sheetState} aria-label={tr("board.inspector.detail")} data-empty="">
      <SheetHandle />
      <header className="insp-h">
        {/* The tabs' look, with nothing to switch between: not a tablist. */}
        <div className="insp-tabs" aria-hidden="true">
          {INSPECTOR_TABS.map(t => {
            const Glyph = TAB_GLYPH[t];
            return (
              <span key={t} className="insp-tab" aria-current={t === INSPECTOR_TABS[0] ? "true" : undefined}>
                <Glyph /><span>{INSPECTOR_TAB_LABEL[t]}</span>
              </span>
            );
          })}
        </div>
      </header>
      <div className="insp-b insp-none">
        <p className="insp-note">{tr(NOTHING_INSPECTOR_LINE_MSG)}</p>
      </div>
    </aside>
  );
}

/** The head row every tab starts with: a title, an info mark when the tab has
 *  something to explain, what it is about, and a figure at the far end. */
function InspectorHead({ title, info, qualifier, figure }: { title: string; info?: string; qualifier?: string | null; figure?: string | null }) {
  return (
    <div className="insp-head">
      <span className="insp-title">{title}</span>
      {info && <InfoMark detail={info} />}
      {qualifier && <span className="insp-qual">{qualifier}</span>}
      <span className="insp-spacer" />
      {figure && <span className="insp-fig">{figure}</span>}
    </div>
  );
}

/** The kit's info mark beside a tab's title, its sentence in the deck's hover
 *  hint, as the account rows' marks carry theirs. It opens on hover and on
 *  focus (a tap focuses it), and the sentence is also its name, so a screen
 *  reader has it without opening anything. */
function InfoMark({ detail }: { detail: string }) {
  return (
    <HoverHint className="ap-peek insp-hint" detail={detail}>
      <span className="insp-info" role="img" aria-label={detail}>
        <KitIcon name="info" />
      </span>
    </HoverHint>
  );
}

function AgentsTab({ selected, agents, revision, onSelectAgent, detail }: {
  selected: AgentNodeData;
  agents: ReadonlyMap<string, AgentNodeData>;
  revision: number;
  onSelectAgent: (id: string) => void;
  detail: ReactNode;
}) {
  // `agents` is the graph's own Map, mutated in place, so its identity never
  // moves; the revision is what does (the board's nodeDataFor memo keys on it
  // the same way).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => agentTree(agents, selected.sessionId), [agents, selected.sessionId, revision]);
  const tr = useT();
  // The cost is said once, in the spend line under the title, and a session
  // with no subagents has no tree to draw: its one card would repeat the
  // title, the state, the task, the cost and the time below it. Nor does it
  // get the tree's head: "Agents · no subagents" over a body about one agent
  // was a row that said nothing (V4 top-10 #6), so its body starts with the
  // title block. The head comes back with the tree it names.
  const tree = rows.length > 1;
  return (
    <>
      {tree && (
        <>
          <InspectorHead
            title={tr("board.inspector.agents")}
            info={tr("board.inspector.agentsNote")}
            qualifier={subagentCount(rows)}
          />
          <ul className="insp-tree">
            {rows.map(row => <TreeItem key={row.agent.id} row={row} revision={revision} current={row.agent.id === selected.id} onSelectAgent={onSelectAgent} />)}
          </ul>
        </>
      )}
      <WorkflowsBlock root={sessionRoot(agents, selected.sessionId)} />
      <div className="insp-detail">{detail}</div>
    </>
  );
}

/** The session's background workflows, one entry each beside the agents: its
 *  state and how long it ran, and while it runs, a bar that only says it is
 *  going. Claude Code gives the deck no step count for a workflow
 *  (background-work.ts), so a figure is drawn only for one that carries it;
 *  there is never an invented total. */
export function WorkflowsBlock({ root }: { root: AgentNodeData | undefined }) {
  const tr = useT();
  const list = root?.workflows;
  if (!list?.length) return null;
  return (
    <section className="insp-wf" aria-label={tr("board.inspector.workflows")}>
      <InspectorHead title={tr("board.inspector.workflows")} qualifier={String(list.length)} />
      <ul className="insp-wf-list">
        {list.map(w => <WorkflowEntry key={w.id} w={w} />)}
      </ul>
    </section>
  );
}

function WorkflowEntry({ w }: { w: BackgroundWorkflow }) {
  const tr = useT();
  const now = useNow(1000);
  const running = w.state === "running";
  const name = w.name ?? tr("board.inspector.workflowUnnamed");
  const word = tr(`board.inspector.workflowState.${w.state}`);
  const steps = w.steps && w.steps.total > 0 ? w.steps : null;
  return (
    <li className="insp-wf-item" data-state={w.state}>
      <div className="insp-wf-line">
        <span className="insp-wf-name" title={name}>{name}</span>
        <span className="insp-wf-state">{word}</span>
        <span className="insp-wf-time">{elapsed(w.startedAt, w.endedAt, now)}</span>
      </div>
      {running && (steps
        ? (
          <div className="insp-wf-steps">
            <progress className="insp-wf-meter" max={steps.total} value={steps.done} aria-label={tr("board.inspector.workflowSteps", { done: steps.done, total: steps.total })} />
            <span className="insp-wf-fig">{steps.done}/{steps.total}</span>
          </div>
        )
        : <div className="insp-wf-bar" role="progressbar" aria-label={`${name}: ${tr("board.inspector.workflowNoSteps")}`} title={tr("board.inspector.workflowNoSteps")} />)}
    </li>
  );
}

/** One agent of the tree: its gutter of tree lines, then its card. The card is
 *  read-only here, so the cell around it takes the press and the keys. */
const TreeItem = memo(function TreeItem({ row, current, onSelectAgent }: { row: TreeRow; revision: number; current: boolean; onSelectAgent: (id: string) => void }) {
  const id = row.agent.id;
  return (
    <li className="insp-row" data-depth={row.depth}>
      {row.more.map((more, i) => (
        <span
          key={i}
          className="insp-gut"
          // Its own column draws the elbow (down to the card's middle, and on
          // to the next sibling when there is one); an outer column only
          // carries its ancestor's line past this row, when that ancestor has
          // another child still to come.
          data-line={i < row.depth - 1 ? (more ? "through" : undefined) : (more ? "tee" : "elbow")}
          aria-hidden="true"
        />
      ))}
      {/* A press anywhere on the card bubbles to the cell (the card's own
          buttons stop theirs). The keyboard reaches it through the real button
          first in the cell: invisible and out of the pointer's way, named for
          the card, and its Enter is a click that bubbles to the same cell. It
          stands in for a focusable <div>, draws its focus ring on the card
          beside it (detail-panel.css), and says which agent the panel is about
          with aria-current: the card itself wears no ring for that. */}
      <div className="insp-card" onClick={() => onSelectAgent(id)}>
        <button type="button" className="insp-pick" aria-label={agentAriaLabel(row.agent)} aria-current={current || undefined} />
        <AgentCard data={row.agent} />
      </div>
    </li>
  );
}, (a, b) =>
  // The agent object keeps its identity while its fields change, so the
  // revision stands in for "unchanged": a tick that moved nothing skips every
  // card, an event re-draws them.
  a.row.agent === b.row.agent && a.revision === b.revision && a.row.depth === b.row.depth
  && a.row.more.length === b.row.more.length && a.row.more.every((m, i) => m === b.row.more[i])
  && a.current === b.current && a.onSelectAgent === b.onSelectAgent);

function ContextTab({ agent }: { agent: AgentNodeData }) {
  // Whole k and a whole percent (V4's Figma), the Term header chip's figure.
  const { used, limit } = contextFill(agent);
  const tr = useT();
  return (
    <>
      <InspectorHead
        title={tr("board.stage.contextWindow")}
        qualifier={agent.model ? modelChipText(agent.model) : null}
        // No figure for opencode or Copilot: the deck has neither number, and
        // "0 / 200k · 0%" would be Claude's window over a session it never read.
        figure={isEventOnly(agent.provider) || !contextUsageKnown(agent) ? null : contextFigure(used, limit)}
      />
      {/* Figma's treemap and its legend need a token count per category (tool
          results, files read, system prompt…), which the deck's own scan does
          not have: it counts messages and tool calls, not the tokens in them.
          Neither is drawn. The one place those counts exist is Claude Code's
          own /context, and once the session has run it the body leads with
          that breakdown (ContextSnapshot.tsx); until then, the modal's note
          under the meter, and a line saying how to get it. */}
      <ContextView agent={agent} key={`${agent.provider ?? "claude"}:${agent.sessionId}`} />
    </>
  );
}
