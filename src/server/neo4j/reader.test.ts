import { Effect } from "effect";
import neo4j from "neo4j-driver";
import { describe, expect, it, vi } from "vitest";
import {
  createReader,
  DISPOSABLE_ENDPOINT,
  GRAPH_PAGE_QUERY,
  type ReadSession,
} from "./index";

const env = {
  NEO4J_URI: DISPOSABLE_ENDPOINT,
  NEO4J_USERNAME: "neo4j",
  NEO4J_PASSWORD: "test-secret",
};
function setup(run: ReadSession["run"] = async () => ({ records: [] })) {
  const session = { run: vi.fn(run), close: vi.fn(async () => {}) };
  const driver = {
    session: vi.fn(() => session),
    close: vi.fn(async () => {}),
  };
  const factory = vi.fn(() => driver);
  return { session, driver, factory, read: createReader(env, factory) };
}
async function failure(effect: ReturnType<ReturnType<typeof createReader>>) {
  return Effect.runPromise(Effect.flip(effect));
}
const n = new neo4j.types.Node(
  neo4j.int(1),
  ["Person"],
  { count: neo4j.int("9223372036854775807") },
  "node:a",
);
const m = new neo4j.types.Node(neo4j.int(2), [], {}, "node:b");
const r = new neo4j.types.Relationship(
  neo4j.int(3),
  neo4j.int(1),
  neo4j.int(2),
  "KNOWS",
  { small: neo4j.int(4) },
  "rel:c",
  "node:a",
  "node:b",
);
const record = { get: (key: string) => ({ n, m, r })[key as "n" | "m" | "r"] };

