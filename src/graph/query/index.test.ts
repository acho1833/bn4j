import { createTRPCClient, httpLink } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { AppRouter } from "../../server/router";
import { createLiveQuery, type ReadClient, type ReadPage } from ".";

const node = (id: string) => ({ id, labels: [], properties: {} });
const scope = {
  nodeId: "a",
  direction: "both",
  relationshipType: null,
} as const;
function page(ids = ["a"], cursor: string | null = null): ReadPage {
  return {
    graph: { nodes: ids.map(node), relationships: [] },
    recordCount: ids.length,
    hasMore: cursor !== null,
    execution: { template: "actual template", parameters: { fetchLimit: 3 } },
    paging: { limit: 2, hasMore: cursor !== null, nextCursor: cursor },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness() {
  const initial =
    vi.fn<
      (...args: Parameters<ReadClient["initial"]["query"]>) => Promise<ReadPage>
    >();
  const neighborhood =
    vi.fn<
      (
        ...args: Parameters<ReadClient["neighborhood"]["query"]>
      ) => Promise<ReadPage>
    >();
  const query = createLiveQuery({
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  } as ReadClient);
  return { query, initial, neighborhood };
}
const tick = () => Promise.resolve();

describe("live query boundary", () => {
  it("does not send pre-aborted reads and rejects malformed wire pages without losing graph", async () => {
    const { query, initial } = harness();
    const controller = new AbortController();
    controller.abort();
    await query.initial({ limit: 2 }, controller.signal);
    expect(initial).not.toHaveBeenCalled();
    expect(query.getState().status).toBe("cancelled");
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 2 });
    const previous = query.getState().graph;
    initial.mockResolvedValueOnce({
      ...page(),
      paging: undefined,
    } as unknown as ReadPage);
    await query.initial({ limit: 2 });
    expect(query.getState()).toMatchObject({
      graph: previous,
      status: "error",
      error: "decode",
    });
  });
  it("keeps B when A completes last and forwards supersession abort", async () => {
    const { query, initial } = harness();
    const a = deferred<ReadPage>();
    const b = deferred<ReadPage>();
    initial.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const first = query.initial({ limit: 1 });
    await tick();
    const second = query.initial({ limit: 2 });
    await tick();
    expect(initial.mock.calls[0][1]?.signal?.aborted).toBe(true);
    b.resolve(page(["b"]));
    await second;
    a.resolve(page(["a"]));
    await first;
    expect(query.getState().graph.nodes.map((n) => n.id)).toEqual(["b"]);
  });
  it("preserves useful graph on external cancellation, late success and read failure", async () => {
    const { query, initial } = harness();
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 2 });
    const previous = query.getState().graph;
    const late = deferred<ReadPage>();
    initial.mockReturnValueOnce(late.promise);
    const controller = new AbortController();
    const loading = query.initial({ limit: 2 }, controller.signal);
    await tick();
    controller.abort();
    await loading;
    expect(query.getState().status).toBe("cancelled");
    late.resolve(page(["late"]));
    await tick();
    expect(query.getState().graph).toBe(previous);
    initial.mockRejectedValueOnce(new Error("secret driver details"));
    await query.initial({ limit: 2 });
    expect(query.getState()).toMatchObject({
      graph: previous,
      status: "error",
      error: "read",
    });
    expect(JSON.stringify(query.getState())).not.toContain("secret");
  });
  it("deduplicates clicks, retries interrupted cursor, preserves parallel links and self loop", async () => {
    const { query, initial, neighborhood } = harness();
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 2 });
    neighborhood.mockResolvedValueOnce(page(["a", "b"], "next"));
    await query.neighborhood(scope, 2);
    const pending = deferred<ReadPage>();
    neighborhood.mockReturnValueOnce(pending.promise);
    const first = query.neighborhood(scope, 2);
    expect(query.neighborhood(scope, 2)).toBe(first);
    await tick();
    query.cancel();
    await first;
    const links = [
      { id: "r1", source: "a", target: "b", type: "T", properties: {} },
      { id: "r2", source: "a", target: "b", type: "T", properties: {} },
      { id: "loop", source: "a", target: "a", type: "T", properties: {} },
    ];
    neighborhood.mockResolvedValueOnce({
      ...page(["a", "b"]),
      graph: { nodes: [node("a"), node("b")], relationships: links },
    });
    await query.neighborhood(scope, 2);
    expect(neighborhood.mock.calls.map(([input]) => input.cursor)).toEqual([
      null,
      "next",
      "next",
    ]);
    expect(query.getState().graph.relationships).toHaveLength(3);
    expect(query.getState().result).toMatchObject({
      partial: false,
      exhausted: true,
    });
    await query.neighborhood(scope, 2);
    expect(neighborhood).toHaveBeenCalledTimes(3);
    pending.resolve(page(["late"]));
    await tick();
    expect(query.getState().graph.nodes).toHaveLength(2);
  });
  it("reproduces QA38: identical first-page requests share work, changed limit supersedes", async () => {
    const { query, initial, neighborhood } = harness();
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 1 });
    const stale = deferred<ReadPage>();
    neighborhood
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(page(["a", "new"]));
    const first = query.neighborhood(scope, 1);
    await tick();
    expect(query.neighborhood(scope, 1)).toBe(first);
    const changed = query.neighborhood(scope, 500);
    expect(changed).not.toBe(first);
    await changed;
    expect(neighborhood.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(neighborhood.mock.calls[1][0]).toEqual({
      ...scope,
      limit: 500,
      cursor: null,
    });
    stale.resolve(page(["stale"]));
    await first;
    await tick();
    expect(query.getState().graph.nodes.map((n) => n.id)).toEqual(["a", "new"]);
  });
  it("supersedes changed limits without resetting the cursor or accepting stale completion", async () => {
    const { query, initial, neighborhood } = harness();
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 2 });
    neighborhood.mockResolvedValueOnce(page(["a"], "next"));
    await query.neighborhood(scope, 2);
    const stale = deferred<ReadPage>();
    const newer = deferred<ReadPage>();
    neighborhood
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(newer.promise);
    const first = query.neighborhood(scope, 1);
    await tick();
    expect(query.neighborhood(scope, 1)).toBe(first);
    const changed = query.neighborhood(scope, 500);
    expect(changed).not.toBe(first);
    await tick();
    expect(neighborhood.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(neighborhood.mock.calls[2][0]).toEqual({
      ...scope,
      limit: 500,
      cursor: "next",
    });
    newer.resolve(page(["a", "new"], "after-new"));
    await changed;
    const accepted = query.getState();
    stale.resolve(page(["stale"]));
    await first;
    await tick();
    expect(query.getState()).toBe(accepted);
    neighborhood.mockRejectedValueOnce(new Error("read failed"));
    await query.neighborhood(scope, 3);
    neighborhood.mockResolvedValueOnce(page(["a", "new"]));
    await query.neighborhood(scope, 4);
    expect(
      neighborhood.mock.calls.slice(3).map(([input]) => input.cursor),
    ).toEqual(["after-new", "after-new"]);
    expect(query.getState().result?.exhausted).toBe(true);
    await query.neighborhood(scope, 5);
    expect(neighborhood).toHaveBeenCalledTimes(5);
  });
  it("invalidates pagination on filter change and ignores old filter response", async () => {
    const { query, initial, neighborhood } = harness();
    initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 2 });
    neighborhood.mockResolvedValueOnce(page(["a"], "old"));
    await query.neighborhood(scope, 2);
    const late = deferred<ReadPage>();
    neighborhood.mockReturnValueOnce(late.promise);
    const old = query.neighborhood(scope, 2);
    await tick();
    query.setScope({ ...scope, direction: "incoming", relationshipType: "T" });
    await old;
    neighborhood.mockResolvedValueOnce(page(["a"]));
    await query.neighborhood(
      { ...scope, direction: "incoming", relationshipType: "T" },
      2,
    );
    expect(neighborhood.mock.calls.at(-1)?.[0]).toMatchObject({
      cursor: null,
      direction: "incoming",
      relationshipType: "T",
    });
    late.resolve(page(["stale"]));
    await tick();
    expect(query.getState().graph.nodes).toHaveLength(1);
    expect(query.getState().result).toMatchObject({
      noNewNeighbors: true,
      exhausted: true,
    });
  });
  it("preserves graph and cursor after failed merge, distinguishes empty and partial initial results", async () => {
    const { query, initial, neighborhood } = harness();
    initial.mockResolvedValueOnce(page([], null));
    await query.initial({ limit: 2 });
    expect(query.getState().result).toMatchObject({
      empty: true,
      partial: false,
    });
    initial.mockResolvedValueOnce({
      ...page(["a"], "unused"),
      paging: { limit: 2, hasMore: true, nextCursor: null },
    });
    await query.initial({ limit: 2 });
    expect(query.getState().result).toMatchObject({
      empty: false,
      partial: true,
      exhausted: false,
    });
    const previous = query.getState().graph;
    neighborhood.mockResolvedValueOnce({
      ...page(),
      graph: {
        nodes: [],
        relationships: [
          {
            id: "bad",
            source: "a",
            target: "missing",
            type: "T",
            properties: {},
          },
        ],
      },
    });
    await query.neighborhood(scope, 2);
    expect(query.getState()).toMatchObject({
      graph: previous,
      status: "error",
      error: "merge",
    });
    neighborhood.mockResolvedValueOnce(page());
    await query.neighborhood(scope, 2);
    expect(neighborhood.mock.calls.at(-1)?.[0].cursor).toBeNull();
    await query.initial({ limit: 501 });
    expect(query.getState().error).toBe("validation");
    expect(initial).toHaveBeenCalledTimes(2);
  });
  it("uses real typed client serialization and forwards abort to mocked HTTP transport", async () => {
    const requests: { url: string; signal: AbortSignal | null | undefined }[] =
      [];
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      requests.push({ url: String(input), signal: init?.signal });
      const data = requests.length === 2 ? page(["a"], "next") : page();
      return new Response(JSON.stringify({ result: { data } }), {
        headers: { "content-type": "application/json" },
      });
    });
    const client = createTRPCClient<AppRouter>({
      links: [httpLink({ url: "http://test.invalid/trpc", fetch: transport })],
    });
    const query = createLiveQuery(client);
    await query.initial({ limit: 2 });
    await query.neighborhood(scope, 2);
    expect(new URL(requests[0].url).pathname).toBe("/trpc/initial");
    expect(
      JSON.parse(new URL(requests[0].url).searchParams.get("input") ?? ""),
    ).toEqual({ limit: 2 });
    expect(
      JSON.parse(new URL(requests[1].url).searchParams.get("input") ?? ""),
    ).toEqual({ ...scope, limit: 2, cursor: null });
    expect(query.getState().result?.execution).toEqual(page().execution);
    transport.mockImplementationOnce(
      (_input, init) =>
        new Promise((_yes, no) => {
          init?.signal?.addEventListener(
            "abort",
            () => no(new Error("abort")),
            { once: true },
          );
          requests.push({ url: String(_input), signal: init?.signal });
        }),
    );
    const loading = query.neighborhood(scope, 1);
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const changed = query.neighborhood(scope, 500);
    await changed;
    await loading;
    expect(requests[2].signal?.aborted).toBe(true);
    expect(
      JSON.parse(new URL(requests[3].url).searchParams.get("input") ?? ""),
    ).toEqual({ ...scope, limit: 500, cursor: "next" });
  });
});
