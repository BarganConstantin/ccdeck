import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — server JS
import { createIntegrationsStore } from "../../server/integrations/store.mjs";
// @ts-expect-error — server JS
import { handleIntegrations } from "../../server/integrations/routes.mjs";
// @ts-expect-error — server JS
import { createGithubClient } from "../../server/github-api.mjs";

const PERSONAL = "opaque-personal-test-credential";
const CORPORATE = "opaque-corporate-test-credential";
const REPLACEMENT = "opaque-replacement-test-credential";
const accounts = new Map([[PERSONAL, { id: 101, login: "personal" }], [CORPORATE, { id: 202, login: "corporate" }], [REPLACEMENT, { id: 303, login: "replacement" }]]);
const remoteRepo = { databaseId: 42, nameWithOwner: "org/repo", name: "repo", url: "https://github.com/org/repo", owner: { __typename: "Organization" } };
const json = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...extra } });
let server: Server;
let base: string;
let dir: string;
let repository: string;
let worktree: string;
let personalId: string;
let corporateId: string;
let delaying: (() => Promise<void>) | undefined;
const usedTokens: string[] = [];

const collection = "/api/integrations/connections";
const connection = (id: string) => `${collection}/${id}`;
const repositories = (id: string) => `/api/integrations/github/${id}/repos`;
const bindingLookup = "/api/integrations/github-binding";

async function api(path: string, method = "GET", body?: Record<string, unknown>) {
  const res = await fetch(base + path, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  return { status: res.status, body: await res.json() };
}

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ccdeck-github-accounts-"));
  repository = await mkdtemp(join(dir, "repository-"));
  worktree = join(dir, "worktree");
  git(repository, "init");
  git(repository, "remote", "add", "origin", "git@corporate-alias:org/repo.git");
  git(repository, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "fixture");
  git(repository, "worktree", "add", "--detach", worktree, "HEAD");
  const store = createIntegrationsStore({ dir: () => dir });
  const fetchImpl = async (url: string, init: RequestInit) => {
    const token = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    usedTokens.push(token);
    if (url.endsWith("/user")) return accounts.has(token) ? json(accounts.get(token)) : json({ message: "Bad credentials" }, 401);
    const { query } = JSON.parse(String(init.body));
    if (query.includes("viewer")) {
      if (token === PERSONAL && delaying) await delaying();
      return json({ data: { viewer: { repositories: { nodes: [remoteRepo], pageInfo: { hasNextPage: false } } } } });
    }
    return json({ data: { repository: remoteRepo } });
  };
  server = createServer((req, res) => {
    handleIntegrations(req, res, new URL(req.url!, "http://localhost"), { store, fetchImpl })
      .catch(() => { res.writeHead(500); res.end("{}"); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  personalId = (await api(collection, "POST", { kind: "github", input: { token: PERSONAL } })).body.connection.id;
  corporateId = (await api(collection, "POST", { kind: "github", input: { token: CORPORATE } })).body.connection.id;
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (dir) rmTempDir(dir);
});

describe("simultaneous GitHub accounts", () => {
  it("discards an in-flight read across disable and re-enable and preserves the other account", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let started!: () => void;
    const connected = new Promise<void>(resolve => { started = resolve; });
    delaying = () => { started(); return pending; };
    const old = api(repositories(personalId));
    await connected;
    try {
      const off = await api(connection(personalId), "PATCH", { enabled: false });
      expect(off.body.connection.enabled).toBe(false);
      const count = usedTokens.length;
      expect((await api(repositories(personalId))).status).toBe(403);
      expect((await api(`${connection(personalId)}/test`, "POST", {})).status).toBe(403);
      expect(usedTokens).toHaveLength(count);
      expect((await api(repositories(corporateId))).status).toBe(200);
      expect(usedTokens.at(-1)).toBe(CORPORATE);
      expect((await api(connection(personalId), "PATCH", { enabled: true })).body.connection.enabled).not.toBe(false);
    } finally {
      delaying = undefined;
      finish();
    }
    expect((await old).status).toBe(403);
    expect((await api(repositories(personalId))).status).toBe(200);
    expect(usedTokens.at(-1)).toBe(PERSONAL);
  });

  it("resolves a worktree's explicit binding with the chosen account and clears it after an account change", async () => {
    const local = { directory: repository, remote: "origin" };
    const choose = (id: string) => api(`${connection(id)}/repository-binding`, "POST", { ...local, repo: "org/repo" });
    expect((await api(bindingLookup, "POST", local)).status).toBe(404);
    const first = await choose(personalId);
    expect(first.status).toBe(200);
    expect(usedTokens.at(-1)).toBe(PERSONAL);
    expect(JSON.stringify(first.body)).not.toContain(repository);
    expect(JSON.stringify(first.body)).not.toContain("remoteFingerprint");
    const fromWorktree = { ...local, directory: worktree };
    expect((await api(bindingLookup, "POST", fromWorktree)).body).toMatchObject({ connectionId: personalId, repo: "org/repo" });
    expect(usedTokens.at(-1)).toBe(PERSONAL);
    expect((await choose(corporateId)).status).toBe(200);
    expect((await api(bindingLookup, "POST", fromWorktree)).body.connectionId).toBe(corporateId);
    expect(usedTokens.at(-1)).toBe(CORPORATE);
    expect((await api(connection(corporateId), "PATCH", { input: { token: REPLACEMENT } })).body.connection.account.id).toBe("303");
    expect((await api(bindingLookup, "POST", local)).status).toBe(404);
  });

  it("does not authorize a token whose metadata commit did not finish", async () => {
    const secretsFile = join(dir, "integrations-secrets.json");
    const previous = await readFile(secretsFile, "utf8");
    const changed = JSON.parse(previous);
    changed.secrets[personalId] = CORPORATE;
    await writeFile(secretsFile, JSON.stringify(changed));
    try {
      const count = usedTokens.length;
      expect((await api(repositories(personalId))).status).toBe(401);
      expect(usedTokens).toHaveLength(count);
      const listed = (await api("/api/integrations")).body.connections;
      expect(listed.find((conn: { id: string }) => conn.id === personalId)).toMatchObject({ tokenSaved: false });
      expect(JSON.stringify(listed)).not.toContain("secretDigest");
    } finally {
      await writeFile(secretsFile, previous);
    }
  });

  it("holds a rate-limited client's API requests without affecting another connection", async () => {
    let now = 0;
    let blockedCalls = 0;
    const limited = createGithubClient({ token: PERSONAL, now: () => now, fetchImpl: async () => {
      blockedCalls++;
      return blockedCalls === 1 ? json({ message: "secondary rate limit" }, 429, { "retry-after": "15" }) : json(accounts.get(PERSONAL));
    } });
    const independent = createGithubClient({ token: CORPORATE, now: () => now, fetchImpl: async () => json(accounts.get(CORPORATE)) });
    await expect(limited.validate()).rejects.toMatchObject({ kind: "rate-limit", retryAfter: 15 });
    await expect(limited.validate()).rejects.toMatchObject({ kind: "rate-limit", retryAfter: 15 });
    expect(blockedCalls).toBe(1);
    await expect(independent.validate()).resolves.toMatchObject({ account: { login: "corporate" } });
    now = 15_000;
    await expect(limited.validate()).resolves.toMatchObject({ account: { login: "personal" } });
    expect(blockedCalls).toBe(2);
  });
});
