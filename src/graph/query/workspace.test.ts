import { describe, expect, it, vi } from "vitest";
import type { ReadClient, ReadPage } from ".";
import { createWorkspaceQuery, scopeIdentity } from "./workspace";

const scope = {
  nodeId: "hub",
  direction: "both",
  relationshipType: null,
} as const;
const page = (cursor: string | null = null): ReadPage => ({
  graph: {
    nodes: [{ id: "hub", labels: [], properties: {} }],
    relationships: [],
  },
  recordCount: 1,
  hasMore: cursor !== null,
  paging: { limit: 1, hasMore: cursor !== null, nextCursor: cursor },
  execution: { template: "executed read", parameters: { fetchLimit: 2 } },
});
function harness() {
  const initial = vi
    .fn<ReadClient["initial"]["query"]>()
    .mockResolvedValue(page());
  const neighborhood = vi
    .fn<ReadClient["neighborhood"]["query"]>()
    .mockResolvedValue(page());
  const query = createWorkspaceQuery({
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  });
  return { query, initial, neighborhood };
}
describe("workspace result provenance", () => {
  it("retains successful query and graph on changed-limit failure and cancellation", async () => {
    const { query, initial } = harness();
    const successful = { operation: "initial", limit: 1 } as const;
    await query.run(successful);
    const before = query.getState();
    initial.mockRejectedValueOnce(new Error("private transport details"));
    await query.run({ operation: "initial", limit: 2 });
    expect(query.getState()).toMatchObject({
      status: "error",
      successful,
      request: { limit: 2 },
    });
    expect(query.getState().graph).toBe(before.graph);
    expect(query.getState().result).toBe(before.result);
    initial.mockImplementationOnce(() => new Promise(() => {}));
    const pending = query.run({ operation: "initial", limit: 3 });
    await Promise.resolve();
    query.cancel();
    await pending;
    expect(query.getState()).toMatchObject({ status: "cancelled", successful });
    expect(query.getState().graph).toBe(before.graph);
  });
  it("scopes paging, keeps cursor on changed limit, and resets after deselection", async () => {
    const { query, neighborhood } = harness();
    await query.run({ operation: "initial", limit: 1 });
    query.setScope(scope);
    neighborhood.mockResolvedValueOnce(page("next"));
    await query.run({ operation: "neighborhood", scope, limit: 1 });
    expect(query.getState().pageScope).toBe(scopeIdentity(scope));
    await query.run({ operation: "neighborhood", scope, limit: 2 });
    expect(neighborhood.mock.calls[1]?.[0]).toMatchObject({
      cursor: "next",
      limit: 2,
    });
    query.setScope(null);
    expect(query.getState().pageScope).toBeNull();
    query.setScope(scope);
    await query.run({ operation: "neighborhood", scope, limit: 2 });
    expect(neighborhood.mock.calls[2]?.[0]).toMatchObject({ cursor: null });
    query.setScope({ ...scope, direction: "incoming" });
    expect(query.getState().pageScope).toBeNull();
    expect(query.getState().successful).toMatchObject({ scope });
  });
});
