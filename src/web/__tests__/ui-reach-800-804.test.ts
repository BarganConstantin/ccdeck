// Five ways the interface offered a behaviour without offering its control.
//
//   #800  the session list had no control on screen at all — only the L key
//   #801  the Notifications switch said "on" while the browser had never
//         been asked, and the ask lived behind a button that only appears
//         while a session is already stuck
//   #802  the empty hero told a --scope/--workspace user to run an agent in
//         "any folder", which is the one thing that cannot work for them
//   #803  a failed write was captioned "Could not read" and erased by the
//         read poll ten seconds later
//   #804  the deck restarted its own server by default, with the switch that
//         stops it only inside a banner that can be dismissed
//
// None of these has a wrong value anywhere; each is a control and a behaviour
// that were gated on different things. Where the rule is a pure function it is
// called — emptyScope and autoRestartStep both are — and where it lives in JSX
// the source is read, which is what this suite can reach without a DOM.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { emptyScope } from "../scope";
import { autoRestartStep } from "../restart";
import { ACCOUNT_NOTIFY_NOTE_MSG, ACCOUNT_NOTIFY_VETO_NOTE_MSG, browserChannel, NOTIFY_NOTE_MSG, NOTIFY_VETO_NOTE_MSG } from "../notify-reach";
import { en } from "../i18n/en";

// CHANGED ON PURPOSE (the UI in every language): the notes are keys now; the
// words are read through the English catalog.
const NOTIFY_NOTE = en[NOTIFY_NOTE_MSG];
const NOTIFY_VETO_NOTE = en[NOTIFY_VETO_NOTE_MSG];
import { clientText } from "./client-source";
import { browserWatchSurface } from "./browser-watch-surface";
import { soundMenuSurface } from "./sound-menu-surface";
import { defaultReadingSheetText as sheetText } from "./sheet-source";
import { attr, buttons, createElement, draw, items } from "./edge-keys-rails";
import { EdgeDock, EdgeRail, railHint } from "../components/EdgeRails";
import { setSingleKeyShortcuts } from "../single-key-shortcuts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
// The keydown handler moved to use-deck-shortcuts.ts; the keys and the rest of the deck are read as one.
// The panel toggles left the topbar for the window's edges: rail-items.tsx
// defines them and components/EdgeRails.tsx draws them; App.tsx and they are
// read as one.
const app = read("../App.tsx") + "\n" + read("../use-deck-shortcuts.ts") + "\n" + read("../rail-items.tsx")
  + "\n" + read("../components/EdgeRails.tsx");
// The notification switches and the browser channel left the sound popover for
// Settings › Notifications (2026-10-07), whole; Settings mounts them with what
// they are handed, and the popover itself went with the topbar speaker the
// same day. The Sounds switch Settings › Sounds draws is SoundSwitch.tsx, and
// the tone groups are SoundsSection.tsx's.
const notifications = read("../components/NotificationsSection.tsx");
const settings = read("../components/SettingsModal.tsx");
const soundsSection = read("../components/SoundsSection.tsx");
const soundSwitch = read("../components/SoundSwitch.tsx");
// The menu and every file lifted out of it, so the negatives below still see
// the custom sounds, which moved to CustomSoundsSection.tsx.
const soundMenuAll = soundMenuSurface();
// Browser Watch's reads and writes moved to use-browser-watch.ts; the dialog and
// what was lifted out of it are read as one, so #803's negative still sees them.
const watchModal = browserWatchSurface();
const css = sheetText();

