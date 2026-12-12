import { describe, expect, it, vi } from "vitest";
import type { ReadClient, ReadPage } from ".";
import { createSessionHistory, type HistoryContext } from "./history";
import { createWorkspaceQuery } from "./workspace";

const context = () => ({
  tab: Symbol(),
  source: { kind: "live" as const, connection: Symbol(), database: Symbol() },
});
const scope = {
  nodeId: "sensitive-id",
  direction: "both",
  relationshipType: null,
} as const;
const page = (partial = false, count = 7): ReadPage => ({
  graph: {
    nodes: [{ id: scope.nodeId, labels: [], properties: {} }],
    relationships: [],
  },
  recordCount: count,
  hasMore: partial,
  paging: {
    limit: 10,
    hasMore: partial,
    nextCursor: partial ? "private-cursor" : null,
  },
  execution: {
    template: "private query text",
    parameters: { secret: "private-value" },
  },
});
function harness() {
  const session = createSessionHistory();
  const origin = context();
  const initial = vi
    .fn<ReadClient["initial"]["query"]>()
    .mockResolvedValue(page());
  const neighborhood = vi
    .fn<ReadClient["neighborhood"]["query"]>()
    .mockResolvedValue(page());
  const query = createWorkspaceQuery(
    { initial: { query: initial }, neighborhood: { query: neighborhood } },
    { session, context: origin },
  );
  return {
    session,
    origin,
    initial,
    neighborhood,
    query,
    entries: () => session.searchHistory(origin),
  };
}
function delayed() {
  let resolve!: (page: ReadPage) => void;
  let started!: () => void;
  const ready = new Promise<void>((done) => {
    started = done;
  });
  const response = new Promise<ReadPage>((done) => {
    resolve = done;
  });
  return {
    ready,
    resolve,
    read: () => {
      started();
      return response;
    },
  };
}

