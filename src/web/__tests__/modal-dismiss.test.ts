// Escape closed three of the deck's five modals and did nothing in the other
// two. ContextModal and SessionSummary registered no keydown listener at all,
// so the only way out was to Tab to the ×, and SessionSummary is the one that
// opens by itself when a session ends. The three that did listen fought the
// window-level handler in App.tsx, which mapped the same key to
// clearSelection(): one press closed the tool modal and wiped the canvas
// selection behind it. And because nothing stopped propagation, every modal on
// screen answered the same press — the clear prompt raised over a session
// summary took the summary with it.
//
// These pin the queue that replaced all of it: one owner per press, the
// topmost overlay is the one that answers, the prompt that paints above a
// summary keeps its Escape even when the summary arrived later, and an
// unmounted modal stops answering. The last case pins the focus that used to
// fall to <body> instead of back to the .ctx-donut that opened the modal.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createDismissStack,
  escapeOutcome,
  shouldRestoreFocus,
  CONFIRM_LAYER,
} from "../modal-dismiss";

describe("escapeOutcome", () => {
  it("gives one press to exactly one owner", () => {
    // The old handler blurred the field and cleared the canvas selection while
    // the modal on screen was closing itself on the same event.
    const outcomes = [
      escapeOutcome({ overlayOpen: true, typing: true }),
      escapeOutcome({ overlayOpen: true, typing: false }),
      escapeOutcome({ overlayOpen: false, typing: true }),
      escapeOutcome({ overlayOpen: false, typing: false }),
    ];
    expect(outcomes).toEqual(["dismiss", "dismiss", "blur", "clear-selection"]);
  });

  it("never clears the canvas selection behind an open modal", () => {
    for (const typing of [true, false]) {
      expect(escapeOutcome({ overlayOpen: true, typing })).not.toBe("clear-selection");
    }
  });

  it("lets a dialog close from inside its own text field, the way the sign-in dialog always did", () => {
    expect(escapeOutcome({ overlayOpen: true, typing: true })).toBe("dismiss");
  });

  it("still blurs the search box and still clears the selection when nothing is open", () => {
    expect(escapeOutcome({ overlayOpen: false, typing: true })).toBe("blur");
    expect(escapeOutcome({ overlayOpen: false, typing: false })).toBe("clear-selection");
  });
});

describe("the dismiss queue", () => {
  it("tells the caller there was nothing to close, so Escape reaches the canvas", () => {
    const stack = createDismissStack();
    expect(stack.dismissTop()).toBe(false);
    expect(stack.depth()).toBe(0);
  });

  it("closes only the modal on top, not everything on screen", () => {
    const stack = createDismissStack();
    const closed: string[] = [];
    stack.push(() => closed.push("summary"));
    stack.push(() => closed.push("prompt"));
    expect(stack.dismissTop()).toBe(true);
    expect(closed).toEqual(["prompt"]);
  });

  it("keeps Escape on the clear prompt when a session summary pops in underneath it", () => {
    // The Stop hook fires while the user is deciding: the summary mounts last
    // but renders earlier in the tree, so the prompt is still what is painted
    // on top and still what the key means.
    const stack = createDismissStack();
    const closed: string[] = [];
    stack.push(() => closed.push("prompt"), CONFIRM_LAYER);
    stack.push(() => closed.push("summary"));
    stack.dismissTop();
    expect(closed).toEqual(["prompt"]);
  });

  it("hands Escape back down the pile as each modal closes", () => {
    const stack = createDismissStack();
    const closed: string[] = [];
    const dropTool = stack.push(() => closed.push("tool"));
    const dropUsage = stack.push(() => closed.push("usage"));
    stack.dismissTop();
    dropUsage();
    stack.dismissTop();
    dropTool();
    expect(closed).toEqual(["usage", "tool"]);
    expect(stack.dismissTop()).toBe(false);
  });

  it("unregisters the modal that unmounted, not whichever one is last in line", () => {
    // Modals do not close in the order they opened: a tool modal opened over
    // the usage history closes first, and dropping the tail instead would have
    // left the tool modal holding the key it no longer has a dialog for.
    const stack = createDismissStack();
    const closed: string[] = [];
    const dropUsage = stack.push(() => closed.push("usage"));
    stack.push(() => closed.push("tool"));
    dropUsage();
    expect(stack.depth()).toBe(1);
    stack.dismissTop();
    expect(closed).toEqual(["tool"]);
  });

  it("survives the same modal unmounting twice, which is what a double cleanup is", () => {
    const stack = createDismissStack();
    const drop = stack.push(() => {});
    drop();
    drop();
    expect(stack.depth()).toBe(0);
    expect(stack.dismissTop()).toBe(false);
  });

  it("keeps two stacks apart, so a test can never leak state into the app's", () => {
    const a = createDismissStack();
    const b = createDismissStack();
    a.push(() => {});
    expect(b.depth()).toBe(0);
  });
});