describe("#800 — the session list", () => {
  /** The left stripe, drawn with the list open or shut, by its controls. */
  const left = (sessionListOpen: boolean) =>
    buttons(draw(createElement(EdgeRail, { side: "left", label: "Left column", groups: [items({ sessionListOpen }).left] })));

  it("has a button on screen, not only a key", () => {
    // The rail that documents `L` is itself closed on a fresh install, and a
    // mouse-only user had no route to the list at all. The button stands at
    // the top of the left stripe now, beside the column it opens (2026-10-08),
    // and in the phone's dock; both press the same toggle L does.
    expect(app).toContain("onPress: toggleSessionList");
    expect(app).toContain("onClick={() => item.onPress()}");
    expect(left(false).get("session-list"), "no Session list on the left stripe").toBeTruthy();
    // CHANGED ON PURPOSE (stripe words critique): the stripe shows "Sessions"
    // on a new profile, and the door is named by the word it shows (WCAG 2.5.3).
    expect(attr(left(false).get("session-list")!, "aria-label")).toBe("Sessions");
    const chrome = items();
    const dock = buttons(draw(createElement(EdgeDock, { items: [...chrome.left, ...chrome.right[0], chrome.utilities[0]], more: [...chrome.right[1], chrome.utilities[1]] })));
    expect(dock.get("session-list"), "no Sessions in the phone's dock").toBeTruthy();
  });

  it("tells a screen reader what the button controls, and only while it exists", () => {
    // `aria-controls` pointing at an unmounted id is a dangling reference; the
    // three panel buttons beside it follow the same rule.
    expect(attr(left(false).get("session-list")!, "aria-expanded")).toBe("false");
    expect(attr(left(false).get("session-list")!, "aria-controls")).toBeNull();
    expect(attr(left(true).get("session-list")!, "aria-expanded")).toBe("true");
    expect(attr(left(true).get("session-list")!, "aria-controls")).toBe("session-list");
    // And the id it names must be the one the panel actually renders.
    expect(read("../components/SessionList.tsx")).toContain('id="session-list"');
  });

  it("still names the shortcut, so the button teaches the key rather than replacing it", () => {
    // In its hint's keycap and in aria-keyshortcuts, while the key works: with
    // Settings › General's single-key switch off neither advertises an L that
    // does nothing (WCAG 2.1.4).
    const list = items().left.find(i => i.id === "session-list")!;
    expect(railHint(list, true, true)?.keys).toBe("S");
    expect(attr(left(false).get("session-list")!, "aria-keyshortcuts")).toBe("S");
    setSingleKeyShortcuts(false);
    try {
      expect(railHint(list, false, true)).toBeNull();
      expect(attr(left(false).get("session-list")!, "aria-keyshortcuts")).toBeNull();
    } finally {
      setSingleKeyShortcuts(true);
    }
    expect(app).toContain('if (e.key === "s" || e.key === "S") toggleSessionList();');
  });
});

