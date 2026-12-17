// #2179: forge-routes.mjs turns a panel's read — the path after
// /api/integrations/<kind>/<connId>/ and its query — into one call on the
// connection's GitHub or GitLab client.
//
// What these pin: each sub-path reaches its method with checked, typed
// arguments and defaults; a malformed parameter is a 400 before the forge is
// asked anything; only GET is served; an unknown read is a 404; and a forge's
// own failure answers 502 with its kind, never with the message of an error
// that was not the forge's.
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain JS module, no types
import { FORGE_READS, forgeRead } from "../../server/forge-routes.mjs";
// @ts-expect-error — plain JS module, no types
import { ForgeError } from "../../server/forge-http.mjs";

/** A client that records each call and answers with its name and arguments. */
function fakeClient(fail?: Error) {
  const calls: [string, unknown[]][] = [];
  const methods = [
    "listRepos", "listOrgs", "listBranches", "getBranch", "listChanges", "countChanges", "getChange", "listChangeCommits",
    "listChangePipelines", "listChangeFiles", "listPipelines", "getPipeline", "jobLogTail", "listIssues",
    "getIssue", "listIssueComments", "resolveRef",
  ];
  const client = Object.fromEntries(methods.map(m => [m, async (...args: unknown[]) => {
    calls.push([m, args]);
    if (fail) throw fail;
    return { m };
  }]));
  return { client, calls };
}

const read = (client: object, path: string, query = "", method = "GET") =>
  forgeRead(client, method, path, new URLSearchParams(query));

describe("reads reach their method", () => {
  it("passes typed arguments, with defaults for the words left out", async () => {
    const { client, calls } = fakeClient();
    expect(await read(client, "changes", "repo=group/sub/project&filter=review&cursor=abc")).toEqual({ status: 200, body: { ok: true, data: { m: "listChanges" } } });
    await read(client, "change", "repo=owner/repo&number=5093");
    await read(client, "change/files", "repo=owner/repo&number=12&cursor=2");
    await read(client, "pipeline", "repo=owner/repo&id=18512345678");
    // GitHub's other apps' check suites and a commit's statuses, as a pull
    // request's Pipelines section lists them.
    await read(client, "pipeline", "repo=owner/repo&id=suite:31415");
    await read(client, "pipeline", "repo=owner/repo&id=status:0123456789abcdef0123456789abcdef01234567");
    await read(client, "job-log", "repo=owner/repo&id=4242&lines=5000");
    await read(client, "issues");
    await read(client, "branch", "repo=owner/repo&name=feature/x-1");
    expect(calls).toEqual([
      ["listChanges", [{ repo: "group/sub/project", filter: "review", state: "open", sort: "created", cursor: "abc" }]],
      ["getChange", ["owner/repo", 5093]],
      ["listChangeFiles", ["owner/repo", 12, { cursor: "2" }]],
      ["getPipeline", ["owner/repo", 18512345678]],
      ["getPipeline", ["owner/repo", "suite:31415"]],
      ["getPipeline", ["owner/repo", "status:0123456789abcdef0123456789abcdef01234567"]],
      ["jobLogTail", ["owner/repo", "4242", { lines: 500 }]],
      ["listIssues", [{ repo: null, state: "open", cursor: undefined }]],
      ["getBranch", ["owner/repo", "feature/x-1"]],
    ]);
  });

  it("has a read for every method a client offers", () => {
    expect(FORGE_READS).toEqual([
      "repos", "orgs", "branches", "branch", "changes", "change-counts", "change", "change/commits", "change/pipelines",
      "change/files", "pipelines", "pipeline", "job-log", "issues", "issue", "issue/comments", "resolve",
    ]);
  });
});