describe("shouldRestoreFocus", () => {
  const donut = { tagName: "BUTTON", isConnected: true };
  const body = { tagName: "BODY", isConnected: true };

  it("puts focus back on the opener when the closing modal dropped it on <body>", () => {
    expect(shouldRestoreFocus(donut, body)).toBe(true);
    expect(shouldRestoreFocus(donut, null)).toBe(true);
  });

  it("leaves focus alone once it has moved somewhere real", () => {
    expect(shouldRestoreFocus(donut, { tagName: "INPUT", isConnected: true })).toBe(false);
  });

  it("does not chase an opener that left the page while the modal was up", () => {
    // Agent nodes are rebuilt on every snapshot tick; the button that opened
    // the modal may be a detached node by the time it closes.
    expect(shouldRestoreFocus({ tagName: "BUTTON", isConnected: false }, body)).toBe(false);
    expect(shouldRestoreFocus(null, body)).toBe(false);
  });

  it("treats <body> as no opener at all, because focusing it restores nothing", () => {
    // Safari does not focus a button on click, so the summary that opened
    // itself and the modal opened by a mouse both record <body> here.
    expect(shouldRestoreFocus(body, body)).toBe(false);
    expect(shouldRestoreFocus({ tagName: "body", isConnected: true }, null)).toBe(false);
  });
});

