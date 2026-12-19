// The board React Flow draws: the nodes and edges it is handed and the terms
// it is handed them on — no edge a keyboard stop, a drag threshold, the zoom
// range, the opening fit — and what shares its pane: the grid, the session
// labels, the tool bubbles, the notices row, the command stack, the minimap
// (while part of the board is out of view) and Claude FM on the bar.
//
// Moved out of App.tsx's markup unchanged, with nodeTypes, edgeTypes and the
// opening fit's duration. The <main> around it is CanvasMain.tsx's, and
// everything the board is built from stays App.tsx's. A hook's return comes in whole and is taken apart here
// under the names the markup already used.
import { useContext, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import ReactFlow, { Background, MiniMap } from "reactflow";
import { useBoardEmpty } from "../board-empty";
import { useMinimapPlace } from "../use-minimap-place";
import { PHONE_QUERY } from "../phone-load";
import { useMediaQuery } from "../use-media-query";
import type { ClearSource } from "../clear-confirm";
import type { Palette } from "../palette";
import type { GraphState } from "../reducer";
import { CANVAS_MAX_ZOOM, CANVAS_MIN_ZOOM } from "../stored-viewport";
import type { useAppearance } from "../use-appearance";
import type { useAutoFitSwitch } from "../use-auto-fit-switch";
import type { useBoardGraph } from "../use-board-graph";
import type { useBoardLayout } from "../use-board-layout";
import type { useCanvasClicks } from "../use-canvas-clicks";
import type { useCanvasViewport } from "../use-canvas-viewport";
import type { useCategoryFilterBar } from "../use-category-filter-bar";
import type { useNodeDrag } from "../use-node-drag";
import type { useNodeMeasurements } from "../use-node-measurements";
import type { PauseControls } from "../use-pause-gate";
import AgentNode from "./AgentNode";
import CanvasControls from "./CanvasControls";
import RadioExperience from "./RadioExperience";
import RecapNoteNode from "./RecapNoteNode";
import RecapTieEdge from "./RecapTieEdge";
import SessionClusters from "./SessionClusters";
import SessionGroupNode from "./SessionGroupNode";
import ToolBursts from "./ToolBursts";
import { useT } from "../i18n";
import { BoardRadioContext } from "../board-hidden";
import type { Character } from "../character";

// Stable geometry keeps MiniMap memoised; surfaces stay in CSS.
const MINIMAP_SIZE = { width: 140, height: 105 };
/** One object for the life of the board: React Flow copies it into its store
 *  from an effect each time it changes, and a literal changed every render. */
const FIT_VIEW_OPTIONS = { padding: 0.25 };

const nodeTypes = { agent: AgentNode, sessionGroup: SessionGroupNode, recapNote: RecapNoteNode };
/** The recap note's tie to its card — see RecapTieEdge. At module scope like
 *  nodeTypes, since a new object each render makes React Flow warn and remount. */
const edgeTypes = { recapTie: RecapTieEdge };

/** The map of the board, only while part of it is out of view, in the bottom
 *  corner that covers less of what the board draws: cards, notes and tool
 *  bubbles, and never over the selected card or its note (minimap-place.ts).
 *  Not on a phone, and not on an empty board, which has nothing to map
 *  (board-empty.ts). */
export function BoardMinimap({ nodeColor, palette, notes = true }: {
  nodeColor: ReturnType<typeof useAppearance>["minimapNodeFill"];
  palette: Palette;
  /** Whether the sessions' notes are drawn (the full card only). */
  notes?: boolean;
}) {
  const t = useT();
  const empty = useBoardEmpty();
  const phone = useMediaQuery(PHONE_QUERY);
  const place = useMinimapPlace(notes);
  if (empty || phone || !place) return null;
  return (
    <MiniMap
      ariaLabel={t("board.minimap")}
      position={place === "left" ? "bottom-left" : "bottom-right"}
      style={MINIMAP_SIZE}
      zoomable
      pannable
      nodeColor={nodeColor}
      nodeStrokeWidth={2}
      maskColor={palette["--minimap-mask"]}
      // The frame the view is showing, outlined. The minimap's surface
      // sits close to the canvas now (.react-flow__minimap), so the mask
      // alone no longer separates it well; a --line keyline does, in
      // the same neutral the chrome's edges are drawn in.
      maskStrokeColor={palette["--line"]}
    />
  );
}

/**
 * The radio on the board: its player, and the dialog the left stripe opens. It
 * plays and opens from Workspace as well, while App holds the board as it was
 * (BoardHold, board-hidden.ts), so what it plays and whether it is open come
 * from BoardRadioContext, which reaches it past the hold; only this renders
 * when they change, not the board.
 */
function BoardRadio({ character, characterEnabled }: { character: Character; characterEnabled: boolean }) {
  const radio = useContext(BoardRadioContext);
  if (!radio) return null;
  const { fm, open, onClose } = radio;
  return (
    <RadioExperience fm={fm} character={character} characterEnabled={characterEnabled} open={open} onClose={onClose} />
  );
}

export default function BoardFlow({
  graph, layout, viewport, clicks, drag, appearance, autoFit, pause,
  stateRef, measuredRef, hiddenCats, now, openTool, focusAgent, requestClear, setKeyHelpOpen, zoomBy, zoomReset, onTerminal,
  notesDrawn = true, presentCats, toggleCat,
}: {
  /** What is drawn: the nodes with a drag patched over them, the edges, and
   *  the visibility and spotlight sets the bubbles gate on. */
  graph: ReturnType<typeof useBoardGraph>;
  /** The positions and pins the bubbles are placed from, and R. */
  layout: ReturnType<typeof useBoardLayout>;
  viewport: ReturnType<typeof useCanvasViewport>;
  clicks: ReturnType<typeof useCanvasClicks>;
  drag: ReturnType<typeof useNodeDrag>;
  appearance: ReturnType<typeof useAppearance>;
  autoFit: ReturnType<typeof useAutoFitSwitch>;
  pause: PauseControls;
  /** Read during render, as App.tsx read it: this renders only when App does. */
  stateRef: MutableRefObject<GraphState>;
  measuredRef: ReturnType<typeof useNodeMeasurements>["measuredRef"];
  hiddenCats: ReturnType<typeof useCategoryFilterBar>["hiddenCats"];
  now: number;
  openTool: (agentId: string, toolId: string) => void;
  focusAgent: (id: string) => void;
  requestClear: (source: ClearSource) => void;
  setKeyHelpOpen: Dispatch<SetStateAction<boolean>>;
  /** The control bar's zoom steps (use-camera.ts): a step in Fast on the camera's own transition. */
  zoomBy: (factor: number) => void;
  zoomReset: () => void;
  /** The control stack's Terminal button, handed the button it was pressed
   *  on; absent with the terminal flag off, and so is the button. */
  onTerminal?: (button: Element | null) => void;
  /** Whether the canvas draws the full card, and with it the sessions' notes:
   *  the session frames go round what is drawn. */
  notesDrawn?: boolean;
  /** The tool filter's other two halves, for the control bar's ⋯ menu: the
   *  kinds of call on the board, and the toggle (use-category-filter-bar.ts). */
  presentCats?: ReturnType<typeof useCategoryFilterBar>["presentCats"];
  toggleCat?: ReturnType<typeof useCategoryFilterBar>["toggleCat"];
}) {
  const { allNodes, edges, visibleAgentIds, spotlightSet } = graph;
  const { positionsRef, pinnedRef, handleRelayout } = layout;
  const { restoredViewport, onMoveStart, onMove } = viewport;
  const { onNodeClick, onPaneClick, onNodeDoubleClick, onNodeMouseEnter, onNodeMouseLeave } = clicks;
  const { onNodeDragStart, onNodeDrag, onNodeDragStop } = drag;
  const { palette, minimapNodeFill, characterEnabled } = appearance;
  const { autoFitDisabled, enableAutoFitAndRefit } = autoFit;
  const { paused, togglePause } = pause;
  return (
    <ReactFlow
      nodes={allNodes}
      edges={edges}
      nodeTypes={nodeTypes}
      /* EDGES ARE NOT KEYBOARD STOPS. React Flow's store defaults
         `edgesFocusable` to true, and its EdgeWrapper gates on that flag
         alone rather than on `disableKeyboardA11y` below — so every parent
         -> child connector took tabIndex 0, role="button", an aria-label of
         `Edge from ${source} to ${target}`, and a description reading
         "Press enter or space to select an edge. You can then press delete
         to remove it or escape to cancel."

         Subagent ids are `${sessionId}::${agentId}`, so that label was
         about 110 characters of UUID, read out at a stop between every
         parent and child. And every key it named was then swallowed:
         `disableKeyboardA11y` short-circuits EdgeWrapper's onKeyDown, so
         Enter, Space, Delete and Escape on a focused edge all did nothing.

         This is what #853 and #367 fixed for nodes, applied to nodes only.
         The edge keeps role="img" and its label, which is harmless — the
         target node already carries the name. */
      edgesFocusable={false}
      edgeTypes={edgeTypes}
      fitView={!restoredViewport}
      /* The opening frame is React Flow's own, and it is still (V4's motion
         spec: first paint is still). No duration, so the library takes the
         branch that applies the transform outright: the board opens already
         fitted, in a visible tab and in one behind whatever the reader was
         looking at alike. */
      fitViewOptions={FIT_VIEW_OPTIONS}
      minZoom={CANVAS_MIN_ZOOM}
      maxZoom={CANVAS_MAX_ZOOM}
      panOnScroll
      // NO PAN KEY. React Flow's is Space unless it is told otherwise, and it
      // listens for it on the whole document: a Space keydown anywhere but a
      // text field or a `.nokey` element was cancelled, and a cancelled Space
      // is a <button> that never fires. So Space pressed none of the deck's
      // buttons — the topbar's toggles, the ⋯ menu, the rating numbers, a
      // dialog's Cancel — and Enter did. Holding it would only have panned the
      // pane, which dragging and scrolling already do.
      panActivationKeyCode={null}
      nodesDraggable
      nodesConnectable={false}
      selectionOnDrag={false}
      // Without a threshold React Flow begins a drag on pointerdown, so a
      // plain click ran onNodeDragStart/onNodeDragStop at zero delta: it
      // pinned the card — every card of the session, for the group handle —
      // and switched auto-fit off for good. The distance is measured in
      // flow units, so it scales with the zoom; 5 is roughly the slop a
      // mouse, a trackpad or a finger has to beat before the gesture counts
      // as a drag instead of a click.
      nodeDragThreshold={5}
      // React Flow's own keyboard layer told a screen reader, on every card,
      // "use the arrow keys to move the node around. Press delete to remove
      // it" (#853). Neither is true here: the nodes are a controlled prop with
      // no onNodesChange, so its arrow moves and deletes never land, and the
      // deck answers Enter itself (canvas-keys.ts). So the description goes,
      // with the live region that would announce a move that never happens,
      // and Backspace stops being a key React Flow listens for at all.
      disableKeyboardA11y
      deleteKeyCode={null}
      onNodeClick={onNodeClick}
      onPaneClick={onPaneClick}
      onNodeDoubleClick={onNodeDoubleClick}
      onNodeMouseEnter={onNodeMouseEnter}
      onNodeMouseLeave={onNodeMouseLeave}
      onMoveStart={onMoveStart}
      onMove={onMove}
      // The same three functions on every render (use-node-drag.ts says why).
      // A drag moves on from the board R drew: the start ends R's Undo offer
      // there, as App hands the hook rearrangeUndo.dismiss.
      onNodeDragStart={onNodeDragStart}
      onNodeDrag={onNodeDrag}
      onNodeDragStop={onNodeDragStop}
    >
      <Background gap={28} size={1} color={palette["--grid-line"]} />
      {/* The stamp that keeps a click on a session's name from reading as
          the user grabbing the canvas — see the note on the component
          (#785). Same line use-agent-focus.ts's focusSession runs after its
          fitView. */}
      <SessionClusters onFocusSession={focusAgent} notes={notesDrawn} />
      <ToolBursts
        agents={stateRef.current.agents}
        visibleAgentIds={visibleAgentIds}
        positions={positionsRef.current}
        pinned={pinnedRef.current}
        measured={measuredRef.current}
        spotlight={spotlightSet}
        hiddenCategories={hiddenCats}
        now={now}
        onOpenTool={openTool}
      />
      {/* The canvas's notices row, bottom left in the control bar's row
          (canvas.css), which the character walks round (use-fm-scene.ts).
          It held Fit all, the chip shown while the reader's own pan or zoom
          held the view (#820); recenter on the bar below did the very same
          — fit, and turn auto-fit back on — so the chip went (V4 top-10 #3)
          and recenter carries the state instead: a dot while auto-fit is off
          (react-flow.css). */}
      <div className="canvas-notices" />
      {/* No React Flow fit-view button (#840). Recenter below does the same
          fit and also turns autofit back on, so two near-identical buttons
          sat side by side and the reader had to guess the difference. F
          still fits from the keyboard. */}
      <CanvasControls
        autoFitDisabled={autoFitDisabled} enableAutoFitAndRefit={enableAutoFitAndRefit}
        paused={paused} togglePause={togglePause}
        handleRelayout={handleRelayout} requestClear={requestClear} setKeyHelpOpen={setKeyHelpOpen}
        zoomBy={zoomBy} zoomReset={zoomReset}
        onTerminal={onTerminal}
        presentCats={presentCats} hiddenCats={hiddenCats} toggleCat={toggleCat}
      />
      <BoardMinimap nodeColor={minimapNodeFill} palette={palette} notes={notesDrawn} />
      {/* On the control bar's left end, and absent unless there is something
          to play — ClaudeFm renders null until the server says the channel is
          on air, so on a deck with no network this is nothing at all. */}
      <BoardRadio character={appearance.character} characterEnabled={characterEnabled} />
    </ReactFlow>
  );
}
