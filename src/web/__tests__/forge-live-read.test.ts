import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flush } from "./fake-react";
import { keepRead, forgeReadPath, keptRead, FRESH_MS } from "../forge-panel";
import type { ForgePagesState, ForgeReadState } from "../use-forge-read";
vi.mock("react", async () => (await import("./fake-react")).react);
const { useForgePages, useForgeRead } = await import("../use-forge-read");

let serial = 0;
const scopeName = () => `github:live-${++serial}`;
const answer = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const failure = (kind: string, extra: object = {}, status = 429) => new Response(JSON.stringify({ ok: false, error: { kind, message: "limit", ...extra } }), { status });
function deferredApi() {
  const calls: Array<{ path: string; signal?: AbortSignal | null; resolve: (r: Response) => void }> = [];
  const api = vi.fn((path: string, init?: RequestInit) => new Promise<Response>(resolve => { calls.push({ path, signal: init?.signal, resolve }); }));
  return { api, calls };
}
const old = () => Date.now() - FRESH_MS - 1000;
const views: Array<() => void> = [];
afterEach(() => { for (const unmount of views.splice(0)) unmount(); });

describe("reading again while the panel is open", () => {
  it("draws the kept answer at once, reads again when it is older than the open threshold, then swaps", async () => {
    const scope = scopeName();
    keepRead(`${scope}\nbranches`, { data: { items: ["a"] }, loadedAt: old(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgeReadState<{ items: string[] }>;
    views.push(mount(() => { state = useForgeRead(api, scope, "branches"); return null; }, {}).unmount);
    expect(state.data).toEqual({ items: ["a"] });
    expect(state.loading).toBe(true);
    expect(api).toHaveBeenCalledTimes(1);
    calls[0].resolve(answer({ items: ["a", "b"] })); await flush();
    expect(state.data).toEqual({ items: ["a", "b"] });
    expect(state.loading).toBe(false);
  });

  it("reads a fresh kept answer once, not again", () => {
    const scope = scopeName();
    keepRead(`${scope}\nbranches`, { data: { items: ["a"] }, loadedAt: Date.now() - 1000, error: null });
    const { api } = deferredApi();
    views.push(mount(() => useForgeRead(api, scope, "branches"), {}).unmount);
    expect(api).not.toHaveBeenCalled();
  });

  it("reads again when the panel's counter moves, keeping the rows on screen meanwhile", async () => {
    const scope = scopeName();
    keepRead(`${scope}\nbranches`, { data: { items: ["a"] }, loadedAt: Date.now(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgeReadState<{ items: string[] }>;
    const view = mount(({ n }: { n: number }) => { state = useForgeRead(api, scope, "branches", {}, n); return null; }, { n: 0 });
    views.push(view.unmount);
    view.rerender({ n: 1 });
    expect(state.loading).toBe(true);
    expect(state.data).toEqual({ items: ["a"] });
    calls[0].resolve(answer({ items: ["c"] })); await flush();
    expect(state.data).toEqual({ items: ["c"] });
  });

  it("keeps the last answer and says it is stale when a read fails, with the rate limit's wait", async () => {
    const scope = scopeName();
    keepRead(`${scope}\nbranches`, { data: { items: ["a"] }, loadedAt: old(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgeReadState<{ items: string[] }>;
    views.push(mount(() => { state = useForgeRead(api, scope, "branches"); return null; }, {}).unmount);
    calls[0].resolve(failure("rate-limit", { retryAfter: 120, status: 429 })); await flush();
    expect(state.data).toEqual({ items: ["a"] });
    expect(state.stale).toBe(true);
    expect(state.error).toMatchObject({ kind: "rate-limit", retryAfter: 120 });
    expect(state.loadedAt).not.toBeNull();
  });

  it("shares one request between two components asking for the same read", async () => {
    const scope = scopeName();
    const { api, calls } = deferredApi();
    const seen: Array<ForgeReadState<string[]>> = [];
    const view = mount(() => { seen[0] = useForgeRead(api, scope, "branches"); seen[1] = useForgeRead(api, scope, "branches"); return null; }, {});
    views.push(view.unmount);
    expect(api).toHaveBeenCalledTimes(1);
    calls[0].resolve(answer(["a"])); await flush();
    expect(seen[0].data).toEqual(["a"]);
    expect(seen[1].data).toEqual(["a"]);
  });

  it("does not cancel or restart a read that a refresh re-asks while it is out", async () => {
    const scope = scopeName();
    keepRead(`${scope}\nbranches`, { data: ["a"], loadedAt: old(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgeReadState<string[]>;
    const view = mount(({ n }: { n: number }) => { state = useForgeRead(api, scope, "branches", {}, n); return null; }, { n: 0 });
    views.push(view.unmount);
    view.rerender({ n: 1 }); await flush();
    expect(api).toHaveBeenCalledTimes(1);
    expect(calls[0].signal?.aborted).toBe(false);
    calls[0].resolve(answer(["b"])); await flush();
    expect(state.data).toEqual(["b"]);
  });

  it("ignores a late answer for the project left behind", async () => {
    const scope = scopeName();
    keepRead(`${scope}\n${forgeReadPath("branches", { repo: "two" })}`, { data: ["two"], loadedAt: Date.now(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgeReadState<string[]>;
    const view = mount(({ repo }: { repo: string }) => { state = useForgeRead(api, scope, "branches", { repo }); return null; }, { repo: "one" });
    views.push(view.unmount);
    view.rerender({ repo: "two" }); await flush();
    calls[0].resolve(answer(["one-late"])); await flush();
    expect(calls[0].signal?.aborted).toBe(true);
    expect(state.data).toEqual(["two"]);
    expect(keptRead(`${scope}\n${forgeReadPath("branches", { repo: "one" })}`).data).toBeNull();
  });
});

describe("a refresh of a list that has loaded more pages", () => {
  it("swaps in the new first page and keeps the later pages, less rows the first page now holds", async () => {
    const scope = scopeName();
    const read = `${scope}\n${forgeReadPath("changes", { repo: "r" })}`;
    keepRead(read, { data: { items: [{ repo: "r", number: 1 }, { repo: "r", number: 2 }], next: "c1", total: 5 }, loadedAt: old(), error: null });
    keepRead(`${read}\nmore`, { data: { items: [{ repo: "r", number: 3 }, { repo: "r", number: 4 }], next: "c2", base: keptBase(read) }, loadedAt: old(), error: null });
    const { api, calls } = deferredApi();
    let state!: ForgePagesState<{ repo: string; number: number }>;
    views.push(mount(() => { state = useForgePages(api, scope, "changes", { repo: "r" }); return null; }, {}).unmount);
    expect(state.data?.items.map(i => i.number)).toEqual([1, 2, 3, 4]);
    // The new first page has a new row on top and has pushed 3 into it.
    calls[0].resolve(answer({ items: [{ repo: "r", number: 9 }, { repo: "r", number: 1 }, { repo: "r", number: 2 }, { repo: "r", number: 3 }], next: "c1", total: 6 })); await flush();
    expect(state.data?.items.map(i => i.number)).toEqual([9, 1, 2, 3, 4]);
  });
});
function keptBase(key: string) { return keptRead(key).loadedAt; }
