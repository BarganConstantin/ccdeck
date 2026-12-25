// Codex's accounts, drawn by the same row, fold, warning and Auto-switch block
// as Claude's: the default account open with its bars and when it was read, the
// others behind one "Other accounts" row, each with a Switch, a press on a row
// opening its bars, a warning that explains itself, and a ⋯ menu for the rest.
// The two columns stay separate (CodexAccountsPanel.tsx) but are one design.
//
// What differs is what a Codex account is. It is a CODEX_HOME folder rather than
// a slot. Manual sharing explicitly warns about OAuth renewal across copies.
// codex-accounts.ts
// turns a profile and its reading into what the shared components read.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { codexLanAccounts, type SharedMark } from "../account-lan";
import type { LanAccount } from "../lan-types";
import { NONE_OPEN, allOpen, byAvailability, isOpen, toggleAll, toggleOne, type Openness } from "../other-accounts-order";
import { loadFoldOpen, saveFoldOpen } from "../accounts-prefs";
import { laneKey, toggleLane } from "../lane-open";
import { sentence } from "../account-issue";
import { isAutoArmed, pastThreshold } from "../account-fold";
import { codexHomeTitle } from "../auto-choice";
import { ALIAS_MAX_LENGTH } from "../alias-save";
import { PRODUCT } from "../brand";
import { type AutoStatus } from "../claude-accounts";
import {
  codexVoice, codexAccount, codexIssue, codexPeers, DEFAULT_READ_MS, nextReading, OTHER_READ_MS, readingFor, shownReading, signedOut,
  type CodexProfile, type ProfileQuota,
} from "../codex-accounts";
import { copyText } from "../copy-text";
import { useT } from "../i18n";
import { withKey } from "../single-key-shortcuts";
import { codexDefaultMoved } from "../use-quota";
import { useSingleKeyShortcuts } from "../use-single-key-shortcuts";
import { type Failure } from "../accounts-reload";
import { focusDropped } from "../panel-press";
import { usePanelClock } from "../use-panel-clock";
import { type Say, useSettingPost } from "../use-setting-post";
import { useRequestSlot } from "../use-request-slot";
import { useThresholdDraft } from "../use-threshold-draft";
import AccountIssuePopover, { WarnGlyph } from "./AccountIssuePopover";
import AccountProjectsModal from "./AccountProjectsModal";
import AccountRow from "./AccountRow";
import AddCodexAccountDialog from "./AddCodexAccountDialog";
import { randomId } from "../random-id";
import { DialogPresence } from "./Dialog";
import AnchoredPopover from "./AnchoredPopover";
import AutoSwitchPolicy from "./AutoSwitchPolicy";
import OtherAccounts from "./OtherAccounts";
import CodexShareDialog from "./CodexShareDialog";

/** A login that moved during a read answers again after the server's one-minute
 *  floor at the latest, so a few tries are enough and nothing runs for ever. */
const RETRY_MS = 15_000;
const RETRIES = 6;
type LiveSelection = { state: string; profileId?: string; requestedProfileId?: string; continuation?: string; reason?: string };
const liveFailureKey = (reason?: string) => reason === 'native_timeout' ? "codex.panel.liveSwitchTimeout"
  : reason === 'credential_file_unsafe' ? "codex.panel.liveSwitchPrivateLogin" : "codex.panel.liveSwitchFailed";

async function postJson(path: string, body: unknown): Promise<{ ok: boolean; status: number; reason?: string; id?: string; live?: LiveSelection }> {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null) as { ok?: boolean; reason?: string; id?: string; live?: LiveSelection } | null;
  return { ok: response.ok && result?.ok === true, status: response.status, reason: result?.reason, id: result?.id, live: result?.live };
}