describe("#801 — what the Notifications switch is saying", () => {
  // Four passes, and only the last one names the defect properly.
  //
  //   first  — the switch said "on" while the browser had never been asked,
  //            and the ask lived behind a button that only appears while a
  //            session is already stuck.
  //   then   — the ask became a row under the switch, which read as a third
  //            setting; then two rows naming the two notifiers, which read as
  //            two more.
  //   then   — real switches and one sentence, which fixed the picture and left
  //            the contradiction: "Notifications on" directly above "Allow
  //            notifications" still asks the reader why an on thing needs
  //            permission.
  //   now    — it was never a copy problem. "Notifications" is the feature and
  //            "Browser notifications" is ONE OF THE TWO CHANNELS it reaches
  //            you through. Two named things cannot contradict each other, and
  //            the second one is a section like the tone sections below it
  //            rather than a condition attached to the first.

  it("keeps the switch answering exactly one question, and answering it alone", () => {
    expect(notifications).toContain("aria-checked={notifyOn}");
    // One home: Settings › Notifications draws it, and no other component
    // does — the speaker's popover, its old second home, is gone.
    const components = fileURLToPath(new URL("../components/", import.meta.url));
    const homes = readdirSync(components).filter(f => /\.tsx$/.test(f) && read(`../components/${f}`).includes("aria-checked={notifyOn}"));
    expect(homes).toEqual(["NotificationsSection.tsx"]);
    expect(settings).toContain('notifyPermission={notifySupported ? notifyPermission : "unsupported"}');
    // Nothing about the browser reaches the switch or its note. That is what
    // "on" over "needs permission" was, and a control cannot contradict itself
    // if it never mentions the other question.
    const setting = notifications.slice(notifications.indexOf('<div className="sm-setting">'));
    const own = setting.slice(0, setting.indexOf("</div>"));
    expect(own).not.toContain("notifyPermission");
    expect(own).not.toContain("channel");
  });

  it("says what the switch covers, which is the only thing separating it from Sounds", () => {
    // Two identically-shaped switches whose difference lives nowhere on screen
    // is the reason this note exists: they fire on the same moments, and the
    // difference is WHEN — sound while a tab is open, this once none is.
    // CHANGED ON PURPOSE (V4's Notifications page): the row's name says when,
    // and the note under it what keeps happening then.
    expect(en["settings.notify.closedName"]).toBe("While the deck is closed");
    expect(NOTIFY_NOTE).toBe("Keeps notifying from the background.");
    // A launch-time veto no longer takes the note's place: the note stays, and
    // the veto is said under it with the info icon, read with it by the switch.
    expect(notifications).toContain("note={notifyNote(inApp, t)}");
    expect(notifications).toContain('{notifyVetoed && <SettingsInfo id="sm-notify-veto">{t(NOTIFY_VETO_NOTE_MSG)}</SettingsInfo>}');
    expect(notifications).toContain('aria-describedby={notifyVetoed ? "sm-notify-note sm-notify-veto" : "sm-notify-note"}');
  });

  it("finishes the job on the press, rather than reporting that it did not", () => {
    // The switch's press and the asker's ref moved to use-os-notifications.ts;
    // all three matches are positive, so this case reads the client.
    const app = clientText();
    // `requestPermission()` needs a user gesture and the press IS one, so the
    // prompt goes up on the same press — off to on only, and only while the
    // browser can still be asked. The button below is then the way back from a
    // prompt that was dismissed, not the main road to the permission.
    expect(app).toContain('if (want && typeof Notification !== "undefined" && Notification.permission === "default") {');
    expect(app).toContain("askNotifyRef.current();");
    // Through a ref, because the asker is declared below the toggle and a
    // dependency on it would rebuild the callback for nothing.
    expect(app).toContain("askNotifyRef.current = askForNotifications;");
  });

  it("draws the channel under the switch it serves, at neither rank", () => {
    // A row in the switch's own list, right under it (#2176): named, with its
    // one control or the word that replaced it on the right — but NOT a group
    // heading. The tone groups wear Settings' one group heading
    // (.settings-caption h3: 12px, 600, --muted); the channel is a row, so a
    // capability report never takes the rank of a group the user configures.
    const closed = notifications.indexOf('name={t("settings.notify.closedName")}');
    const chan = notifications.indexOf('name={t("settings.notify.browserName")}');
    const accounts = notifications.indexOf('title={t("settings.notify.accountsGroup")}');
    expect(closed).toBeGreaterThan(-1);
    expect(chan).toBeGreaterThan(closed);
    expect(accounts).toBeGreaterThan(chan);
    expect(notifications.slice(chan - 120, chan)).toContain('as="div"');
    expect(notifications).toContain('nameId="sm-channel-name"');
    expect(notifications).not.toMatch(/<h3[^>]*sm-channel-name/);
    expect(css, "the tone groups share Settings' one group heading")
      .toMatch(/\.settings-caption h3,\s*\.sm-tone-name \{[^}]*font-size: 12px;[^}]*\}/);
    expect(css).not.toMatch(/\.sm-tone-name \{[^}]*text-transform/);
    // And a row's control slot keeps a floor, so granting the permission swaps
    // a 30px button for a word without the row shortening under the press.
    expect(css).toMatch(/\.settings-row-control \{[^}]*min-height: var\(--ctl-h\)/);
  });
  it("parts the two subjects this menu holds the way every group is parted", () => {
    // Above: does this deck interrupt me at all. Below: what each interruption
    // sounds like, a group per tone. They were parted by a rule of their own;
    // every group in Settings is told from the next by the section's group
    // step now (#2176), so the tones take that step and draw no rule.
    expect(soundsSection).toContain('<div className="sm-tones">');
    expect(css).toMatch(/\.sm-tones \{[^}]*gap: var\(--settings-group-gap\)/);
    expect(css).not.toMatch(/\.sm-tones \{[^}]*border-top/);
  });
  it("stops the word Sound naming two different things", () => {
    // The switch said "Sound" and the per-tone <select> under it said "Sound"
    // too — one meaning on/off, the other which of three figures plays. The
    // picker is the thing it picks. The switch was "Sounds" next, until
    // Settings headed its section "Sounds" right above it; it says what it
    // does now, and no word on it is the section's.
    expect(soundSwitch).toContain('name={t("radio.sound.name")}');
    expect(soundSwitch).not.toMatch(/>Sounds?</);
    expect(read("../components/ToneSection.tsx")).toContain('<label htmlFor={figureId}>{t("settings.sounds.toneLabel")}</label>');
    expect(soundMenuAll).not.toMatch(/>Sound</);
  });

  it("keeps the promise identical either side of the press that grants it", () => {
    // Granting the permission should change a word on the right and nothing
    // else. A different sentence would relay the section under the pointer that
    // caused it, and would also say the feature became something else.
    expect(browserChannel("granted").note).toBe(browserChannel("default").note);
    expect(browserChannel("granted").status).toBe("Enabled");
    expect(browserChannel("default").status).toBeNull();
    expect(browserChannel("granted").ok).toBe(true);
  });

  it("speaks the user's words, not the wiring's", () => {
    for (const p of ["granted", "default", "denied", "unsupported"] as const) {
      const c = browserChannel(p);
      expect(c.note, p).toMatch(/^[A-Z]/);
      expect(c.note, p).toMatch(/\.$/);
      expect(c.note.toLowerCase(), p).not.toMatch(/\bpermission\b|\bhidden\b|\bsse\b|\bnotifier\b/);
    }
    expect(NOTIFY_NOTE.toLowerCase()).not.toMatch(/\bpermission\b|\bhook\b/);
  });

  it("never puts the two notifiers on screen as two things to configure", () => {
    // They ARE two — the page raises one while the deck is open in the
    // background, the server raises one when no page exists at all — and they
    // are exclusive by construction, so both being live is full cover. Worth
    // ONE clause, in the two states where a browser has taken the first away,
    // because there it changes what a refusal means. Never a row: nobody
    // outside this repo asks which mechanism fired.
    expect(soundMenuAll).not.toContain("This tab, when hidden");
    expect(soundMenuAll).not.toContain("The deck, when no tab is open");
    for (const p of ["denied", "unsupported"] as const) {
      expect(browserChannel(p).note, p).toContain("once this tab is closed");
    }
    // And it is NOT said in the two healthy states, where it would be noise
    // about machinery in place of a promise.
    for (const p of ["granted", "default"] as const) {
      expect(browserChannel(p).note, p).not.toContain("closed");
    }
  });

  it("offers a button in the one state where a button can do anything", () => {
    // A refusal cannot be re-raised by any page, so `denied` and `unsupported`
    // say where the remedy lives instead of offering a control that would
    // silently fail — the failure browser-react.mjs refuses to ship for its own
    // reactions. `granted` has nothing to offer. That leaves exactly one.
    expect(browserChannel("default").ask).toBe(true);
    for (const p of ["granted", "denied", "unsupported"] as const) {
      expect(browserChannel(p).ask, p).toBe(false);
    }
    expect(notifications).toContain("{channel.ask ? (");
    // Its own class, not `.sm-hear`: same small button in the same slot, but
    // "hear" is what the other one does, and a shared name would make every
    // `.sm-hear` lookup return a button that plays nothing.
    // The press also arms the focus hand-off its answer needs (#1762).
    expect(notifications).toContain('<button type="button" className="btn sm-channel-action" onClick={() => { rescueChannel(); onAskNotify(); }}>');
    expect(settings).toContain("onAskNotify={askForNotifications}");
  });

  it("hides the channel whenever it cannot deliver, rather than asking for nothing", () => {
    // Off: telling somebody to allow a channel for a feature they have just
    // switched off is asking them to work for nothing. Vetoed: the launch flag
    // silences BOTH notifiers, so the channel is moot either way — and the
    // note above has already said what happened. In the desktop app: its
    // notifications are its own, and the browser permission is never asked.
    expect(notifications).toContain("const showChannel = notifyOn && !notifyVetoed && !inApp;");
    expect(notifications).toContain("{showChannel && (");
    expect(NOTIFY_VETO_NOTE).toContain("saved for the next start");
    // CHANGED ON PURPOSE (the UI in every language): the sentences are keys now;
    // the English they carry is pinned here word for word.
    // CHANGED ON PURPOSE (V4's held-off line): its words.
    expect(NOTIFY_VETO_NOTE).toBe("Held off for this run: the deck was started with alerts off. Your choice is saved for the next start.");
    expect(en[ACCOUNT_NOTIFY_NOTE_MSG]).toBe("For the Claude and Codex accounts you're on, whether or not the deck is open.");
    expect(en[ACCOUNT_NOTIFY_VETO_NOTE_MSG]).toBe("Held off for this run too.");
    // The switch still moves under a veto, because the preference is still the
    // user's to record for the next launch.
    expect(notifications).toContain("onClick={onToggleNotify}");
  });

  it("styles every class it renders", () => {
    // `switch` and `switch-knob` are the shared switch's since #886, which
    // retired the menu's own `sm-toggle` spelling of it.
    // The rows, lists and captions are Settings' shared ones since #2176.
    for (const cls of ["switch", "switch-knob", "sm-note", "sm-channel-state", "sm-channel-action",
                       "sm-tones", "sm-tone-name", "sm-hear", "settings-group", "settings-caption",
                       "settings-list", "settings-row", "settings-row-name", "settings-row-note",
                       "settings-row-control"]) {
      expect(css, `.${cls} is unstyled`).toContain(cls);
    }
    expect(css).toContain(".sm-channel-state[data-ok]");
  });
});

