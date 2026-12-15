import { describe, expect, it, vi } from "vitest";
import type { Graph } from "../model";
import type { ReadClient, ReadPage } from "../query";
import { createWorkspaceQuery } from "../query/workspace";
import { createCatalogController } from "./controller";

const ada = { id: "ada", labels: ["Person"], properties: { name: "Ada" } };
const grace = {
  id: "grace",
  labels: ["Person"],
  properties: { name: "Grace" },
};
const lin = { id: "lin", labels: ["Person"], properties: { name: "Lin" } };
const mentors = {
  id: "mentors",
  source: "grace",
  target: "lin",
  type: "MENTORS",
  properties: {},
};
function page(graph: Graph): ReadPage {
  return {
    graph,
    recordCount: graph.relationships.length || graph.nodes.length,
    hasMore: false,
    execution: { template: "fixed fixture preset", parameters: {} },
    paging: { limit: 25, hasMore: false, nextCursor: null },
  };
}
describe("discover then explicitly expand", () => {
  it("discovers MENTORS independently and adds Lin only on explicit expansion", async () => {
    const initial = vi.fn(async () =>
      page({ nodes: [ada, grace], relationships: [] }),
    );
    const neighborhood = vi.fn<ReadClient["neighborhood"]["query"]>(
      async (input) =>
        input.nodeId === "grace"
          ? page({ nodes: [grace, lin], relationships: [mentors] })
          : page({ nodes: [ada], relationships: [] }),
    );
    const query = createWorkspaceQuery({
      initial: { query: initial },
      neighborhood: { query: neighborhood },
    });
    await query.run({ operation: "initial", limit: 25 });
    const before = query.getState();
    const catalog = createCatalogController({
      query: async () => ({
        kind: "relationshipTypes",
        search: "MENT",
        limit: 25,
        entries: ["MENTORS"],
        hasMore: false,
        fetchedAt: "2026-12-12T00:00:00Z",
        database: "neo4j",
      }),
    });
    await catalog.search({
      kind: "relationshipTypes",
      search: "MENT",
      limit: 25,
    });
    const type = catalog.getState().page?.entries[0] ?? null;
    const scope = {
      nodeId: "grace",
      direction: "outgoing" as const,
      relationshipType: type,
    };
    query.setScope(scope);
    expect(neighborhood).not.toHaveBeenCalled();
    expect(query.getState().graph).toBe(before.graph);
    expect(query.getState().result).toBe(before.result);
    await query.run({ operation: "neighborhood", scope, limit: 25 });
    expect(query.getState().result).toMatchObject({
      addedNeighbors: 1,
      relationshipRecords: 1,
    });
    expect(query.getState().graph.nodes.map((node) => node.id)).toEqual([
      "ada",
      "grace",
      "lin",
    ]);
    await query.run({
      operation: "neighborhood",
      scope: { ...scope, nodeId: "ada" },
      limit: 25,
    });
    expect(query.getState().result).toMatchObject({
      addedNeighbors: 0,
      relationshipRecords: 0,
    });
    expect(catalog.getState().page?.entries).toEqual(["MENTORS"]);
    expect(query.getState().graph.nodes).toHaveLength(3);
  });
});
