import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promptLabel } from "../../server/session-history-title.mjs";
import { canResumeSavedSession, chosenCodexAccountFolder, createSessionHistoryReader, handleSessionHistory, savedSessionResume, savedTranscriptPath } from "../../server/session-history.mjs";
import { stageShowFor } from "../components/terminal/stage-board";

const CLAUDE = "7db5ef92-31a3-4b01-8a90-16c4015729bc";
const CODEX = "a7cf29c0-4cf5-4210-a277-404152cbfd3b";
const temp: string[] = [];
afterEach(async () => { await Promise.all(temp.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-saved-")));
  temp.push(root);
  const project = join(root, "vacationcrm");
  const claudeRoot = join(root, "claude", "projects");
  const codexHome = join(root, "codex");
  const claudeDir = join(claudeRoot, "-repo");
  const rolloutDir = join(codexHome, "sessions", "2025", "10", "20");
  for (const dir of [project, claudeDir, rolloutDir]) await mkdir(dir, { recursive: true });
  const claude = join(claudeDir, `${CLAUDE}.jsonl`);
  const codex = join(rolloutDir, `rollout-2025-10-20T04-03-02-${CODEX}.jsonl`);
  const writeRows = (path: string, ...rows: object[]) => writeFile(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  await writeRows(claude,
    { type: "user", sessionId: CLAUDE, cwd: project, message: { content: "private prompt" } },
    { type: "custom-title", sessionId: CLAUDE, customTitle: "Developer" });
  await writeRows(codex, { type: "session_meta", payload: { id: CODEX, cwd: project } });
  await writeRows(join(codexHome, "session_index.jsonl"), { id: CODEX, thread_name: "Developer" });
  await utimes(codex, 1000, 1000);
  const selection = async () => ({
    homes: [codexHome], available: true, home: codexHome, originalHome: codexHome,
  });
  const read = createSessionHistoryReader({ selection, claudeRoots: () => [claudeRoot], activeClaude: () => claudeRoot });
  return { read, project, selection, codex, claude, claudeRoot, codexHome };
}

const request = (remoteAddress = "127.0.0.1") => ({ socket: { remoteAddress } });

const ACCOUNT_SESSION = "c7cf29c0-4cf5-4210-a277-404152cbfd3b";
const profileIdOf = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 20);

/** The fixture plus a Codex account the deck signed in to its own folder in its
 *  store (codex-profiles/<32 hex>), a session saved there, and the selection with
 *  that account in use. */
async function accountFixture() {
  const f = await fixture();
  const store = join(f.codexHome, "..", "store");
  const folder = join(store, "codex-profiles", "0123456789abcdef0123456789abcdef");
  const dir = join(folder, "sessions", "2025", "10", "22");
  await mkdir(dir, { recursive: true });
  await chmod(folder, 0o700);
  await writeFile(join(dir, `rollout-2025-10-22T04-03-02-${ACCOUNT_SESSION}.jsonl`),
    JSON.stringify({ type: "session_meta", payload: { id: ACCOUNT_SESSION, cwd: f.project } }) + "\n");
  const managed = await realpath(folder);
  const profileId = profileIdOf(managed);
  const chosen = {
    ...await f.selection(), home: managed, homes: [f.codexHome, managed], profileId,
    profiles: [{ id: "default", home: f.codexHome, available: true }, { id: profileId, home: managed, available: true }],
    managedProfiles: [{ id: profileId, label: "Work" }], profileLabels: [{ id: profileId, label: "Work" }],
  };
  return { ...f, store, managed, profileId, chosen };
}
async function list(read: Awaited<ReturnType<typeof fixture>>["read"], query: string, addr?: string) {
  const response = { status: 0, body: undefined as any, writeHead(status: number) { this.status = status; }, end(raw: string) { this.body = JSON.parse(raw); } };
  await handleSessionHistory(request(addr), response, new URL(`http://localhost/?${query}`), { read });
  return response;
}

describe("provider session history", () => {
  it("finds a saved Claude name and an older Codex title across a fresh scan without exposing transcript contents or paths", async () => {
    const f = await fixture();
    const result = await list(f.read, "q=developer");
    expect(result.status).toBe(200);
    expect(result.body.rows).toMatchObject([{ id: CLAUDE, provider: "claude" }, { id: CODEX, provider: "codex" }]);
    expect(JSON.stringify(result.body)).not.toContain("private prompt");
    expect(JSON.stringify(result.body)).not.toContain(".jsonl");
    const filtered = await list(f.read, "q=vacationcrm&provider=codex");
    expect(filtered.body.rows).toMatchObject([{ id: CODEX, provider: "codex" }]);
    expect((await list(f.read, "q=does-not-exist")).body.rows).toHaveLength(0);
  });

  it("finds a saved session by its id: four of its first or last characters, or the whole id pasted with a command around it", async () => {
    const f = await fixture();
    const ids = async (q: string) => (await list(f.read, `q=${encodeURIComponent(q)}`)).body.rows.map((row: { id: string }) => row.id);
    expect(await ids("7db5")).toEqual([CLAUDE]);
    expect(await ids("A7CF29")).toEqual([CODEX]);
    // The tail is what the deck shows beside a session's start time.
    expect(await ids("29bc")).toEqual([CLAUDE]);
    expect(await ids("cbfd3b")).toEqual([CODEX]);
    expect(await ids(`claude --resume ${CLAUDE}`)).toEqual([CLAUDE]);
    expect(await ids(`codex resume ${CODEX}`)).toEqual([CODEX]);
    // Fewer than four characters say nothing about an id.
    expect(await ids("7db")).toEqual([]);
    expect(await ids("9bc")).toEqual([]);
  });

  it("never serves history to another device and reports missing folders", async () => {
    const f = await fixture();
    expect((await list(f.read, "", "192.168.0.12")).status).toBe(403);
    await rm(f.project, { recursive: true });
    expect((await list(f.read, "")).body.rows.map((row: { unavailable: string }) => row.unavailable)).toEqual(["folder", "folder"]);
  });

  it("checks that the profile and rollout still match before resuming", async () => {
    const f = await fixture();
    const opts = { read: f.read, selection: f.selection };
    const ref = { provider: "codex", sessionId: CODEX, cwd: f.project };
    expect(await canResumeSavedSession(request(), ref, opts)).toBe(true);
    // While the chosen account's own folder is missing, nothing resumes.
    expect(await canResumeSavedSession(request(), ref, { ...opts, selection: async () => ({ ...await f.selection(), home: "/other", available: false }) })).toBe(false);
    await rm(f.codex);
    expect(await canResumeSavedSession(request(), ref, opts)).toBe(false);
  });

  it("resumes a session in the deck's own Codex folder whichever Codex account is chosen", async () => {
    const f = await fixture();
    const other = join(f.codexHome, "..", "accounts", "0123456789abcdef0123456789abcdef");
    await mkdir(other, { recursive: true });
    // A pane runs Codex in the deck's own folder, and choosing an account
    // signs that folder in to it: its sessions stay open to the account in use.
    const selection = async () => ({ ...await f.selection(), home: other, homes: [f.codexHome, other], profileId: "work" });
    const read = createSessionHistoryReader({ selection, claudeRoots: () => [f.claudeRoot], activeClaude: () => f.claudeRoot });
    const ref = { provider: "codex", sessionId: CODEX, cwd: f.project };
    expect(await canResumeSavedSession(request(), ref, { read, selection })).toBe(true);
    const row = (await list(read, "provider=codex")).body.rows.find((r: { id: string }) => r.id === CODEX);
    expect(row).toMatchObject({ unavailable: null });
    expect(row.account).toBeUndefined();
  });

  it("keeps a session saved in another Codex account's own folder locked, and names that account", async () => {
    const f = await fixture();
    const other = join(f.codexHome, "..", "accounts", "0123456789abcdef0123456789abcdef");
    const id = "b7cf29c0-4cf5-4210-a277-404152cbfd3b";
    const dir = join(other, "sessions", "2025", "10", "21");
    await mkdir(dir, { recursive: true });
    const rollout = join(dir, `rollout-2025-10-21T04-03-02-${id}.jsonl`);
    await writeFile(rollout, JSON.stringify({ type: "session_meta", payload: { id, cwd: f.project } }) + "\n");
    const selection = async () => ({
      ...await f.selection(), homes: [f.codexHome, other],
      profiles: [{ id: "default", home: f.codexHome, available: true }, { id: "work", home: other, available: true }],
      profileLabels: [{ id: "work", label: "Work" }],
    });
    // The real names, as the Accounts panel gives them: no login file, so the label alone.
    const read = createSessionHistoryReader({ selection, claudeRoots: () => [f.claudeRoot], activeClaude: () => f.claudeRoot });
    const rows = (await list(read, "provider=codex")).body.rows;
    expect(rows.find((r: { id: string }) => r.id === id)).toMatchObject({ unavailable: "profile", account: "Work" });
    // The deck's own folder is not named by an account, and still opens.
    expect(rows.find((r: { id: string }) => r.id === CODEX)).toMatchObject({ unavailable: null });
    expect(rows.find((r: { id: string }) => r.id === CODEX).account).toBeUndefined();
    expect(await canResumeSavedSession(request(), { provider: "codex", sessionId: id, cwd: f.project }, { read, selection })).toBe(false);
    // An account without a name says only that it is locked.
    const unnamed = createSessionHistoryReader({ selection, accounts: async () => new Map(), claudeRoots: () => [f.claudeRoot], activeClaude: () => f.claudeRoot });
    const plain = (await list(unnamed, "provider=codex")).body.rows.find((r: { id: string }) => r.id === id);
    expect(plain).toMatchObject({ unavailable: "profile" });
    expect(plain.account).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("opens a session kept in the chosen account's own folder there, and locks it again once another account is in use", async () => {
    const a = await accountFixture();
    let inUse: Record<string, unknown> = a.chosen;
    const selection = async () => inUse;
    const accountFolder = (s: unknown) => chosenCodexAccountFolder(s, { store: a.store });
    const read = createSessionHistoryReader({ selection, accountFolder, claudeRoots: () => [a.claudeRoot], activeClaude: () => a.claudeRoot });
    const ref = { provider: "codex", sessionId: ACCOUNT_SESSION, cwd: a.project };
    const own = { provider: "codex", sessionId: CODEX, cwd: a.project };
    const rows = (await list(read, "provider=codex")).body.rows;
    expect(rows.find((r: { id: string }) => r.id === ACCOUNT_SESSION)).toMatchObject({ unavailable: null });
    expect(rows.find((r: { id: string }) => r.id === ACCOUNT_SESSION).account).toBeUndefined();
    // It runs with that folder as its Codex folder; the deck's own sessions name none.
    expect(await savedSessionResume(request(), ref, { read, selection, accountFolder })).toEqual({ codexHome: a.managed });
    expect(await savedSessionResume(request(), own, { read, selection, accountFolder })).toEqual({ codexHome: null });
    expect(await savedSessionResume(request("192.168.0.12"), ref, { read, selection, accountFolder })).toBeNull();
    // Back on the deck's own folder: locked, and named by its account.
    inUse = { ...a.chosen, home: a.codexHome, profileId: "default" };
    expect(await savedSessionResume(request(), ref, { read, selection, accountFolder })).toBeNull();
    expect(await canResumeSavedSession(request(), ref, { read, selection, accountFolder })).toBe(false);
    const fresh = createSessionHistoryReader({ selection, accountFolder, claudeRoots: () => [a.claudeRoot], activeClaude: () => a.claudeRoot });
    expect((await list(fresh, "provider=codex")).body.rows.find((r: { id: string }) => r.id === ACCOUNT_SESSION))
      .toMatchObject({ unavailable: "profile", account: "Work" });
  });

  it.skipIf(process.platform === "win32")("names an account's own Codex folder only while it is in use, and only a private folder of this user's", async () => {
    const a = await accountFixture();
    const look = (s: unknown, platform = process.platform) => chosenCodexAccountFolder(s, { store: a.store, platform });
    expect(await look(a.chosen)).toBe(a.managed);
    expect(await look(null)).toBeNull();
    expect(await look({ ...a.chosen, available: false })).toBeNull();
    expect(await look({ ...a.chosen, profileId: "work" }), "the id must be the folder's own").toBeNull();
    expect(await look({ ...a.chosen, home: a.codexHome }), "the deck's own folder is not an account's").toBeNull();
    expect(await look({ ...a.chosen, home: "codex-profiles/0123456789abcdef0123456789abcdef" })).toBeNull();
    expect(await look(a.chosen, "win32")).toBeNull();
    // A folder the deck made for an account lives in its store; one the user added may live anywhere.
    const added = join(a.store, "..", "codex-work");
    await mkdir(added, { recursive: true });
    await chmod(added, 0o700);
    const addedId = profileIdOf(await realpath(added));
    expect(await look({ ...a.chosen, home: added, profileId: addedId, managedProfiles: [] })).toBe(await realpath(added));
    expect(await look({ ...a.chosen, home: added, profileId: addedId, managedProfiles: [{ id: addedId, label: "Work" }] })).toBeNull();
    // Others may not write in it.
    await chmod(a.managed, 0o770);
    expect(await look(a.chosen)).toBeNull();
    await chmod(a.managed, 0o702);
    expect(await look(a.chosen)).toBeNull();
  });

  it("names the transcript of a listed saved conversation, by provider and id, and nothing it does not list", async () => {
    const f = await fixture();
    expect(await savedTranscriptPath("claude", CLAUDE, { read: f.read })).toBe(f.claude);
    expect(await savedTranscriptPath("claude", CLAUDE.toUpperCase(), { read: f.read })).toBe(f.claude);
    expect(await savedTranscriptPath("codex", CODEX, { read: f.read })).toBe(f.codex);
    expect(await savedTranscriptPath("codex", CLAUDE, { read: f.read }), "another provider's id").toBeNull();
    expect(await savedTranscriptPath("claude", "00000000-0000-4000-8000-000000000000", { read: f.read })).toBeNull();
    expect(await savedTranscriptPath("claude", undefined as unknown as string, { read: f.read })).toBeNull();
  });

  it("ignores multiply linked transcripts", async () => {
    const f = await fixture();
    await link(f.claude, join(f.claudeRoot, "-repo", `${CODEX}.jsonl`));
    expect((await f.read()).rows.map(row => row.id)).toEqual([CODEX]);
  });

  it("preserves provider and folder in the workspace for a session the board never saw", () => {
    const history = { id: CODEX, provider: "codex" as const, cwd: "/demo", title: "Developer", updatedAt: 1, unavailable: null };
    expect(stageShowFor({ kind: "session", id: CODEX, history }, new Map(), 1)).toMatchObject({
      kind: "session", session: { ref: { sessionId: CODEX, provider: "codex", cwd: "/demo", saved: true }, name: "Developer" },
    });
  });

  it("labels unnamed sessions with the first thing the person typed", async () => {
    const f = await fixture();
    const dir = join(f.claudeRoot, "-repo");
    const make = (n: number) => `0000000${n}-31a3-4b01-8a90-16c4015729bc`;
    const write = (id: string, ...rows: object[]) => writeFile(join(dir, `${id}.jsonl`), rows.map(r => JSON.stringify({ sessionId: id, cwd: f.project, ...r })).join("\n") + "\n");
    await write(make(1), { type: "user", message: { role: "user", content: "Fix the login redirect loop on Safari" } });
    await write(make(2), { type: "user", message: { role: "user", content: [{ type: "text", text: "Add a CSV export to the invoices page" }] } });
    // Hook output, a slash command, a reminder, a tool result and an image: none of it is a title.
    await write(make(3),
      { type: "user", isMeta: true, message: { role: "user", content: "<local-command-caveat>Caveat: ignore</local-command-caveat>" } },
      { type: "user", message: { role: "user", content: "<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>" } },
      { type: "user", message: { role: "user", content: "<local-command-stdout></local-command-stdout>" } },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "<system-reminder>stay brief</system-reminder>" }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "secret output" }] } },
      { type: "user", message: { role: "user", content: [{ type: "image", source: {} }, { type: "text", text: "[Image #1]" }] } });
    await write(make(4), { type: "summary", summary: "Refactor billing webhooks" }, { type: "user", message: { role: "user", content: "never shown" } });
    await write(make(5), { type: "ai-title", aiTitle: "Tidy the release notes" });
    const rows = (await f.read()).rows;
    const title = (n: number) => rows.find(row => row.id === make(n))?.title;
    expect(title(1)).toBe("Fix the login redirect loop on Safari");
    expect(title(2)).toBe("Add a CSV export to the invoices page");
    expect(title(3)).toBe("vacationcrm");
    expect(title(4)).toBe("Refactor billing webhooks");
    expect(title(5)).toBe("Tidy the release notes");
    expect(rows.find(row => row.id === CLAUDE)?.title).toBe("Developer");
    expect(JSON.stringify(rows)).not.toContain("secret output");
    expect(JSON.stringify(rows)).not.toContain("never shown");
  });

  it("titles a Claude session by the agent-name Claude prints, over a custom title that says something else", async () => {
    const f = await fixture();
    await writeFile(f.claude, [
      { type: "user", sessionId: CLAUDE, cwd: f.project, message: { content: "private prompt" } },
      { type: "agent-name", sessionId: CLAUDE, agentName: "llm token cost" },
      { type: "custom-title", sessionId: CLAUDE, customTitle: "Designer and Architect" },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    expect((await f.read()).rows.find(row => row.id === CLAUDE)?.title).toBe("llm token cost");
  });

  it("labels an unnamed Codex rollout with the typed message, not the instructions preamble", async () => {
    const f = await fixture();
    const id = "b8cf29c0-4cf5-4210-a277-404152cbfd3b";
    const dir = join(f.codexHome, "sessions", "2025", "10", "21");
    await mkdir(dir, { recursive: true });
    const rows = [
      { type: "session_meta", payload: { id, cwd: f.project } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /repo\n<INSTRUCTIONS>be nice</INSTRUCTIONS>" }] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context><cwd>/repo</cwd></environment_context>" }] } },
      { type: "event_msg", payload: { type: "user_message", message: "Port the importer to async iterators" } },
    ];
    await writeFile(join(dir, `rollout-2025-10-21T04-03-02-${id}.jsonl`), rows.map(r => JSON.stringify(r)).join("\n") + "\n");
    const found = (await f.read()).rows.find(row => row.id === id);
    expect(found?.title).toBe("Port the importer to async iterators");
    // a thread name from Codex still wins
    expect((await f.read()).rows.find(row => row.id === CODEX)?.title).toBe("Developer");
  });

  it("searches the shown title and project, not the folders above it", async () => {
    const f = await fixture();
    const id = "00000009-31a3-4b01-8a90-16c4015729bc";
    await writeFile(join(f.claudeRoot, "-repo", `${id}.jsonl`), JSON.stringify({ type: "user", sessionId: id, cwd: f.project, message: { role: "user", content: "Rotate the staging certificates" } }) + "\n");
    expect((await list(f.read, "q=staging%20cert")).body.rows.map((row: { id: string }) => row.id)).toEqual([id]);
    expect((await list(f.read, "q=vacationcrm&provider=claude")).body.rows).toHaveLength(2);
    expect((await list(f.read, `q=${encodeURIComponent(join(f.project, ".."))}`)).body.rows).toHaveLength(0);
  });

  it("shows one row for a session present in two profile roots and keeps real look-alikes", async () => {
    const f = await fixture();
    const other = join(f.claudeRoot, "..", "..", "work", "projects");
    await mkdir(join(other, "-repo"), { recursive: true });
    // the same conversation, copied into a second profile
    await writeFile(join(other, "-repo", `${CLAUDE}.jsonl`), JSON.stringify({ type: "custom-title", sessionId: CLAUDE, customTitle: "Developer", cwd: f.project }) + "\n");
    // two different conversations with identical title and project
    for (const id of ["0000000a-31a3-4b01-8a90-16c4015729bc", "0000000b-31a3-4b01-8a90-16c4015729bc"]) {
      await writeFile(join(other, "-repo", `${id}.jsonl`), JSON.stringify({ type: "user", sessionId: id, cwd: f.project, message: { role: "user", content: "Same words" } }) + "\n");
    }
    const read = createSessionHistoryReader({ selection: f.selection, claudeRoots: () => [f.claudeRoot, other], activeClaude: () => f.claudeRoot });
    const body = (await list(read, "provider=claude")).body;
    const ids = body.rows.map((row: { id: string }) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id: string) => id === CLAUDE)).toHaveLength(1);
    expect(body.rows.filter((row: { title: string }) => row.title === "Same words")).toHaveLength(2);
    // two roots: every row says whose it is; the copy kept is the resumable one
    expect(body.rows.map((row: { profile: string }) => row.profile).sort()).toEqual(["claude", "work", "work"].sort());
    expect(body.rows.find((row: { id: string }) => row.id === CLAUDE)).toMatchObject({ profile: "claude", unavailable: null });
    // a single root names nothing
    expect((await list(f.read, "")).body.rows.every((row: { profile?: string }) => row.profile === undefined)).toBe(true);
  });

  it("pages by position, so history that changes between pages repeats and skips nothing", async () => {
    const f = await fixture();
    const dir = join(f.claudeRoot, "-repo");
    const id = (n: number) => `${n.toString(16).padStart(8, "0")}-31a3-4b01-8a90-16c4015729bc`;
    for (let n = 1; n <= 40; n++) {
      const path = join(dir, `${id(n)}.jsonl`);
      await writeFile(path, JSON.stringify({ type: "user", sessionId: id(n), cwd: f.project, message: { role: "user", content: `Task ${n}` } }) + "\n");
      await utimes(path, 100000 + n, 100000 + n);
    }
    let now = 0;
    const read = createSessionHistoryReader({ selection: f.selection, claudeRoots: () => [f.claudeRoot], activeClaude: () => f.claudeRoot, now: () => now });
    const first = (await list(read, "provider=claude")).body;
    expect(first.rows).toHaveLength(30);
    expect(typeof first.next).toBe("string");
    // while the list is open, a newer session appears and the snapshot refreshes
    const fresh = join(dir, `${id(99)}.jsonl`);
    await writeFile(fresh, JSON.stringify({ type: "user", sessionId: id(99), cwd: f.project, message: { role: "user", content: "Brand new" } }) + "\n");
    await utimes(fresh, 200000, 200000);
    now = 60_000;
    const second = (await list(read, `provider=claude&after=${encodeURIComponent(first.next)}`)).body;
    const all = [...first.rows, ...second.rows].map((row: { id: string }) => row.id);
    expect(new Set(all).size).toBe(all.length);
    // the 41 stored sessions in all (40 + Developer) minus the newer one that came in above the cursor
    expect(all.filter((x: string) => x !== id(99))).toHaveLength(41);
    expect(second.next).toBeNull();
    expect((await list(read, "after=nope")).status).toBe(400);
  });
});

describe("prompt labels", () => {
  it("collapses whitespace and cuts long text on a word boundary", () => {
    expect(promptLabel("  fix\n\n the   build \t now ")).toBe("fix the build now");
    const long = promptLabel("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long.endsWith("word\u2026")).toBe(true);
    expect(Array.from(promptLabel("x".repeat(200)))).toHaveLength(81);
  });

  it("skips wrappers, reminders, hook output and placeholders", () => {
    for (const text of ["", "   ", "<system-reminder>x</system-reminder>", "<command-name>/model</command-name>", "<local-command-stdout>ok</local-command-stdout>",
      "Stop hook feedback: nope", "[Image #2]", "[Request interrupted by user]", "<user-prompt-submit-hook>x</user-prompt-submit-hook>"]) {
      expect(promptLabel(text)).toBe("");
    }
    expect(promptLabel("<system-reminder>x</system-reminder>Rename the module")).toBe("Rename the module");
  });
});