export default function CodexProfilesSection({ onClose, switcher, onNotice, away = false, onLanAccounts, shared }: {
  onClose?: () => void;
  /** With both CLIs on this deck: the Claude/Codex switch, which stands where
   *  the title stands. The title stays for a reader, out of sight. */
  switcher?: ReactNode;
  /** Whether the default account needs attention, for the switch's dot. */
  onNotice?: (needs: boolean) => void;
  /** Local network has the column (#2472): the header and the accounts step
   *  aside, still mounted, the way Claude's do for the same view. */
  away?: boolean;
  /** This deck's Codex logins as Local network lists them, each time the
   *  roster changes them — for the share dialog both sides open. */
  onLanAccounts?: (accounts: LanAccount[]) => void;
  /** The Codex logins Local network offers, by their key, for the share mark
   *  a Claude row carries too (#2170). */
  shared?: ReadonlyMap<string, SharedMark>;
} = {}) {
  const t = useT();
  const singleKeys = useSingleKeyShortcuts();
  const { busy, claim, release, pressProps } = useRequestSlot();
  const nowSec = usePanelClock();
  const [profiles, setProfiles] = useState<CodexProfile[] | null>(null);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  // Told only when what Local network would list changed, not on every poll
  // that hands back the same roster.
  const lanList = useMemo(() => codexLanAccounts(profiles ?? []), [profiles]);
  const lanListKey = JSON.stringify(lanList);
  const lanRead = profiles != null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (lanRead) onLanAccounts?.(lanList); }, [lanRead, lanListKey, onLanAccounts]);
  const profileRequest = useRef(0);
  const profileRefreshes = useRef(0);
  const profileController = useRef<AbortController | null>(null);
  const quotaRequests = useRef(new Set<string>());
  const readFor = useRef(new Set<string>());
  const activeId = useRef<string | null>(null);
  /** When each account was last read, for the five-minute round of the others. */
  const readAt = useRef<Record<string, number>>({});
  const retries = useRef<Record<string, { count: number; timer?: ReturnType<typeof setTimeout> }>>({});
  const [error, setError] = useState(false);
  const [quotas, setQuotas] = useState<Record<string, ProfileQuota | null>>({});
  const revision = useRef(0);
  const [reloading, setReloading] = useState(false);
  /** The refusal a press left: on its row when `row` is set, else at the foot. */
  const [failure, setFailure] = useState<(Failure & { liveProfileId?: string }) | null>(null);
  /** The account a switch from this panel just landed on, said on its row. */
  const [switched, setSwitched] = useState<{ id: string; name: string; live: boolean } | null>(null);
  const [liveSelection, setLiveSelection] = useState<LiveSelection | null>(null);
  const [dismissedLiveFailure, setDismissedLiveFailure] = useState(false);
  /** What a copied command said, at the foot. */
  const [message, setMessage] = useState("");
  /** Which profile's ⋯ is open, how the keyboard came in, and which form it is. */
  const [menu, setMenu] = useState<null | { id: string; start: "first" | "last"; view: "menu" | "rename" }>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [menuError, setMenuError] = useState<string | null>(null);
  /** The share dialog, and for one opened from a row's ⋯, the row it starts
   *  with ticked and that ⋯, for focus to come back to. */
  const [transfer, setTransfer] = useState<null | { pick?: string; from?: string }>(null);
  /** The Projects report a row's ⋯ opened, and that ⋯, for focus to come back to. */
  const [projectsFor, setProjectsFor] = useState<null | { id: string; name: string; from: string }>(null);
  /** The Add / Sign in dialog: a new account, or one signed in again. */
  const [dialog, setDialog] = useState<null | { id?: string; label?: string; account?: string | null }>(null);
  /** The account whose Remove has been pressed once and is waiting for the second. */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  /** The "Other accounts" row: shut on a first run, then as the reader last
   *  left it on this side, kept apart from Claude's (accounts-prefs.ts). */
  const [restOpen, setRestOpen] = useState<boolean>(() => loadFoldOpen("codex"));
  useEffect(() => { saveFoldOpen("codex", restOpen); }, [restOpen]);
  /** Whose warning has its explanation open, and which control it hangs from. */
  const [issueOpen, setIssueOpen] = useState<{ id: string; anchor: string } | null>(null);
  // Local network took the column (#2472): a menu or a warning left open
  // would hang from a row that is no longer drawn.
  useEffect(() => { if (away) { setMenu(null); setIssueOpen(null); } }, [away]);
  const [openness, setOpenness] = useState<Openness>(NONE_OPEN);
  /** The default account's own press, apart from "Expand all", which speaks for
   *  the accounts behind the fold. */
  const [liveOpen, setLiveOpen] = useState<string[]>([]);
  const [auto, setAuto] = useState<AutoStatus | null>(null);

  /** Put focus back when a press took the control it was on: a switch replaces
   *  the row's button with the live dot. Only when it really fell. */
  const rescueFocus = useCallback((num: number | null) => {
    window.requestAnimationFrame(() => {
      if (!focusDropped(document.activeElement?.tagName ?? null)) return;
      const row = num == null ? null : document.getElementById(`ap-codex-more-${num}`);
      (row ?? document.querySelector<HTMLElement>(".codex-accounts-panel .ap-refresh"))?.focus();
    });
  }, []);

  const loadAuto = useCallback(async () => {
    try {
      const response = await fetch("/api/codex-auto");
      const status = await response.json() as AutoStatus | null;
      if (response.ok && status?.ok === true && status.settings) setAuto(status);
    } catch { /* the next round asks again */ }
  }, []);

  /** Every Auto-switch control's press. */
  const post = useCallback(async (body: Record<string, unknown>, tag: string, say: Say = setFailure) => {
    if (!claim(tag)) return null;
    say(null);
    try {
      const response = await fetch("/api/codex-auto", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const out = await response.json().catch(() => null) as (AutoStatus & { reason?: string }) | null;
      if (out?.ok) setAuto(out);
      else say({ text: t("codex.panel.settingNotSaved") });
      return out;
    } catch {
      say({ text: t("codex.panel.unreachable") });
      return null;
    } finally { release(); }
  }, [claim, release, t]);

  // What is pressed inside the Auto-switch popover says its refusal inside it.
  const { settingFailure, settingPost, clearSettingFailure } = useSettingPost(post);
  const {
    threshold, thresholdPick, thresholdCtl, thresholdSaved, thresholdRef, thresholdSaveRef,
    thresholdCustom, thresholdRefusal, thresholdFieldRef,
    proposeThreshold, typeThreshold, cancelThreshold, leaveThreshold, doThreshold,
  } = useThresholdDraft({ auto, post: settingPost, load: loadAuto });

  async function refreshProfiles(signal = profileController.current?.signal): Promise<CodexProfile[] | undefined> {
    if (signal?.aborted) return undefined;
    const request = ++profileRequest.current;
    profileRefreshes.current++;
    try {
      const response = await fetch("/api/codex-profiles", { signal });
      if (!response.ok) throw new Error("Unable to load Codex profiles");
      const result = await response.json() as { profiles: CodexProfile[]; revision?: number; live?: LiveSelection };
      if (!Array.isArray(result.profiles)) throw new Error("Invalid Codex profiles response");
      if (signal?.aborted || request !== profileRequest.current) return undefined;
      setProfiles(result.profiles);
      if (result.live) {
        setLiveSelection(result.live);
        const recovered = result.live.state === 'applied' ? result.live.profileId
          : result.live.state === 'waiting' ? result.live.requestedProfileId : null;
        if (recovered) setFailure(previous => previous?.liveProfileId === recovered ? null : previous);
      }
      revision.current = result.revision ?? 0;
      setError(false);
      return result.profiles;
    } finally { profileRefreshes.current--; }
  }

  useEffect(() => {
    if (!['waiting', 'switching'].includes(liveSelection?.state ?? '') && liveSelection?.continuation !== 'waiting') return;
    const timer = setInterval(() => {
      if (profileRefreshes.current === 0) void refreshProfiles().catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [liveSelection?.state, liveSelection?.continuation]);

  /** Read one profile's numbers. `auto` is the first read of a login and shows
   *  that it is reading; `poll` keeps what is on screen until the new one lands.
   *  An answer that the login moved during the read is not a state to show, so it
   *  is asked again until the login has settled. */
  async function checkQuota(id: string, mode: "auto" | "poll" = "poll") {
    if (quotaRequests.current.has(id)) return;
    quotaRequests.current.add(id);
    if (mode === "auto") setQuotas(current => ({ ...current, [id]: null }));
    let value: ProfileQuota;
    try {
      const response = await fetch(`/api/codex-profile-quota?id=${encodeURIComponent(id)}`);
      if (!response.ok) throw new Error("Quota unavailable");
      value = await response.json() as ProfileQuota;
    } catch {
      value = { ok: false, reason: "fetch_error" };
    } finally { quotaRequests.current.delete(id); }
    readAt.current[id] = Date.now();
    setQuotas(current => ({ ...current, [id]: nextReading(current[id], value) }));
    const retry = retries.current[id] ?? { count: 0 };
    clearTimeout(retry.timer);
    if (value.reason !== "profile_changed") { delete retries.current[id]; return; }
    if (retry.count >= RETRIES) return;
    retries.current[id] = { count: retry.count + 1, timer: setTimeout(() => void checkQuota(id), RETRY_MS) };
  }

  useEffect(() => {
    const controller = new AbortController();
    profileController.current = controller;
    const load = () => {
      if (controller.signal.aborted || profileRefreshes.current > 0) return;
      const request = profileRequest.current + 1;
      void loadAuto();
      return refreshProfiles(controller.signal).catch(() => {
        if (!controller.signal.aborted && request === profileRequest.current) setError(true);
      });
    };
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      controller.abort(); profileRequest.current++; clearInterval(timer);
      for (const retry of Object.values(retries.current)) clearTimeout(retry.timer);
    };
  }, []);

  // Every profile is read once as it appears, and again when its login changes,
  // so the numbers are there before anyone asks.
  useEffect(() => {
    if (!profiles) return;
    for (const profile of profiles) {
      const key = `${profile.id}:${profile.identityVersion}`;
      if (profile.available === false || profile.hidden || readFor.current.has(key)) continue;
      readFor.current.add(key);
      void checkQuota(profile.id, "auto");
    }
    // A switch's note lasts while the account it landed on is the default.
    setSwitched(note => note && profiles.some(p => p.id === note.id && p.active) ? note : null);
    // From here or from Auto-switch, the Usage panel follows the default.
    const active = profiles.find(p => p.active)?.id ?? null;
    if (activeId.current && active && active !== activeId.current) codexDefaultMoved();
    activeId.current = active;
  }, [profiles]);

  // The default account, the one being spent, each minute, and the rest every
  // five, so the row that says where to go next is not an hour old.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const profile of profilesRef.current ?? []) {
        if (profile.available === false || profile.hidden) continue;
        if (profile.active || now - (readAt.current[profile.id] ?? 0) >= OTHER_READ_MS) void checkQuota(profile.id);
      }
    }, DEFAULT_READ_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!confirmRemove) return;
    const timer = setTimeout(() => setConfirmRemove(null), 4000);
    return () => clearTimeout(timer);
  }, [confirmRemove]);
  useEffect(() => { if (!menu) { setConfirmRemove(null); setMenuError(null); } }, [menu]);

  const roster = (profiles ?? []).map((profile, index) => {
    const reading = readingFor(profile, quotas[profile.id]);
    return {
      profile, reading,
      account: codexAccount(profile, index + 1, reading, { nowMs: nowSec * 1000, heldOut: auto?.heldOut }, t),
      issue: codexIssue(profile, reading, profiles ?? [], t),
    };
  });
  type Row = (typeof roster)[number];
  // Codex's own home, hidden while it is signed out and unused: numbered where
  // it stands, so every other row keeps its number, and drawn nowhere. Any
  // row's ⋯ shows it again.
  const rows = roster.filter(row => !row.profile.hidden);
  const hiddenRow = roster.find(row => row.profile.hidden);
  const nameOf = (row: Row) => row.account.alias ?? row.account.email ?? t("codex.peer.account", { n: row.account.num });
  const head = rows.find(row => row.profile.active) ?? rows[0];
  const needsAttention = head?.issue?.tone === "warn";
  const rosterRead = profiles !== null;
  useEffect(() => { if (rosterRead) onNotice?.(needsAttention); }, [onNotice, needsAttention, rosterRead]);
  const others = rows.filter(row => row !== head);
  const otherAccounts = others.map(row => row.account);
  // Usable accounts first, the best first inside each group — the Claude
  // column's rule (internal #94, other-accounts-order.ts byAvailability), with
  // this column's own issue saying whether a switch reaches the account.
  const rest = byAvailability(otherAccounts, a => {
    const row = others.find(r => r.account === a);
    return { reachable: !a.disabled && !row?.issue?.blocksSwitch, rateLimited: row?.issue?.kind === "rate" };
  }, nowSec).map(a => others.find(row => row.account === a) as Row);
  const rowOf = (id: string | undefined) => rows.find(row => row.profile.id === id);
  const rowBoundary = (id: string) => restOpen && rest.some(row => row.profile.id === id) ? "ap-codex-rest-list" : "ap-codex-scroll";

  const reload = async () => {
    setReloading(true);
    try {
      await Promise.all([
        refreshProfiles(), loadAuto(),
        ...(profiles ?? []).filter(profile => profile.available !== false && !profile.hidden).map(profile => checkQuota(profile.id)),
      ]);
    } catch { setError(true); }
    finally { setReloading(false); }
  };

  const doSwitch = async (num: number, name: string) => {
    const profile = rows.find(row => row.account.num === num)?.profile;
    if (!profile || !claim(`switch-${num}`)) return;
    setFailure(null);
    setDismissedLiveFailure(false);
    setSwitched(null);
    setMessage("");
    try {
      const out = await postJson("/api/codex-profile-select", { id: profile.id, expectedRevision: revision.current, operationId: randomId() });
      if (out.ok) {
        if (out.live) setLiveSelection(out.live);
        if (out.live?.state === 'failed') setFailure({ text: t(liveFailureKey(out.live.reason)), row: num, liveProfileId: profile.id });
        else setSwitched({ id: profile.id, name, live: out.live?.state === 'applied' });
      }
      else {
        const conflict = ["selection_conflict", "operation_conflict", "selection_busy"].includes(out.reason ?? "");
        setFailure({ text: conflict ? t("codex.panel.switchConflict") : t("codex.panel.switchFailed"), row: num });
      }
      await refreshProfiles().catch(() => setError(true));
    } catch {
      setFailure({ text: t("codex.panel.unreachable"), row: num });
    } finally {
      release();
      rescueFocus(num);
    }
  };

  /** Make an account for the dialog, and read the roster again so it is listed.
   *  It has no name of its own: it is called by its email once it is signed in.
   *  Resolves its id, or null when the deck refused. */
  async function createProfile(): Promise<string | null> {
    try {
      const out = await postJson("/api/codex-profile-add", { expectedRevision: revision.current, operationId: randomId() });
      if (!out.ok || !out.id) return null;
      await refreshProfiles().catch(() => setError(true));
      return out.id;
    } catch { return null; }
  }

  async function removeProfile(id: string): Promise<boolean> {
    const out = await postJson("/api/codex-profile-remove", { id, expectedRevision: revision.current, operationId: randomId() }).catch(() => null);
    readFor.current.clear();
    setQuotas(current => { const { [id]: _gone, ...left } = current; return left; });
    await refreshProfiles().catch(() => setError(true));
    return out?.ok === true;
  }

  /** A sign-in landed on `into`, already here: its row takes the login, and the
   *  account made for the sign-in goes. Every row is read again afterwards. */
  async function replaceLogin(id: string, into: string): Promise<boolean> {
    const out = await postJson("/api/codex-profile-replace-login", { id, into, expectedRevision: revision.current }).catch(() => null);
    if (!out?.ok) return false;
    readFor.current.clear();
    setQuotas(current => { const { [id]: _gone, ...left } = current; return left; });
    await refreshProfiles().catch(() => setError(true));
    return true;
  }

  /** Two presses within four seconds, like Claude's Remove: the first arms it. */
  async function pressRemove(id: string, num: number) {
    if (confirmRemove !== id) { setConfirmRemove(id); return; }
    if (!claim(`rm-${num}`)) return;
    setConfirmRemove(null);
    try {
      if (await removeProfile(id)) {
        setMenu(null);
        setMessage(t("codex.panel.removed"));
        rescueFocus(null);
      } else setMenuError(t("codex.panel.removeFailed"));
    } finally { release(); }
  }

  /** Hide Codex's own home's row, or show it again. Only the deck's note about
   *  the row changes: nothing in that folder is touched. */
  async function setHidden(row: Row, hidden: boolean, num: number) {
    if (!claim(`${hidden ? "hide" : "show"}-${num}`)) return;
    setMenuError(null);
    try {
      const out = await postJson("/api/codex-profile-hide", { id: row.profile.id, hidden }).catch(() => null);
      if (!out?.ok) { setMenuError(t(hidden ? "codex.panel.hideFailed" : "codex.panel.showFailed")); return; }
      await refreshProfiles().catch(() => setError(true));
      setMenu(null);
      if (hidden) {
        setMessage(t("codex.panel.hidden", { name: nameOf(row) }));
        rescueFocus(null);
      } else {
        // Back where it stood, behind the fold, which opens to show it. Focus
        // stays with the ⋯ it was chosen from.
        setMessage("");
        setRestOpen(true);
        rescueFocus(num);
      }
    } finally { release(); }
  }

  async function saveAlias(profile: CodexProfile, num: number) {
    const name = aliasDraft.trim();
    if (name === (profile.managedLabel ?? "")) { setMenu(null); return; }
    if (!claim(`alias-${num}`)) return;
    setMenuError(null);
    try {
      const out = await postJson("/api/codex-profile-rename", { id: profile.id, label: name, expectedRevision: revision.current }).catch(() => null);
      if (out?.ok) { await refreshProfiles().catch(() => setError(true)); setMenu(null); rescueFocus(num); }
      else setMenuError(out?.reason === "invalid_label" ? t("codex.panel.badName") : t("codex.panel.renameFailed"));
    } finally { release(); }
  }

  async function copyCommand(url: string, done: string) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Unavailable");
      const result = await response.json() as { command: string };
      setMessage(await copyText(result.command) ? done : result.command);
    } catch { setMessage(t("codex.panel.commandFailed")); }
  }

  const openMenu = (id: string, start: "first" | "last" = "first") => {
    setIssueOpen(null);
    setMenu({ id, start, view: "menu" });
  };
  const openIssue = (id: string, anchor: string) => {
    setMenu(null);
    setIssueOpen(open => open?.anchor === anchor ? null : { id, anchor });
  };
  const closeIssue = (refocus = false) => {
    if (refocus && issueOpen) document.getElementById(issueOpen.anchor)?.focus();
    setIssueOpen(null);
  };
  const signIn = (profile: CodexProfile) => setDialog({ id: profile.id, label: profile.label, account: profile.account });

  /** One account's row, drawn the same above the fold and behind it. */
  const voice = codexVoice(t);
  const pendingSwitch = ['waiting', 'switching'].includes(liveSelection?.state ?? '');
  const usingAccount = profiles?.find(profile => profile.id === liveSelection?.profileId)?.label;
  const liveNote = liveSelection?.continuation === 'manual_required' ? t(liveSelection.reason === "native_model_unavailable" ? "codex.row.chooseModel" : "codex.row.continueUnconfirmed")
    : pendingSwitch ? (usingAccount && liveSelection?.profileId !== liveSelection?.requestedProfileId
      ? t("codex.row.switchWaitingUsing", { account: usingAccount }) : t("codex.row.switchWaiting"))
    : liveSelection?.continuation === 'waiting' ? t("codex.row.childrenResuming") : null;
  const accountRow = ({ profile, reading, account: a, issue }: Row) => {
    const plan = shownReading(reading)?.plan;
    const reads = quotas[profile.id] === null || reading?.reason === "profile_changed";
    // Two profiles signed in to one account are one login on the network, and
    // both rows say it is offered.
    const mark = profile.lan ? shared?.get(profile.lan.key) : undefined;
    return (
      <AccountRow key={profile.id} a={a} nowSec={nowSec} issueOverride={issue}
        lan={mark ? { sharedTo: mark.to, sharedInUse: mark.inUse } : undefined}
        home={auto?.homeId === profile.id ? codexHomeTitle(a, !signedOut(profile), !!auto.enabled, t) : null}
        voice={{
          ...voice,
          // Only a live switch still under way, or one that needs a hand: a
          // switch that took is the row's own dot, as on Claude's side.
          switched: pendingSwitch ? undefined : liveNote ?? undefined,
          readPlan: plan ? t("codex.row.readPlanNamed", { plan: sentence(plan), rest: voice.readPlan ?? "" }) : voice.readPlan,
          waiting: reads ? t("codex.row.reading") : undefined,
          noReading: t("codex.row.notChecked"),
        }}
        // Codex says the plan of every account it has read, so every row says
        // it, before the reset.
        planLabel={plan ? sentence(plan) : null}
        opened={a.active ? liveOpen.includes(laneKey(a)) : isOpen(openness, a)}
        onToggleLanes={() => (a.active ? setLiveOpen(o => toggleLane(o, a)) : setOpenness(o => toggleOne(o, a)))}
        busy={busy} pressProps={pressProps} onSwitch={doSwitch}
        menuOpen={menu?.id === profile.id} onOpenMenu={(_, start) => openMenu(profile.id, start)} onCloseMenu={() => setMenu(null)}
        refusal={failure?.row === a.num ? failure : !dismissedLiveFailure && liveSelection?.state === 'failed' && liveSelection.requestedProfileId === profile.id
          ? { text: t(liveFailureKey(liveSelection.reason)), row: a.num } : null} onDismissRefusal={() => { setFailure(null); setDismissedLiveFailure(true); }}
        onSignIn={() => signIn(profile)}
        switchedHere={liveSelection?.state !== 'failed' && (switched?.id === profile.id || (pendingSwitch && liveSelection?.requestedProfileId === profile.id)
          || (['manual_required', 'waiting'].includes(liveSelection?.continuation ?? '') && profile.active === true))} swapped={null} displaced={undefined}
        issueExpanded={issueOpen?.anchor === `ap-codex-issue-${a.num}`} onOpenIssue={(_, anchor) => openIssue(profile.id, anchor)} />
    );
  };

  const policyBlock = auto?.ok ? (
    <AutoSwitchPolicy auto={auto} threshold={threshold} thresholdPick={thresholdPick}
      thresholdCtl={thresholdCtl} thresholdSaved={thresholdSaved}
      thresholdRef={thresholdRef} thresholdSaveRef={thresholdSaveRef}
      thresholdCustom={thresholdCustom} thresholdRefusal={thresholdRefusal} thresholdFieldRef={thresholdFieldRef}
      proposeThreshold={proposeThreshold} typeThreshold={typeThreshold}
      cancelThreshold={cancelThreshold} leaveThreshold={leaveThreshold} doThreshold={doThreshold}
      pressProps={pressProps} post={post} settingPost={settingPost}
      settingFailure={settingFailure} clearSettingFailure={clearSettingFailure}
      load={loadAuto} boundaryId="ap-codex-scroll" />
  ) : null;

  const credentialTimedOut = liveSelection?.state === 'failed' && liveSelection.reason === 'native_timeout';
  const reconnectRow = liveSelection?.state === 'external_change' || credentialTimedOut ? rows.find(row => row.profile.active) : undefined;
  const menuRow = rowOf(menu?.id);
  const issueRow = rowOf(issueOpen?.id);
  return (
    <>
      {!away && (<>
      <div className="ap-header">
        <h2 className={switcher ? "vis-hidden" : undefined}>{t("codex.panel.title")}</h2>
        {switcher}
        {/* Claude's four, in Claude's order (AccountsHeader.tsx): + to add or
            paste one shared, ↗ to share several, reload, close. Import was an
            icon of its own here; it is the + dialog's Paste a share tab now, as
            on Claude's side, and ↗ is drawn only when there is a login to send. */}
        <div className="ap-header-right">
          <button type="button" className="glyph-btn ap-add" aria-label={t("codex.panel.add")} title={t("codex.panel.addTitle")}
            aria-haspopup="dialog" onClick={() => setDialog({})}>
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
              <path d="M7 2.2v9.6M2.2 7h9.6" />
            </svg>
          </button>
          {rows.some(row => !signedOut(row.profile)) && (
            <button type="button" className="glyph-btn" aria-label={t("codex.share.title")} title={t("accounts.header.shareTip", { product: PRODUCT })}
              aria-haspopup="dialog" onClick={() => setTransfer({})}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3.3 10.7L10.7 3.3" />
                <path d="M5.5 3.3h5.2v5.2" />
              </svg>
            </button>
          )}
          <button type="button" className="glyph-btn ap-refresh" aria-label={t("codex.panel.reload")} title={t("codex.panel.reloadTitle")}
            {...pressProps("reload", reloading)} onClick={() => void reload()}>
            <svg className="refresh-glyph" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M11.6 6.2A4.8 4.8 0 1 0 11 9.6" />
              <path d="M11.9 2.6v3.7h-3.6" />
            </svg>
          </button>
          {onClose && (
            <button type="button" className="glyph-btn" aria-label={t("codex.panel.close")} title={withKey(t("accounts.close"), "A", singleKeys)} onClick={onClose}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
                <path d="M3.4 3.4l7.2 7.2M10.6 3.4l-7.2 7.2" />
              </svg>
            </button>
          )}
        </div>
      </div>
      <div className="ap-scroll" id="ap-codex-scroll">
        <section className="ap-codex" aria-label={t("codex.panel.profiles")}>
          {profiles === null ? (
            error ? (
              <div className="ap-empty" role="alert">
                <span>{t("codex.panel.loadFailed")}</span>
                <span className="ap-hint">{t("codex.panel.keepsTrying")}</span>
                <button type="button" className="ap-fix" {...pressProps("reload", reloading)}
                  onClick={() => void reload().then(() => rescueFocus(null))}>{reloading ? t("codex.panel.trying") : t("codex.panel.tryAgain")}</button>
              </div>
            ) : <div className="ap-empty">{t("codex.panel.checking")}</div>
          ) : (
            <>
              {error && <p role="alert" className="ap-codex-hint">{t("codex.panel.refreshFailed")}</p>}
              {pendingSwitch && liveNote && <p role="status" className="ap-codex-hint">{liveNote}</p>}
              {reconnectRow && <div className="ap-empty" role="status">
                {!credentialTimedOut && <span>{t("codex.panel.liveControlPaused")}</span>}
                <button type="button" className="ap-fix" {...pressProps(`switch-${reconnectRow.account.num}`)}
                  onClick={() => void doSwitch(reconnectRow.account.num, reconnectRow.profile.label ?? reconnectRow.profile.id)}>
                  {t(credentialTimedOut ? "codex.panel.retrySelected" : "codex.panel.reconnectSelected")}
                </button>
              </div>}
              {/* The default account's trouble, once, above the list: every new
                  session starts on it, so it is the column's news. */}
              {head?.issue?.tone === "warn" && (
                <div className="ap-notice">
                  <button type="button" id="ap-codex-notice" className="ap-issue" data-tone="warn"
                    aria-haspopup="dialog" aria-expanded={issueOpen?.anchor === "ap-codex-notice"}
                    aria-controls={issueOpen?.anchor === "ap-codex-notice" ? "ap-issue-pop" : undefined}
                    onClick={() => openIssue(head.profile.id, "ap-codex-notice")}>
                    <WarnGlyph />
                    <span className="ap-issue-text">{t("codex.panel.needsAttention")}</span>
                  </button>
                  {head.issue.fix && (
                    <button type="button" className="ap-notice-fix" onClick={() => signIn(head.profile)}
                      title={t("codex.panel.signInTitle")}>
                      {t("codex.panel.signIn")}
                    </button>
                  )}
                </div>
              )}
              <ul className="ap-list">{head && accountRow(head)}</ul>
              {rest.length > 0 && (
                <OtherAccounts idPrefix="codex-"
                  peers={codexPeers(rest, nowSec, t)}
                  strained={head ? pastThreshold(head.account, threshold, nowSec) : false}
                  armed={isAutoArmed(auto)}
                  threshold={auto?.ok ? threshold : null}
                  open={restOpen}
                  onToggle={() => setRestOpen(open => !open)}
                  allOpen={allOpen(openness, rest.map(row => row.account))}
                  onToggleAll={() => setOpenness(o => toggleAll(o, rest.map(row => row.account)))}
                />
              )}
              {rest.length > 0 && restOpen && (
                <div className="ap-rest-panel" id="ap-codex-rest-panel">
                  <ul className="ap-list ap-others" id="ap-codex-rest-list">{rest.map(accountRow)}</ul>
                </div>
              )}
              {/* UNDER THE ROSTER IT IS ABOUT, fold open or shut, through the
                  same component as Claude's: its state and its threshold are
                  readable without opening anything. */}
              {policyBlock}
              {failure && failure.row == null && (
                <div className="ap-failure" role="alert">
                  <span className="ap-failure-text">{failure.text}</span>
                  <button type="button" className="ap-failure-x" onClick={() => setFailure(null)}
                    aria-label={t("codex.panel.dismiss")} title={t("codex.panel.dismissTitle")}>×</button>
                </div>
              )}
              {message && <p className="ap-codex-hint" role="status">{message}</p>}
            </>
          )}
        </section>
      </div>
      </>)}
      <div className="vis-hidden" role="status" aria-atomic="true">
        {switched ? t("codex.panel.nowActive", { name: switched.name }) : ""}
      </div>
      {menu && menuRow && (() => {
        const row = menuRow;
        const { profile, account: a } = row;
        const titleId = `ap-codex-pop-title-${a.num}`;
        const refusal = menuError && <p className="ap-pop-error" role="alert">{menuError}</p>;
        const choose = (run: () => void) => () => { setMenu(null); run(); };
        return (
          <AnchoredPopover anchorId={`ap-codex-more-${a.num}`} boundaryId={rowBoundary(profile.id)} id={`ap-codex-menu-${a.num}`}
            className="ap-pop" role={menu.view === "menu" ? "menu" : "dialog"}
            labelledBy={menu.view === "menu" ? `ap-codex-more-${a.num}` : titleId} start={menu.start} onClose={() => setMenu(null)}>
            {menu.view === "menu" && (
              <>
                <button type="button" role="menuitem" className="ap-menu-item"
                  onClick={() => { setAliasDraft(profile.managedLabel ?? ""); setMenuError(null); setMenu({ ...menu, view: "rename" }); }}>{t("codex.menu.rename")}</button>
                <button type="button" role="menuitem" className="ap-menu-item"
                  title={signedOut(profile) ? t("codex.menu.signInTitle") : t("codex.menu.replaceTitle")}
                  onClick={choose(() => signIn(profile))}>{signedOut(profile) || profile.metadataUnavailable ? t("codex.menu.signIn") : t("codex.menu.signInAgain")}</button>
                <button type="button" role="menuitem" className="ap-menu-item"
                  title={t("codex.menu.copyLaunchTitle")}
                  onClick={choose(() => void copyCommand(`/api/codex-profile-launch?id=${encodeURIComponent(profile.id)}`, t("codex.panel.launchCopied")))}>{t("codex.menu.copyLaunch")}</button>
                {/* Share, as Claude's ⋯ has it: the header's share dialog with
                    this row ticked, for a row with a login to share. */}
                {!signedOut(profile) && (
                  <button type="button" role="menuitem" className="ap-menu-item" aria-haspopup="dialog"
                    title={t("codex.menu.shareTip", { product: PRODUCT })}
                    onClick={choose(() => setTransfer({ pick: profile.id, from: `ap-codex-more-${a.num}` }))}>{t("accounts.menu.share")}</button>
                )}
                {/* Where this account worked, per project: Claude's report,
                    read from Codex's own logs in this account's folder. A
                    full dialog, so the menu closes behind it. After Share, in
                    Claude's order. */}
                <button type="button" role="menuitem" className="ap-menu-item" aria-haspopup="dialog"
                  title={t("accounts.menu.projectsTip")}
                  onClick={choose(() => setProjectsFor({ id: profile.id, name: a.alias ?? a.email ?? t("codex.peer.account", { n: a.num }), from: `ap-codex-more-${a.num}` }))}>{t("accounts.menu.projects")}</button>
                {(!a.active || a.disabled) && (
                  <button type="button" role="menuitem" className="ap-menu-item"
                    {...pressProps(`rot-${a.num}`)}
                    title={a.disabled ? t("codex.menu.putBackTitle") : t("codex.menu.holdOutTitle")}
                    onClick={() => void post({ action: "account", id: profile.id, enabled: a.disabled }, `rot-${a.num}`).then(out => { if (out?.ok) setMenu(null); })}
                  >{a.disabled ? t("codex.menu.putBack") : t("codex.menu.holdOut")}</button>
                )}
                {/* Home, as Claude's ⋯ has it: set with Auto-switch on or off —
                    a tick reads it only while the switch is on — and removed
                    whenever there is one, the one way to undo the row's ⌂. */}
                {auto?.ok && (
                  <button type="button" role="menuitem" className="ap-menu-item"
                    {...pressProps(`home-${a.num}`)}
                    title={auto.homeId === profile.id ? t("accounts.menu.removeHomeTip") : t("codex.menu.setHomeTip")}
                    onClick={() => void post({ action: "home", id: auto.homeId === profile.id ? null : profile.id }, `home-${a.num}`)
                      .then(out => { if (out?.ok) setMenu(null); })}
                  >{auto.homeId === profile.id ? t("accounts.menu.removeHome") : t("accounts.menu.setHome")}</button>
                )}
                {a.active && (
                  <>
                    <button type="button" role="menuitem" className="ap-menu-item"
                      title={t("codex.menu.enableTerminalTitle")}
                      onClick={choose(() => void copyCommand("/api/codex-terminal-command?action=install", t("codex.panel.commandCopied")))}>{t("codex.menu.enableTerminal")}</button>
                    <button type="button" role="menuitem" className="ap-menu-item"
                      onClick={choose(() => void copyCommand("/api/codex-terminal-command?action=uninstall", t("codex.panel.commandCopied")))}>{t("codex.menu.removeTerminal")}</button>
                  </>
                )}
                {/* A hidden row has no ⋯ of its own, so every row's brings it
                    back. Only while one is hidden. */}
                {hiddenRow && (
                  <button type="button" role="menuitem" className="ap-menu-item"
                    {...pressProps(`show-${a.num}`)}
                    title={t("codex.menu.showTitle")}
                    onClick={() => void setHidden(hiddenRow, false, a.num)}>{t("codex.menu.show", { name: nameOf(hiddenRow) })}</button>
                )}
                {/* Codex's own home has no Remove: it is Codex's sign-in folder,
                    not one the deck made. Where Remove stands on the others, it
                    says so, and offers Hide while it is signed out and unused. */}
                {profile.codexOwnHome && !profile.managed && (
                  <>
                    <div role="separator" className="ap-menu-sep" />
                    {profile.hideable && !a.active && auto?.homeId !== profile.id && (
                      <button type="button" role="menuitem" className="ap-menu-item"
                        {...pressProps(`hide-${a.num}`)}
                        title={t("codex.menu.hideTitle")}
                        onClick={() => void setHidden(row, true, a.num)}>{t("codex.menu.hide")}</button>
                    )}
                    <button type="button" role="menuitem" className="ap-menu-item ap-menu-note" aria-disabled="true">
                      {t("codex.menu.notRemovable", { product: PRODUCT })}
                    </button>
                  </>
                )}
                {profile.managed && (
                  <>
                    <div role="separator" className="ap-menu-sep" />
                    <button type="button" role="menuitem"
                      className={`ap-menu-item danger${confirmRemove === profile.id ? " armed" : ""}`}
                      {...pressProps(`rm-${a.num}`)}
                      aria-label={confirmRemove === profile.id ? t("codex.menu.confirmRemove") : undefined}
                      title={confirmRemove === profile.id
                        ? t("codex.menu.removeArmedTitle")
                        : t("codex.menu.removeTitle")}
                      onClick={() => void pressRemove(profile.id, a.num)}
                    >{busy === `rm-${a.num}` ? t("codex.menu.removing") : confirmRemove === profile.id ? t("codex.menu.confirm") : t("codex.menu.remove")}</button>
                  </>
                )}
                {refusal}
              </>
            )}
            {menu.view === "rename" && (
              <form className="ap-pop-form" onSubmit={event => { event.preventDefault(); void saveAlias(profile, a.num); }}>
                <label className="ap-pop-title" id={titleId} htmlFor={`ap-codex-alias-${a.num}`}>{t("codex.menu.renameTitle")}</label>
                <input id={`ap-codex-alias-${a.num}`} className="ap-manage-input" type="text" value={aliasDraft}
                  onChange={event => setAliasDraft(event.target.value)} maxLength={ALIAS_MAX_LENGTH}
                  placeholder={t("codex.menu.renamePlaceholder")} spellCheck={false} autoComplete="off" autoFocus
                  onFocus={event => event.currentTarget.select()} />
                {refusal}
                <div className="ap-pop-actions">
                  <button type="button" className="btn" onClick={() => setMenu(null)}>{t("codex.menu.cancel")}</button>
                  <button type="submit" className="btn primary" {...pressProps(`alias-${a.num}`)}
                    title={t("codex.menu.saveTitle")}>{busy === `alias-${a.num}` ? "…" : t("codex.menu.save")}</button>
                </div>
              </form>
            )}
          </AnchoredPopover>
        );
      })()}
      {issueOpen && issueRow?.issue && (
        <AccountIssuePopover anchorId={issueOpen.anchor}
          boundaryId={issueOpen.anchor === "ap-codex-notice" ? "ap-codex-scroll" : rowBoundary(issueRow.profile.id)}
          issue={issueRow.issue}
          who={issueRow.account.alias ?? issueRow.account.email ?? t("codex.peer.account", { n: issueRow.account.num })}
          fetchedAt={issueRow.account.fetchedAt} nowSec={nowSec}
          onClose={closeIssue} onSignIn={() => signIn(issueRow.profile)} />
      )}
      {/* Under the name the row has now; an account gone from a roster that
          was read takes its report with it, as Claude's does. */}
      <DialogPresence when={projectsFor}>{projectsFor => {
        const row = rowOf(projectsFor.id);
        if (profiles && !row) return null;
        return (
          <AccountProjectsModal codexId={projectsFor.id}
            name={row ? row.account.alias ?? row.account.email ?? t("codex.peer.account", { n: row.account.num }) : projectsFor.name}
            returnFocusTo={() => document.getElementById(projectsFor.from)}
            onClose={() => setProjectsFor(null)} />
        );
      }}</DialogPresence>
      <DialogPresence when={transfer}>{transfer => (
        <CodexShareDialog initial={transfer.pick ? [transfer.pick] : undefined}
          returnFocusTo={transfer.from ? () => document.getElementById(transfer.from!) : undefined}
          profiles={profiles ?? []} onClose={() => setTransfer(null)} />
      )}</DialogPresence>
      <DialogPresence when={dialog}>
        {d => (
        <AddCodexAccountDialog
          profile={d.id && d.label ? { id: d.id, label: d.label, account: d.account } : undefined}
          onCreate={createProfile}
          onCopyCommand={id => void copyCommand(`/api/codex-profile-login?id=${encodeURIComponent(id)}`, t("codex.panel.commandCopied"))}
          onSignedIn={async id => {
            readFor.current.clear();
            const roster = await refreshProfiles().catch(() => { setError(true); return undefined; });
            const signedIn = roster?.find(profile => profile.id === id);
            if (signedIn?.active) codexDefaultMoved();
            const other = roster?.find(profile => profile.id === signedIn?.sameAccountAs);
            return { account: signedIn?.account ?? null, repeats: other ? { id: other.id, name: other.account ?? other.label } : null };
          }}
          onReplace={replaceLogin}
          onDiscard={removeProfile}
          revision={revision.current}
          onImported={() => { void refreshProfiles().catch(() => setError(true)); }}
          onClose={() => { setDialog(null); void refreshProfiles().catch(() => setError(true)); }}
        />
        )}
      </DialogPresence>
    </>
  );
}