describe("#802 — the empty hero and the scope it was started with", () => {
  // The hero and the copy it is built from moved to components/EmptyHero.tsx;
  // the call site that hands it the workspace stayed in App.tsx.
  const hero = read("../components/EmptyHero.tsx");
  it("renders the scoped sentence instead of 'any folder'", () => {
    // The one user for whom the canvas stays empty is exactly the one who
    // started the deck with --scope or --workspace and then ran an agent
    // outside that tree; this told them to do the thing that cannot work.
    const scoped = emptyScope("/w/paycore");
    expect(scoped.kind).toBe("scoped");
    expect(scoped.workspace).toBe("/w/paycore");
    expect(scoped.tail).toContain("--workspace/--scope");
    expect(hero).toContain("const scope = emptyScope(workspace, t);");
    expect(hero).toContain('{scope.kind === "scoped" ? (');
  });

  it("keeps the 'start it in a terminal' sentence for a deck that is not scoped", () => {
    // The other direction: on an unscoped deck the old copy is the true one and
    // must survive.
    expect(emptyScope("").kind).toBe("machine");
    expect(emptyScope(null).kind).toBe("unknown");
    // CHANGED ON PURPOSE (V4 top-10 #10): "Run claude or codex in any folder…
    // a node appears here and grows as subagents fork" (board.hero.run) →
    // "Start Claude Code or Codex in a terminal and it appears here."
    // (board.hero.startHint), because the hero is a title and one plain line
    // that says what to do now. It is still the unscoped branch only.
    expect(hero).toContain('<p>{t("board.hero.startHint")}</p>');
    expect(hero).not.toContain('t("board.hero.run")');
  });

  it("is handed the workspace at the call site, which is what was missing", () => {
    // CHANGED ON PURPOSE (the owner's phone layout): the call is a function of the
    // room it is given (the canvas's, or none inside the phone's Sessions panel).
    // CHANGED ON PURPOSE (V4 onboarding): the call also hands the hero New
    // session where the deck can start one, and the copy takes it with the
    // workspace.
    // CHANGED ON PURPOSE (first session): the call also tells the hero whether
    // this is the first run, so a new user gets the one-step start in its place.
    expect(app).toContain("<EmptyHero live={live} everConnected={everConnected} booting={booting} providers={providers} workspace={workspace} onTour={openTour}\n      onAccounts={!phone && (providers.claude || providers.codex) && !attention.accounts?.length ? openAccounts : undefined}\n      onNewSession={canStartSession ? newSessionFromHero : undefined} firstRun={isFirstRun(localSeen, prefsSeen)} reservedRight={reservedRight} />");
    expect(hero).toContain("function agentNoneCopy(providers: Providers, workspace: string | null, t: TFunction, start?: (button: HTMLElement) => void, first?: { windows: boolean }) {");
  });
});

