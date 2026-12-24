// The Inspector on a session of another machine (CCD-13). The same frame as
// the empty Inspector (tabs that do not switch, nothing to fold), and under it
// the title block and the Identity rows the local Detail draws, from what the
// page already knows of the session (remote-inspector.ts). Nothing is read from
// the device for it, so what a remote row does not carry (spend, prompts,
// plan, tool calls) is not drawn.
import { Fragment, type ReactNode } from "react";
import { ageShort } from "../elapsed-short";
import { INSPECTOR_REGION_ID } from "../inspector-corner";
import { INSPECTOR_TAB_LABEL, INSPECTOR_TABS } from "../inspector-tab";
import { useT, type MessageKey } from "../i18n";
import { modelChipText, modelChipTitle, modelFamily } from "../model-label";
import { RAIL_GROUP_LABEL_MSGS } from "../rail-model";
import type { RemoteInspectorFacts } from "../remote-inspector";
import { useNow } from "../use-now";
import { useSheetEntry } from "./Inspector";
import { KitIcon, KitStateGlyph } from "./kit-icons";
import PathText from "./PathText";
import { railProviderWord } from "./RailParts";
import SheetHandle from "./SheetHandle";

const TAB_ICON = { agents: "agents", time: "time", context: "context" } as const;
const GLYPH = { 0: "waiting", 2: "working", 3: "done" } as const;

export default function RemoteInspector({ facts, leaving = false, sheet = false }: {
  facts: RemoteInspectorFacts;
  /** On its way out, as DetailAside's. */
  leaving?: boolean;
  /** Workspace's sheet width (1100 to 1319), as DetailAside's. */
  sheet?: boolean;
}) {
  const t = useT();
  const now = useNow(1000);
  const { asideRef, sheetState } = useSheetEntry(sheet, leaving);
  const state = facts.group === null ? null : t(RAIL_GROUP_LABEL_MSGS[facts.group] as MessageKey);
  const glyph = facts.group === null ? "idle" : GLYPH[facts.group];
  const items: { key: string; node: ReactNode }[] = [];
  if (facts.provider) items.push({ key: "tool", node: railProviderWord(facts.provider) });
  if (facts.device) items.push({ key: "device", node: t("board.devices.onDevice", { device: facts.device }) });
  if (state) items.push({ key: "state", node: state });
  if (facts.model) {
    items.push({
      key: "model",
      node: <span className="model-chip" data-family={modelFamily(facts.model)} title={modelChipTitle(facts.model)}>{modelChipText(facts.model)}</span>,
    });
  }
  return (
    <aside ref={asideRef} id={INSPECTOR_REGION_ID} className={leaving ? "detail leaving" : "detail"} data-sheet={sheetState}
      aria-label={t("board.detailPanel.title")} data-remote="">
      <SheetHandle />
      <header className="insp-h">
        {/* The tabs' look, with nothing to switch between: not a tablist. */}
        <div className="insp-tabs" aria-hidden="true">
          {INSPECTOR_TABS.map(tab => (
            <span key={tab} className="insp-tab" aria-current={tab === INSPECTOR_TABS[0] ? "true" : undefined}>
              <KitIcon name={TAB_ICON[tab]} className="glyph" /><span>{INSPECTOR_TAB_LABEL[tab]}</span>
            </span>
          ))}
        </div>
      </header>
      <div className="insp-b">
        <header className="detail-hero">
          <div className="hero-line">
            <span className="hero-state" role="img" data-state={glyph} aria-label={state ?? undefined} title={state ?? undefined}>
              <KitStateGlyph name={glyph} />
            </span>
            <h2 className="hero-title" title={facts.cwd ?? facts.name}>{facts.name}</h2>
          </div>
          <div className="hero-meta">
            {items.map((item, i) => (
              <Fragment key={item.key}>
                {i > 0 && <span className="hero-sep">·</span>}
                <span className="hero-meta-item">{item.node}</span>
              </Fragment>
            ))}
          </div>
        </header>
        <section className="detail-section">
          <h3>{t("board.detail.identity")}</h3>
          <div>
            {facts.cwd && <div className="row"><span className="k">cwd</span><PathText className="v" path={facts.cwd} /></div>}
            {facts.lastActivity != null && (
              <div className="row">
                <span className="k">{t("insights.session.last")}</span>
                <span className="v" title={new Date(facts.lastActivity).toLocaleString()}>{ageShort(facts.lastActivity, now, t("lan.seen.now"))}</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}
