// A running Claude's permission mode, as rows of the pane's ⋯ (StageHeader.tsx
// PaneMore): its name, then the five choices New session offers — Default,
// Auto, Accept edits, Plan and Skip permission checks — with the one the
// session runs in marked by the check the deck's other menus use. Drawn only
// for a Claude pane the deck started (use-terminal-session.ts deckClaude).
//
// THE LIST IS DATA. Each choice is one entry of PERMISSION_CHOICES, so a
// further one is one more entry, not a rework. The words are New session's own
// (MODE_CHOICES, SKIP_PERMISSIONS_MSG, SKIP_PERMISSIONS_HINT_MSG); this adds a
// name for the group and nothing else: no new row shape, chip or colour.
//
// A press does not decide anything: the stage does (what asks first, the
// restart), and the menu closes before it runs, as every row of it does.
import { useT } from "../../i18n";
import { permissionIdOf, type PermissionId } from "../../permission-mode";
import { CheckGlyph } from "../integration-glyphs";
import { KitIcon } from "../kit-icons";
import { MODE_CHOICES, SKIP_PERMISSIONS_HINT_MSG, SKIP_PERMISSIONS_MSG } from "./NewSessionPopover";
import type { MenuPick } from "./ChatMenu";

/** `label` and `title` are catalog keys. */
export interface PermissionChoice { id: PermissionId; label: string; title: string }

/** The group's name, a catalog key. */
export const PERMISSION_NAME_MSG = "board.stage.permission.name";

export const PERMISSION_CHOICES: readonly PermissionChoice[] = [
  ...MODE_CHOICES.map(c => ({ id: permissionIdOf({ permissionMode: c.value ?? undefined }), label: c.label, title: c.title })),
  { id: "skip", label: SKIP_PERMISSIONS_MSG, title: SKIP_PERMISSIONS_HINT_MSG },
];

export interface PermissionMenuView {
  /** The mode the session was started in; null when not known (after a
   *  reload), and then no row is marked. */
  current: PermissionId | null;
  /** A choice was pressed: the stage asks first where it must, then restarts. */
  choose(id: PermissionId): void;
}

export default function PermissionMenuRows({ view, pick }: { view: PermissionMenuView; pick: MenuPick }) {
  const t = useT();
  return (
    <div role="group" aria-label={t(PERMISSION_NAME_MSG)} data-permission-mode="">
      {/* The group's name leads with the lock, in the icon column of the rows
          around it; its five choices keep that column empty, so their words
          start where every row's words start (CCD-65). */}
      <span className="ts-more-size-name ts-perm-name" aria-hidden="true">
        <span className="ap-menu-ico" aria-hidden="true"><KitIcon name="lock" /></span>
        {t(PERMISSION_NAME_MSG)}
      </span>
      {PERMISSION_CHOICES.map(choice => {
        const on = choice.id === view.current;
        return (
          <button key={choice.id} type="button" role="menuitemradio" aria-checked={on} className="ap-menu-item ts-perm-row"
            data-mode={choice.id} title={t(choice.title)}
            onClick={() => pick(() => { if (!on) view.choose(choice.id); })}>
            <span className="ap-menu-ico" aria-hidden="true" />
            <span>{t(choice.label)}</span>
            {on && <span className="ts-perm-check"><CheckGlyph /></span>}
          </button>
        );
      })}
    </div>
  );
}