describe("#803 — a failed write in Browser Watch", () => {
  it("has its own slot, so the read poll cannot erase it", () => {
    // `save` and `load` shared one `error`, the render captioned it "Could not
    // read", and the ten-second poll's `setError(null)` wiped it — leaving a
    // panel that looked healthy with the setting unchanged.
    expect(watchModal).toContain("const [writeError, setWriteError] = useState<string | null>(null);");
    expect(watchModal).toContain('setWriteError(ownMessage(e, t("settings.bw.noAnswer")));');
    // The read path still clears the read error, which is correct: a poll that
    // succeeded IS the answer to "can the deck be reached".
    expect(watchModal).toContain("setError(null);");
    // And it does not clear the write one.
    expect(watchModal, "the poll erases the write error again")
      .not.toMatch(/setError\(null\);\s*\n\s*setWriteError\(null\);/);
  });

  it("says what actually failed, and stands until the user acts", () => {
    expect(watchModal).toContain('<span className="bw-row-label">{t("settings.bw.saveFail")}</span>');
    expect(watchModal).toContain("onClick={() => setWriteError(null)}");
    expect(watchModal).toContain('role="alert"');
    for (const cls of ["bw-write-err", "bw-write-err-x"]) {
      expect(css, `.${cls} is unstyled`).toContain(cls);
    }
  });

  it("clears itself when a later write succeeds", () => {
    // A message that outlives the problem is the same defect facing the other
    // way. The clear is after the reload and inside the try, so only a write
    // that actually landed counts.
    const save = watchModal.slice(watchModal.indexOf("const save = useCallback"));
    const ok = save.indexOf("setWriteError(null);");
    const caught = save.indexOf("} catch (e) {");
    expect(ok).toBeGreaterThan(-1);
    expect(ok, "the success clear is in the catch").toBeLessThan(caught);
  });

  it("reconciles the quiet select with the store on every poll that is not a save", () => {
    // `q === null ? … : q` only ever wrote on the transition out of null, so
    // after the first snapshot the local value won forever — while the
    // paragraph above it rendered `snap.settings.quietMinutes` from the server.
    // One dialog, two different settings, nothing able to correct it.
    expect(watchModal).toContain("if (!savingRef.current) setQuiet(next?.settings?.quietMinutes ?? 15);");
    expect(watchModal, "the null-only follow is back")
      .not.toContain("setQuiet(q => (q === null ? next?.settings?.quietMinutes ?? 15 : q));");
    // A ref rather than the state, because `saving` as a dependency of `load`
    // would rebuild the callback on every save and restart both the mount fetch
    // and the ten-second interval keyed on it.
    expect(watchModal).toContain("const savingRef = useRef(false);");
    expect(watchModal).toContain("savingRef.current = true;");
    expect(watchModal).toContain("savingRef.current = false;");
  });
});