describe("bounded disposable reader", () => {
  it("copies only measured driver summary timings without inventing missing values", async () => {
    const s = setup(async () => ({
      records: [],
      summary: {
        resultAvailableAfter: neo4j.int(0),
        resultConsumedAfter: 17,
      },
    }));
    expect(
      (await Effect.runPromise(s.read({ operation: "graphPage", limit: 1 })))
        .summary,
    ).toEqual({ availableAfterMs: 0, consumedAfterMs: 17 });
    const missing = setup(async () => ({
      records: [],
      summary: {
        resultConsumedAfter: -1,
      },
    }));
    expect(
      (
        await Effect.runPromise(
          missing.read({ operation: "graphPage", limit: 1 }),
        )
      ).summary,
    ).toEqual({ availableAfterMs: null, consumedAfterMs: null });
    expect(
      (
        await Effect.runPromise(
          setup().read({ operation: "graphPage", limit: 1 }),
        )
      ).summary,
    ).toBeUndefined();
  });
  it("times out a stalled read and closes resources", async () => {
    vi.useFakeTimers();
    try {
      const s = setup(() => new Promise(() => {}));
      const result = failure(s.read({ operation: "graphPage", limit: 1 }));
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await result).kind).toBe("timeout");
      expect(s.session.close).toHaveBeenCalledOnce();
      expect(s.driver.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("cleans up on Effect interruption", async () => {
    const s = setup(() => new Promise(() => {}));
    const controller = new AbortController();
    const result = Effect.runPromise(
      s.read({ operation: "graphPage", limit: 1 }),
      { signal: controller.signal },
    ).catch(() => undefined);
    await vi.waitFor(() => expect(s.session.run).toHaveBeenCalledOnce());
    controller.abort();
    await result;
    await vi.waitFor(() => expect(s.driver.close).toHaveBeenCalledOnce());
    expect(s.session.close).toHaveBeenCalledOnce();
  });
  it("keeps primary sanitized failure when cleanup also fails", async () => {
    const s = setup(async () => {
      throw { code: "Neo.ClientError.Security.Unauthorized" };
    });
    s.session.close.mockRejectedValue(new Error("test-secret"));
    s.driver.close.mockRejectedValue(new Error("test-secret"));
    expect(
      (await failure(s.read({ operation: "graphPage", limit: 1 }))).kind,
    ).toBe("authentication");
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it.each([
    null,
    {},
    { operation: "MATCH (n) DELETE n", limit: 1 },
    ...[0, -1, 501, 1.5, NaN, Infinity, "1"].map((limit) => ({
      operation: "graphPage",
      limit,
    })),
  ])("rejects invalid request before connection: %j", async (input) => {
    const s = setup();
    expect((await failure(s.read(input))).kind).toBe("validation");
    expect(s.factory).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { ...env, NEO4J_URI: "bolt://remote:7687" },
    { ...env, NEO4J_PASSWORD: "" },
  ])("rejects configuration without exposing it", async (environment) => {
    const s = setup();
    const error = await failure(
      createReader(
        environment,
        s.factory,
      )({ operation: "graphPage", limit: 1 }),
    );
    expect(error.kind).toBe("configuration");
    expect(JSON.stringify(error)).not.toContain("test-secret");
    expect(s.factory).not.toHaveBeenCalled();
  });
  it("caps rows, detects more, preserves exact integers, IDs and direction", async () => {
    const s = setup(async () => ({ records: [record, record] }));
    const page = await Effect.runPromise(
      s.read({ operation: "graphPage", limit: 1 }),
    );
    expect(page.recordCount).toBe(1);
    expect(page.hasMore).toBe(true);
    expect(page.graph.nodes).toEqual([
      {
        id: "node:a",
        labels: ["Person"],
        properties: { count: "9223372036854775807" },
      },
      { id: "node:b", labels: [], properties: {} },
    ]);
    expect(page.graph.relationships).toEqual([
      {
        id: "rel:c",
        source: "node:a",
        target: "node:b",
        type: "KNOWS",
        properties: { small: 4 },
      },
    ]);
    expect(s.session.run).toHaveBeenCalledWith(
      GRAPH_PAGE_QUERY,
      { fetchLimit: neo4j.int(2) },
      { timeout: 4000 },
    );
    expect(s.driver.session).toHaveBeenCalledWith({
      defaultAccessMode: "READ",
      database: "neo4j",
    });
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it.each([1, 500])("accepts boundary %i and empty results", async (limit) => {
    const s = setup();
    expect(
      await Effect.runPromise(s.read({ operation: "graphPage", limit })),
    ).toEqual({
      graph: { nodes: [], relationships: [] },
      recordCount: 0,
      hasMore: false,
      execution: {
        template: GRAPH_PAGE_QUERY,
        parameters: { fetchLimit: limit + 1 },
      },
      paging: { limit, hasMore: false, nextCursor: null },
    });
  });
  it.each([
    ["Neo.ClientError.Security.Unauthorized", "authentication"],
    ["Neo.ClientError.Transaction.TransactionTimedOut", "timeout"],
    ["ServiceUnavailable", "connection"],
  ])("sanitizes %s and closes resources", async (code, kind) => {
    const s = setup(async () => {
      throw Object.assign(new Error("test-secret bolt://private"), { code });
    });
    const error = await failure(s.read({ operation: "graphPage", limit: 1 }));
    expect(error.kind).toBe(kind);
    expect(JSON.stringify(error)).not.toMatch(/test-secret|private/);
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("cancels in flight and closes resources", async () => {
    const controller = new AbortController();
    const s = setup(() => new Promise(() => {}));
    const result = failure(
      s.read({ operation: "graphPage", limit: 1 }, controller.signal),
    );
    await vi.waitFor(() => expect(s.session.run).toHaveBeenCalledOnce());
    controller.abort();
    expect((await result).kind).toBe("cancelled");
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("rejects pre-cancellation before connecting", async () => {
    const s = setup();
    expect(
      (
        await failure(
          s.read({ operation: "graphPage", limit: 1 }, AbortSignal.abort()),
        )
      ).kind,
    ).toBe("cancelled");
    expect(s.factory).not.toHaveBeenCalled();
  });
  it("closes resources after decoding failure", async () => {
    const s = setup(async () => ({ records: [{ get: () => ({}) }] }));
    expect(
      (await failure(s.read({ operation: "graphPage", limit: 1 }))).kind,
    ).toBe("decode");
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("attempts driver cleanup even when session cleanup fails", async () => {
    const s = setup();
    s.session.close.mockRejectedValue(new Error("test-secret"));
    expect(
      (await failure(s.read({ operation: "graphPage", limit: 1 }))).kind,
    ).toBe("connection");
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("closes driver when session creation fails", async () => {
    const s = setup();
    s.driver.session.mockImplementation(() => {
      throw new Error("test-secret");
    });
    expect(
      (await failure(s.read({ operation: "graphPage", limit: 1 }))).kind,
    ).toBe("connection");
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
});
