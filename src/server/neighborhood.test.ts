import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Effect } from "effect";
import neo4j from "neo4j-driver";
import { describe, expect, it, vi } from "vitest";
import { emptyGraph, mergeGraph } from "../graph/model";
import {
  createReader,
  DISPOSABLE_ENDPOINT,
  GRAPH_PAGE_QUERY,
  type ReadSession,
} from "./neo4j";
import {
  cursorAfter,
  NEIGHBORHOOD_QUERIES,
  type Neighborhood,
} from "./neo4j/requests";
import { createAppRouter } from "./router";

const env = {
  NEO4J_URI: DISPOSABLE_ENDPOINT,
  NEO4J_USERNAME: "neo4j",
  NEO4J_PASSWORD: "test-secret",
};
const nodes = Array.from(
  { length: 8 },
  (_, i) =>
    new neo4j.types.Node(
      neo4j.int(i),
      ["HubFixture"],
      { exact: neo4j.int("9223372036854775807") },
      `n:${i}`,
    ),
);
// IDs deliberately shared across kinds; two parallel edges, both directions and a self-loop.
const edges = Array.from(
  { length: 15 },
  (_, i) =>
    new neo4j.types.Relationship(
      neo4j.int(i),
      neo4j.int(i % 3 === 0 ? 1 : 0),
      neo4j.int(i === 2 ? 0 : i % 3 === 0 ? 0 : 1 + (i % 7)),
      i === 2 ? "SELF" : "KNOWS",
      {},
      i === 0 ? "n:0" : `n:${String(i).padStart(2, "0")}`,
      `n:${i % 3 === 0 ? 1 : 0}`,
      `n:${i === 2 ? 0 : i % 3 === 0 ? 0 : 1 + (i % 7)}`,
    ),
);
const base: Neighborhood = {
  nodeId: "n:0",
  direction: "both",
  relationshipType: null,
  limit: 3,
  cursor: null,
};
function setup(run?: ReadSession["run"]) {
  const session = {
    run: vi.fn<ReadSession["run"]>(
      run ??
        (async (query, params) => {
          if (query === GRAPH_PAGE_QUERY) return { records: [] };
          const direction = Object.entries(NEIGHBORHOOD_QUERIES).find(
            ([, value]) => value === query,
          )?.[0];
          if (!direction) throw new Error("Unexpected query");
          const selected = edges
            .filter(
              (r) =>
                (direction === "incoming"
                  ? r.endNodeElementId === params.nodeId
                  : direction === "outgoing"
                    ? r.startNodeElementId === params.nodeId
                    : r.startNodeElementId === params.nodeId ||
                      r.endNodeElementId === params.nodeId) &&
                (params.relationshipType === null ||
                  r.type === params.relationshipType) &&
                (params.after === null || r.elementId > (params.after ?? "")),
            )
            .sort((a, b) => (a.elementId < b.elementId ? -1 : 1))
            .slice(0, params.fetchLimit.toNumber());
          const n = nodes.find((n) => n.elementId === params.nodeId);
          return {
            records: selected.length
              ? selected.map((r) => ({
                  get: (key: string) =>
                    ({
                      n,
                      r,
                      m: nodes.find(
                        (m) =>
                          m.elementId ===
                          (r.startNodeElementId === params.nodeId
                            ? r.endNodeElementId
                            : r.startNodeElementId),
                      ),
                    })[key as "n" | "r" | "m"],
                }))
              : n
                ? [{ get: (key: string) => (key === "n" ? n : null) }]
                : [],
          };
        }),
    ),
    close: vi.fn(async () => {}),
  };
  const driver = {
    session: vi.fn(() => session),
    close: vi.fn(async () => {}),
  };
  const factory = vi.fn(() => driver);
  const read = createReader(env, factory);
  const router = createAppRouter(read);
  return {
    session,
    driver,
    factory,
    read,
    router,
    caller: router.createCaller({}),
  };
}
describe("neighborhood server contract", () => {
  it.each(["incoming", "outgoing", "both"] as const)(
    "pages %s without lost or repeated relationships",
    async (direction) => {
      const s = setup();
      const ids: string[] = [];
      let cursor: string | null = null;
      let graph = emptyGraph;
      do {
        const page = await s.caller.neighborhood({
          ...base,
          direction,
          cursor,
        });
        expect(page.graph.relationships.length).toBeLessThanOrEqual(base.limit);
        graph = await Effect.runPromise(mergeGraph(graph, page.graph));
        ids.push(...page.graph.relationships.map((r) => r.id));
        expect(page.execution.template).toBe(NEIGHBORHOOD_QUERIES[direction]);
        expect(page.execution.parameters.fetchLimit).toBe(4);
        expect(page.paging.hasMore).toBe(page.hasMore);
        cursor = page.paging.nextCursor;
      } while (cursor);
      const expected = edges
        .filter((r) =>
          direction === "incoming"
            ? r.endNodeElementId === "n:0"
            : direction === "outgoing"
              ? r.startNodeElementId === "n:0"
              : true,
        )
        .map((r) => r.elementId);
      expect(ids).toEqual(expected);
      expect(new Set(ids).size).toBe(ids.length);
      expect(graph.relationships).toHaveLength(expected.length);
      expect(graph.nodes[0].properties.exact).toBe("9223372036854775807");
      expect(
        graph.relationships.filter((r) => r.source === r.target),
      ).toHaveLength(1);
      expect(s.session.close).toHaveBeenCalledTimes(
        Math.ceil(expected.length / 3),
      );
      expect(s.driver.close).toHaveBeenCalledTimes(
        Math.ceil(expected.length / 3),
      );
    },
  );
  it("filters type and preserves deterministic parallel identities", async () => {
    const s = setup();
    const input = { ...base, relationshipType: "KNOWS", limit: 500 };
    const page = await s.caller.neighborhood(input);
    expect(page).toEqual(await s.caller.neighborhood(input));
    expect(page.graph.relationships).toHaveLength(14);
    expect(page.graph.relationships.every((r) => r.type === "KNOWS")).toBe(
      true,
    );
    expect(page.paging).toEqual({
      limit: 500,
      hasMore: false,
      nextCursor: null,
    });
  });
  it("returns explicit initial truncation metadata", async () => {
    const page = await setup().caller.initial({ limit: 1 });
    expect(page.execution).toEqual({
      template: GRAPH_PAGE_QUERY,
      parameters: { fetchLimit: 2 },
    });
    expect(page.paging).toEqual({ limit: 1, hasMore: false, nextCursor: null });
  });
  it("returns selected isolated node and handles missing node", async () => {
    const s = setup();
    const page = await s.caller.neighborhood({
      ...base,
      relationshipType: "ABSENT",
    });
    expect(page.graph.nodes.map((n) => n.id)).toEqual(["n:0"]);
    expect(page.graph.relationships).toEqual([]);
    expect(page.paging.nextCursor).toBeNull();
    expect(
      (await s.caller.neighborhood({ ...base, nodeId: "missing" })).graph,
    ).toEqual(emptyGraph);
  });
  it.each([
    { nodeId: "" },
    { nodeId: "x".repeat(1025) },
    { nodeId: 1 },
    { direction: "sideways" },
    { relationshipType: "" },
    { relationshipType: 4 },
    { relationshipType: "x".repeat(257) },
    { limit: 0 },
    { limit: 501 },
    { limit: 1.5 },
    { limit: "1" },
    { cursor: "invalid" },
    { cursor: "x".repeat(16385) },
    { query: "MATCH (n) DELETE n" },
    { NEO4J_PASSWORD: "secret" },
    { uri: "bolt://private" },
  ])("rejects invalid boundary before connecting: %j", async (change) => {
    const s = setup();
    await expect(
      s.caller.neighborhood({ ...base, ...change } as Neighborhood),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Read failed: validation",
    });
    expect(s.factory).not.toHaveBeenCalled();
  });
  it("rejects cross-node, direction and type cursor reuse", async () => {
    const s = setup();
    const cursor = (await s.caller.neighborhood(base)).paging.nextCursor;
    expect(cursorAfter({ ...base, cursor })).toBe("n:02");
    for (const change of [
      { nodeId: "n:1" },
      { direction: "incoming" as const },
      { relationshipType: "KNOWS" },
    ]) {
      await expect(
        s.caller.neighborhood({ ...base, cursor, ...change }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(s.factory).toHaveBeenCalledOnce();
  });
  it("cancels HTTP request and reuses both cleanup paths", async () => {
    const s = setup(() => new Promise(() => {}));
    const abort = new AbortController();
    const request = new Request(
      `http://localhost/api/trpc/neighborhood?input=${encodeURIComponent(JSON.stringify(base))}`,
      { signal: abort.signal },
    );
    const result = fetchRequestHandler({
      endpoint: "/api/trpc",
      req: request,
      router: s.router,
      createContext: () => ({ signal: request.signal }),
    });
    await vi.waitFor(() => expect(s.session.run).toHaveBeenCalledOnce());
    abort.abort();
    const response = await result;
    expect(await response.text()).toContain("Read failed: cancelled");
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("preserves distinct configuration and decode failures", async () => {
    const s = setup(async () => ({ records: [{ get: () => ({}) }] }));
    await expect(s.caller.neighborhood(base)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Read failed: decode",
    });
    expect(s.driver.close).toHaveBeenCalledOnce();
    const unconfigured = createAppRouter(
      createReader({}, s.factory),
    ).createCaller({});
    await expect(unconfigured.neighborhood(base)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Read failed: configuration",
    });
    expect(s.factory).toHaveBeenCalledOnce();
  });
  it("rejects pre-cancellation without connecting", async () => {
    const s = setup();
    await expect(
      s.router.createCaller({ signal: AbortSignal.abort() }).neighborhood(base),
    ).rejects.toMatchObject({
      code: "CLIENT_CLOSED_REQUEST",
      message: "Read failed: cancelled",
    });
    expect(s.factory).not.toHaveBeenCalled();
  });
  it.each([
    ["Neo.ClientError.Security.Unauthorized", "UNAUTHORIZED", "authentication"],
    ["Neo.ClientError.Transaction.TransactionTimedOut", "TIMEOUT", "timeout"],
    ["ServiceUnavailable", "SERVICE_UNAVAILABLE", "connection"],
  ])("sanitizes wire failure %s", async (code, expectedCode, kind) => {
    const s = setup(async () => {
      throw Object.assign(new Error("test-secret bolt://private"), { code });
    });
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      req: new Request(
        `http://localhost/api/trpc/neighborhood?input=${encodeURIComponent(JSON.stringify(base))}`,
      ),
      router: s.router,
      createContext: () => ({}),
    });
    const body = await response.text();
    expect(body).toContain(`Read failed: ${kind}`);
    expect(body).toContain(expectedCode);
    expect(body).not.toMatch(/test-secret|private|stack|cause/);
    expect(s.driver.close).toHaveBeenCalledOnce();
  });
  it("keeps opaque request text in parameters and rejects writes", async () => {
    const s = setup();
    const input = {
      ...base,
      nodeId: "x') DELETE n //",
      relationshipType: "` DELETE n //",
    };
    const page = await s.caller.neighborhood(input);
    expect(page.execution.template).not.toContain("DELETE");
    expect(page.execution.parameters.nodeId).toBe(input.nodeId);
    expect(page.execution.parameters.relationshipType).toBe(
      input.relationshipType,
    );
  });
});