describe("#804 — the deck restarting itself", () => {
  it("is armed only while the switch that stops it is on screen", () => {
    // Auto-restart lives in use-auto-restart.ts; these matches are positive.
    const app = clientText();
    // The behaviour was keyed on `notice?.kind`; the switch renders inside
    // `noticeOpen && notice`. Dismiss the banner with its × and the server
    // still exited, respawned and reloaded the page thirty seconds after the
    // last agent went quiet, with no control anywhere in the app.
    const NOW = 1_800_000_000_000;
    const gate = {
      enabled: true, kind: "restart" as const, canRestart: true, busy: false,
      // The same rule one layer out, added later: a background tab's timers are
      // throttled rather than stopped, so a forgotten tab could restart the
      // deck under the tab in use. Set true here because THIS case is about the
      // dismissed banner, and a second `false` would make it pass for the wrong
      // reason.
      visible: true,
      idleSince: NOW - 10 * 60_000, now: NOW,
    };
    expect(autoRestartStep({ ...gate, noticeOpen: false }).restart).toBe(false);
    expect(autoRestartStep({ ...gate, noticeOpen: true }).restart).toBe(true);
    expect(app).toContain("noticeOpen,");
    expect(app).toContain("}, [autoRestart, notice?.kind, version?.canRestart, noticeOpen, now, askRestart]);");
  });

  it("keeps the default the useful one, because the switch is now always beside it", () => {
    // Auto-restart lives in use-auto-restart.ts; these matches are positive.
    const app = clientText();
    // Defaulting to off would leave every user on a version they already have
    // installed until they found a switch they have no reason to look for. The
    // defect was reachability, not the default — so the default stays.
    expect(app).toContain('readStored(AUTO_RESTART_KEY) !== "0"');
  });
});