describe("the modals themselves", () => {
  const dir = fileURLToPath(new URL("../components", import.meta.url));
  const sources = readdirSync(dir)
    .filter(f => f.endsWith(".tsx"))
    .map(f => [f, readFileSync(`${dir}/${f}`, "utf8")] as const);

  it("leaves no component hand-rolling its own Escape listener", () => {
    // A fourth spelling of the same effect is how two modals ended up with
    // none. Every modal goes through useModalDismiss, so the queue sees all of
    // them and App.tsx stays the only place that reads the key.
    for (const [name, src] of sources) {
      expect(`${name}: ${/["']Escape["']/.test(src)}`).toBe(`${name}: false`);
    }
  });

  it("wires every backdrop in the app to the shared hook", () => {
    // A backdrop is drawn by Dialog.tsx now, so a dialog is found by its use of
    // the shell: `<Dialog` (scrim and surface). The radio draws `<DialogScrim`
    // around a panel of its own and is checked below; QuickOpen is the one
    // documented literal exception, with a backdrop of its own.
    // The tool-audit drawer is a drawer, not a centred dialog: its literal
    // `ta-drawer-backdrop` is found by the old pattern and stays in the sweep.
    // (The radio's `radio-backdrop` is its own sweep below: its panel, a
    // separate file, carries the dismiss hook.)
    const withBackdrop = sources.filter(([name, src]) => name !== "Dialog.tsx" && name !== "RadioExperience.tsx"
      && (/<Dialog\s/.test(src) || /className="[a-z-]*backdrop"/.test(src)));
    expect(withBackdrop.map(([name]) => name).sort()).toEqual([
      // The re-sign-in prompt for an account the deck signed in (#1893),
      // arriving on its own like the pairing request below.
      "AccountAttentionModal.tsx",
      // The account-projects report, opened from an account's ⋯ row.
      "AccountProjectsModal.tsx",
      // The Usage report, opened from the accounts panel's header (#1707).
      "AccountsUsageReport.tsx",
      "AddAccountDialog.tsx",
      "AddCodexAccountDialog.tsx",
      // Browser Watch, named here for the same reason as the two below.
      "BrowserWatchModal.tsx",
      "ClearConfirm.tsx", "CodexShareDialog.tsx", "ContextModal.tsx",
      "DevicesDialog.tsx",
      "ExploreIntegrationsModal.tsx",
      // The feedback dialog, opened from Appearance (#1853), joining the loop
      // below like the rest.
      "FeedbackDialog.tsx",
      // The guides — pictures a step at a time — named here for the same
      // reason as the rest: this is how they join the loop below.
      "GuideModal.tsx",
      // A connected tracker's panel — Jira's backlog — opened from its stripe
      // control or I (#2178), joining the loop below like the rest.
      "IntegrationModal.tsx",
      // #511's shortcuts sheet. Naming it here is how it enters the rule below
      // rather than how it escapes one: the loop that follows asks the same
      // question of every file in this list.
      "KeyboardHelp.tsx",
      "LanAddDeckModal.tsx",
      // The network map, opened from Local network's row and its view's
      // header — named here for the same reason as the shortcuts sheet.
      // A paired deck asking this one to sign in again to a shared login.
      "LanLoginAskModal.tsx",
      "LanNetworkMap.tsx",
      "LanPairRequestModal.tsx",
      // A deck's own dialog, opened from its row in the LAN section — named
      // here for the same reason as the shortcuts sheet above.
      "LanPeerModal.tsx",
      "LanSetupModal.tsx",
      // What stands in for Usage history or Browser Watch when its chunk did
      // not arrive, joining the loop below like the dialogs it replaces.
      "LazyDialog.tsx",
      // CHANGED ON PURPOSE (MCP servers): the servers configured for a
      // session's project, read from the Context tab, joining the loop below
      // like the skills beside it.
      "McpServersDialog.tsx",
      // A memory file read from the Context tab, joining the loop below
      // like the rest.
      "MemoryFileDialog.tsx",
      // #712's release notes, named here for the same reason.
      // #738's whole-candidate process list, named here for the same reason as
      // the four above.
      "ProcessListModal.tsx",
      "QuotaHistoryModal.tsx",
      "ReleaseNotesModal.tsx",
      // #738's section history, named here for the same reason as the four
      // above: this is how it joins the loop below.
      "SectionHistoryModal.tsx",
      "SessionHistoryDialog.tsx",
      "SessionSummary.tsx",
      "SessionUsageModal.tsx",
      // Settings, behind the gear and Cmd/Ctrl+, — the one home of the deck's
      // preferences, which replaced the Appearance modal (whose two-class
      // backdrop this sweep never matched) and most of the sound popover.
      "SettingsModal.tsx",
      // #723's share picker, named here for the same reason as the three
      // above: this is how it joins the loop below, not how it leaves it.
      "ShareAccountsDialog.tsx",
      // CHANGED ON PURPOSE (skills inventory): the skills a session's project
      // has installed, read from the Context tab, joining the loop below like
      // the memory file viewer.
      "SkillsDialog.tsx",
      // Tool activity: the report, and its details as a sheet on phones.
      "ToolAuditDrawer.tsx", "ToolAuditModal.tsx",
      "ToolModal.tsx", "TrafficRadar.tsx", "UsageHistoryModal.tsx",
    ]);
    for (const [name, src] of withBackdrop) {
      expect(`${name}: ${src.includes("useModalDismiss(")}`).toBe(`${name}: true`);
    }
    // Every <Dialog is handed the scrim press built on the shared hook.
    for (const [name, src] of withBackdrop) {
      const drawn = /<Dialog\s[^]*?scrim=\{/.test(src) || /className="[a-z-]*backdrop"[^>]*\{\.\.\.scrim\}/.test(src);
      expect(`${name}: ${drawn && src.includes("useScrimDismiss(")}`).toBe(`${name}: true`);
    }
    const byName = new Map(sources);
    // The radio: the shell's scrim wired to the shared scrim hook, and a panel
    // that is its own surface wired to the shared dismiss hook.
    expect(byName.get("RadioExperience.tsx")).toMatch(/<DialogScrim scrim=\{scrimPress\}/);
    expect(byName.get("RadioExperience.tsx")).toContain("useScrimDismiss(");
    expect(byName.get("RadioPanel.tsx")).toContain("useModalDismiss<");
    // QuickOpen keeps a backdrop of its own on purpose: it has no motion, so
    // it never takes the shell's leaving state.
    expect(byName.get("QuickOpen.tsx")).toMatch(/className="modal-backdrop qo-backdrop" \{\.\.\.scrimPress\}/);
    expect(byName.get("QuickOpen.tsx")).toContain("useModalDismiss(");
  });
});
