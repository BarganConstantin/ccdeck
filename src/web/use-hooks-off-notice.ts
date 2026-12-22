// Saying, once, that Claude Code's hooks are turned off with
// `disableAllHooks`, which is why no session shows what it is doing.
//
// The server reports where it found the setting (`hooksOff`); this keeps the
// dismissal. It is remembered by layer, not as a flag, and cleared when the
// server later reports the setting gone — so somebody who turns hooks back on
// and off again is told again, and a layer that changes is told afresh.
import { useCallback, useEffect, useState } from "react";

import type { VersionInfo } from "./use-version-check";
import { readStored, writeStored } from "./storage";

const HOOKS_OFF_DISMISSED_KEY = "agent-dag.hooksOffNoticeDismissed";

export type HooksOff = NonNullable<VersionInfo["hooksOff"]>;

export interface HooksOffNotice {
  hooksOff: HooksOff | null;
  hooksOffOpen: boolean;
  dismissHooksOff: () => void;
}

export function useHooksOffNotice(version: VersionInfo | null): HooksOffNotice {
  const [dismissed, setDismissed] = useState<string>(() => readStored(HOOKS_OFF_DISMISSED_KEY) ?? "");
  const hooksOff = version?.hooksOff ?? null;
  // Only a reply that says so clears it: no reply yet (null version) is not
  // "turned back on".
  const reportedOff = version ? hooksOff != null : null;
  useEffect(() => {
    if (reportedOff !== false) return;
    if (!readStored(HOOKS_OFF_DISMISSED_KEY)) return;
    writeStored(HOOKS_OFF_DISMISSED_KEY, "");
    setDismissed("");
  }, [reportedOff]);
  const where = hooksOff?.where ?? null;
  const hooksOffOpen = where != null && dismissed !== where;
  const dismissHooksOff = useCallback(() => {
    if (!where) return;
    setDismissed(where);
    writeStored(HOOKS_OFF_DISMISSED_KEY, where);
  }, [where]);
  return { hooksOff, hooksOffOpen, dismissHooksOff };
}