describe("the organization filter", () => {
  it("hands a checked organization to repos, and none when it is left out or empty", async () => {
    const { client, calls } = fakeClient();
    await read(client, "repos", "org=acme-inc&search=api&cursor=2");
    await read(client, "repos", "org=my_group.2");
    await read(client, "repos", "org=");
    await read(client, "repos");
    expect(calls).toEqual([
      ["listRepos", [{ search: "api", cursor: "2", org: "acme-inc" }]],
      ["listRepos", [{ search: undefined, cursor: undefined, org: "my_group.2" }]],
      ["listRepos", [{ search: undefined, cursor: undefined, org: undefined }]],
      ["listRepos", [{ search: undefined, cursor: undefined, org: undefined }]],
    ]);
  });

  it("serves the organizations as a read of its own, GET only", async () => {
    const { client, calls } = fakeClient();
    expect(await read(client, "orgs")).toEqual({ status: 200, body: { ok: true, data: { m: "listOrgs" } } });
    expect((await read(client, "orgs", "", "POST")).status).toBe(405);
    expect(calls).toEqual([["listOrgs", []]]);
  });
});

describe("what is refused before the forge hears of it", () => {
  it.each([
    ["change", "repo=owner/repo&number=0"],
    ["change", "repo=owner/repo&number=12abc"],
    ["change", "number=3"],
    ["branches", "repo=../../etc"],
    ["branches", "repo=owner/repo?x=1"],
    ["branches", "repo=justone"],
    ["changes", "filter=everyone"],
    ["changes", "state=draft"],
    ["changes", "cursor=" + encodeURIComponent("a b")],
    ["pipeline", "repo=owner/repo&id=0"],
    ["pipeline", "repo=owner/repo&id=suite:"],
    ["pipeline", "repo=owner/repo&id=suite:12/../x"],
    ["pipeline", "repo=owner/repo&id=status:XYZ"],
    ["pipeline", "repo=owner/repo&id=run:12"],
    ["job-log", "repo=owner/repo&id=../../x"],
    ["branch", "repo=owner/repo&name=" + encodeURIComponent("a b")],
    ["resolve", "q=%20"],
    ["repos", "org=" + encodeURIComponent("a b")],
    ["repos", "org=a/b"],
    ["repos", "org=.."],
    ["repos", "org=" + "a".repeat(101)],
    ["repos", "org=acme%00"],
  ])("%s?%s is a 400", async (path, query) => {
    const { client, calls } = fakeClient();
    const r = await read(client, path, query);
    expect(r.status).toBe(400);
    expect(r.body.error.kind).toBe("invalid");
    expect(calls).toEqual([]);
  });

  it("serves GET only, and nothing it does not know", async () => {
    const { client, calls } = fakeClient();
    expect((await read(client, "changes", "", "POST")).status).toBe(405);
    expect((await read(client, "merge", "repo=a/b&number=1")).status).toBe(404);
    expect((await read(client, "constructor")).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("when the forge fails", () => {
  it("answers in the integrations' envelope, with the kind's status and the forge's wait", async () => {
    const { client } = fakeClient(new ForgeError("rate-limit", "API rate limit exceeded", { status: 403, retryAfter: 40 }));
    expect(await read(client, "branches", "repo=owner/repo")).toEqual({
      status: 429,
      body: { ok: false, error: { kind: "rate-limit", message: "API rate limit exceeded", status: 403, retryAfter: 40 } },
    });
  });

  it.each([
    ["auth", 401], ["expired", 401], ["permission", 403], ["not-found", 404],
    ["unreachable", 502], ["tls", 502], ["incompatible", 502], ["upstream", 502],
  ])("%s answers %i", async (kind, status) => {
    const { client } = fakeClient(new ForgeError(kind, "x"));
    expect((await read(client, "branches", "repo=owner/repo")).status).toBe(status);
  });

  it("does not pass on the message of an error that was not the forge's", async () => {
    const { client } = fakeClient(new Error("internal detail"));
    const r = await read(client, "branches", "repo=owner/repo");
    expect(r.body).toEqual({ ok: false, error: { kind: "upstream", message: "unexpected error reading the forge" } });
  });
});