describe("fixed workspace read history", () => {
  it("records accepted initial and partial neighborhood counts without sensitive data", async () => {
    const h = harness();
    await h.query.run({ operation: "initial", limit: 10 });
    h.neighborhood.mockResolvedValueOnce(page(true, 3));
    await h.query.run({ operation: "neighborhood", scope, limit: 10 });
    expect(h.entries()).toMatchObject([
      { operation: "neighborhood", status: "partial", rows: 3 },
      { operation: "initial", status: "success", rows: 7 },
    ]);
    for (const entry of h.entries()) {
      expect(Object.keys(entry).sort()).toEqual([
        "at",
        "id",
        "operation",
        "rows",
        "status",
      ]);
      expect(Number.isSafeInteger(entry.at)).toBe(true);
    }
    expect(JSON.stringify(h.entries())).not.toMatch(
      /private|sensitive|secret|cursor|template|parameters/,
    );
    expect(h.session.searchFavorites(h.origin)).toEqual([]);
  });

  it("records errors without borrowing retained rows or replacing accepted results", async () => {
    const h = harness();
    await h.query.run({ operation: "initial", limit: 10 });
    const retained = h.query.getState();
    h.initial.mockRejectedValueOnce(new Error("private transport failure"));
    await h.query.run({ operation: "initial", limit: 11 });
    expect(h.entries()[0]).toMatchObject({
      operation: "initial",
      status: "error",
    });
    expect(h.entries()[0]).not.toHaveProperty("rows");
    expect(h.query.getState().result).toBe(retained.result);
    expect(h.query.getState().graph).toBe(retained.graph);
    expect(h.query.getState().successful).toBe(retained.successful);
    h.initial.mockResolvedValueOnce({ ...page(), recordCount: Number.NaN });
    await h.query.run({ operation: "initial", limit: 12 });
    expect(h.entries()[0]).not.toHaveProperty("rows");
  });

  it("cancels once, settles before transport, ignores late completion and supports retry", async () => {
    const h = harness();
    const late = delayed();
    h.initial.mockImplementationOnce(late.read);
    const pending = h.query.run({ operation: "initial", limit: 10 });
    await late.ready;
    h.query.cancel();
    h.query.cancel();
    await pending;
    expect(h.entries()).toMatchObject([
      { status: "cancelled", operation: "initial" },
    ]);
    expect(h.entries()[0]).not.toHaveProperty("rows");
    await h.query.run({ operation: "initial", limit: 11 });
    const retained = h.query.getState();
    late.resolve(page(true, 99));
    await Promise.resolve();
    expect(h.entries()).toHaveLength(2);
    expect(h.entries()[0]).toMatchObject({ status: "success", rows: 7 });
    expect(h.query.getState().result).toBe(retained.result);
    h.query.cancel();
    expect(h.entries()).toHaveLength(2);
  });

  it.each(["tab", "connection", "database", "offline"] as const)(
    "isolates pending events across %s changes",
    async (change) => {
      const h = harness();
      const late = delayed();
      h.initial.mockImplementationOnce(late.read);
      const pending = h.query.run({ operation: "initial", limit: 10 });
      await late.ready;
      const other: HistoryContext =
        change === "offline"
          ? {
              tab: h.origin.tab,
              source: { kind: "offline", snapshot: Symbol() },
            }
          : {
              tab: change === "tab" ? Symbol() : h.origin.tab,
              source: {
                ...h.origin.source,
                ...(change === "connection" ? { connection: Symbol() } : {}),
                ...(change === "database" ? { database: Symbol() } : {}),
              },
            };
      h.query.setContext(other);
      await pending;
      expect(h.initial).toHaveBeenCalledTimes(1);
      expect(h.entries()).toMatchObject([{ status: "cancelled" }]);
      expect(h.session.searchHistory(other)).toEqual([]);
      await h.query.run({ operation: "initial", limit: 10 });
      late.resolve(page(true, 99));
      await Promise.resolve();
      expect(h.entries()).toHaveLength(1);
      expect(h.session.searchHistory(other)).toMatchObject([
        { status: "success", rows: 7 },
      ]);
    },
  );

  it("deduplicates concurrent calls and records no exhausted-page no-op", async () => {
    const h = harness();
    const late = delayed();
    h.initial.mockImplementationOnce(late.read);
    const first = h.query.run({ operation: "initial", limit: 10 });
    const second = h.query.run({ operation: "initial", limit: 10 });
    await late.ready;
    expect(first).toBe(second);
    late.resolve(page());
    await first;
    await h.query.run({ operation: "neighborhood", scope, limit: 10 });
    await h.query.run({ operation: "neighborhood", scope, limit: 10 });
    expect(h.neighborhood).toHaveBeenCalledTimes(1);
    expect(h.entries()).toHaveLength(2);
  });

  it("snapshots opaque context and cancels a superseded request before its late result", async () => {
    const h = harness();
    const late = delayed();
    h.initial.mockImplementationOnce(late.read);
    const pending = h.query.run({ operation: "initial", limit: 10 });
    await late.ready;
    await h.query.run({ operation: "initial", limit: 11 });
    await pending;
    late.resolve(page(true, 99));
    await Promise.resolve();
    expect(h.entries()).toMatchObject([
      { status: "success", rows: 7 },
      { status: "cancelled" },
    ]);
    const mutable = { tab: h.origin.tab, source: h.origin.source };
    h.query.setContext(mutable);
    mutable.tab = Symbol();
    await h.query.run({ operation: "initial", limit: 12 });
    expect(h.entries()).toHaveLength(3);
    expect(h.session.searchHistory(mutable)).toEqual([]);
  });

  it("keeps exact decode and validation diagnostics without counts from rejected pages", async () => {
    const h = harness();
    h.initial.mockResolvedValueOnce(null as unknown as ReadPage);
    await h.query.run({ operation: "initial", limit: 10 });
    expect(h.query.getState().error).toBe("decode");
    expect(h.entries()[0]).toMatchObject({ status: "error" });
    expect(h.entries()[0]).not.toHaveProperty("rows");
    await h.query.run({ operation: "initial", limit: 0 });
    expect(h.query.getState().error).toBe("validation");
    expect(h.initial).toHaveBeenCalledTimes(1);
    expect(h.entries()).toHaveLength(2);
  });

  it("cancels before transport starts and leaves equal opaque contexts pending", async () => {
    const h = harness();
    const pending = h.query.run({ operation: "initial", limit: 10 });
    h.query.cancel();
    await pending;
    expect(h.initial).not.toHaveBeenCalled();
    expect(h.entries()).toMatchObject([{ status: "cancelled" }]);
    const late = delayed();
    h.initial.mockImplementationOnce(late.read);
    const retry = h.query.run({ operation: "initial", limit: 10 });
    await late.ready;
    h.query.setContext({ tab: h.origin.tab, source: { ...h.origin.source } });
    late.resolve(page());
    await retry;
    expect(h.entries()).toMatchObject([
      { status: "success" },
      { status: "cancelled" },
    ]);
    h.query.setContext(null);
    await h.query.run({ operation: "initial", limit: 10 });
    expect(h.entries()).toHaveLength(2);
  });

  it("keeps an already accepted outcome when cancel races the wrapper continuation", async () => {
    const h = harness();
    const pending = h.query.run({ operation: "initial", limit: 10 });
    // Bounded microtask stepping targets the live acceptance/wrapper boundary.
    for (
      let step = 0;
      step < 100 && h.query.getState().status === "loading";
      step++
    )
      await Promise.resolve();
    expect(h.query.getState().status).toBe("success");
    expect(h.entries()).toEqual([]);
    h.query.cancel();
    await pending;
    expect(h.entries()).toMatchObject([{ status: "success", rows: 7 }]);
    expect(h.query.getState().successful).toMatchObject({
      operation: "initial",
    });
  });

  it("records scope-exit cancellation without replacing accepted graph or provenance", async () => {
    const h = harness();
    await h.query.run({ operation: "initial", limit: 10 });
    const retained = h.query.getState();
    const late = delayed();
    h.neighborhood.mockImplementationOnce(late.read);
    const pending = h.query.run({
      operation: "neighborhood",
      scope,
      limit: 10,
    });
    await late.ready;
    h.query.setScope(null);
    await pending;
    late.resolve(page(true, 99));
    await Promise.resolve();
    expect(h.entries()).toMatchObject([
      { operation: "neighborhood", status: "cancelled" },
      { operation: "initial", status: "success" },
    ]);
    expect(h.entries()[0]).not.toHaveProperty("rows");
    expect(h.query.getState().graph).toBe(retained.graph);
    expect(h.query.getState().successful).toBe(retained.successful);
  });

  it("records a failed merge without counting unaccepted records", async () => {
    const h = harness();
    await h.query.run({ operation: "initial", limit: 10 });
    const retained = h.query.getState();
    h.neighborhood.mockResolvedValueOnce({
      ...page(),
      graph: {
        nodes: [],
        relationships: [
          {
            id: "private-edge",
            source: scope.nodeId,
            target: "missing",
            type: "T",
            properties: {},
          },
        ],
      },
    });
    await h.query.run({ operation: "neighborhood", scope, limit: 10 });
    expect(h.query.getState().error).toBe("merge");
    expect(h.entries()[0]).toMatchObject({
      operation: "neighborhood",
      status: "error",
    });
    expect(h.entries()[0]).not.toHaveProperty("rows");
    expect(h.query.getState().graph).toBe(retained.graph);
    expect(h.query.getState().successful).toBe(retained.successful);
  });
});
