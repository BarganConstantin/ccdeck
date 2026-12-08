// Which provider's quota the Usage panel shows: Both, Claude or Codex. It sits
// in the panel's header where the title stood, in the Accounts panel's own
// segmented switch (same classes, same keys), and is drawn only on a deck with
// both CLIs. It changes the view and nothing else: the cost, tokens and period
// below are one figure for everything.
//
// Each segment wears its CLI's mark before the word, as the Accounts switch does;
// Both wears the two. The marks are decorative: the button's name is the word,
// and stays the word when a header too narrow for the three words keeps only
// the marks of the two not chosen (`fit`, use-segment-thumb.ts).
import { type KeyboardEvent } from "react";

import { useT } from "../i18n";
import { USAGE_VIEWS, type UsageView } from "../usage-prefs";
import { valueForKey } from "./AccountsSwitch";
import ProviderAvatar from "./ProviderAvatar";
import SegmentGroup from "./SegmentGroup";

interface Props {
  shown: UsageView;
  onPick: (view: UsageView) => void;
}

export default function UsageViewSwitch({ shown, onPick }: Props) {
  const t = useT();
  const names: Record<UsageView, string> = { both: t("usage.view.both"), claude: "Claude", codex: "Codex" };
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = valueForKey(USAGE_VIEWS, shown, event.key);
    if (!next) return;
    event.preventDefault();
    onPick(next);
    // The press re-renders the same buttons, so focus follows the checked one.
    const group = event.currentTarget;
    requestAnimationFrame(() => group.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus());
  };
  return (
    <SegmentGroup fit className="ap-sides up-view" role="radiogroup" aria-label={t("usage.view.label")} onKeyDown={move}>
      {USAGE_VIEWS.map(view => (
        <button key={view} type="button" className="ap-side" role="radio"
          aria-checked={view === shown} tabIndex={view === shown ? 0 : -1}
          aria-label={names[view]} onClick={() => onPick(view)}>
          {view === "both"
            ? <span className="ap-side-pair" aria-hidden="true"><ProviderAvatar provider="claude" decorative /><ProviderAvatar provider="codex" decorative /></span>
            : <ProviderAvatar provider={view} decorative />}
          <span className="ap-side-name">{names[view]}</span>
        </button>
      ))}
    </SegmentGroup>
  );
}
