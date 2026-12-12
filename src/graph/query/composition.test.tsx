import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createLiveQuery, type ReadClient, type ReadPage } from ".";
import { ReadDiagnostics } from "./read-diagnostics";
import { createWorkspaceQuery, scopeIdentity } from "./workspace";

const grace = { id: "grace", labels: ["Person"], properties: {} };
const lin = { id: "lin", labels: ["Person"], properties: {} };
const scope = {
  nodeId: grace.id,
  direction: "outgoing" as const,
  relationshipType: "MENTORS",
};
const page = (
  nodes = [grace],
  relationships: ReadPage["graph"]["relationships"] = [],
): ReadPage => ({
  graph: { nodes, relationships },
  recordCount: relationships.length,
  hasMore: false,
  execution: { template: "private fixture preset", parameters: {} },
  paging: { limit: 25, hasMore: false, nextCursor: null },
});
const expansion = (): ReadPage => ({
  ...page(
    [grace, lin],
    ["mentors-1", "mentors-2"].map((id) => ({
      id,
      source: grace.id,
      target: lin.id,
      type: "MENTORS",
      properties: {},
    })),
  ),
  summary: { availableAfterMs: 0, consumedAfterMs: 4 },
});
function setup() {
  const initial = vi.fn<ReadClient["initial"]["query"]>();
  const neighborhood = vi.fn<ReadClient["neighborhood"]["query"]>();
  const client = {
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  };
  return { client, initial, neighborhood };
}
function deferred() {
  let resolve!: (value: ReadPage) => void;
  const promise = new Promise<ReadPage>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("composed expansion and read diagnostics", () => {
  it("keeps unique neighbor counts, page records and measured zero timings together", async () => {
    const s = setup();
    let time = 10;
    const query = createLiveQuery(s.client, {
      now: () => time,
      observedAt: () => 1_000 + time,
    });
    s.initial.mockResolvedValueOnce(page());
    await query.initial({ limit: 25 });
    s.neighborhood.mockImplementationOnce(async () => {
      time = 35;
      return expansion();
    });
    await query.neighborhood(scope, 25);
    expect(query.getState().result).toMatchObject({
      operation: "neighborhood",
      addedNeighbors: 1,
      relationshipRecords: 2,
      recordCount: 2,
      requestMs: 25,
      observedAt: 1035,
      summary: { availableAfterMs: 0, consumedAfterMs: 4 },
    });
    const html = renderToStaticMarkup(
      <ReadDiagnostics
        state={query.getState()}
        displayed={{ source: "live", nodes: 2, relationships: 2 }}
      />,
    );
    expect(html).toContain("2 nodes · 2 relationships");
    expect(html).toContain("0.0 ms");
    expect(html).toContain("25.0 ms");
    expect(html).not.toContain("private fixture preset");
    expect(html).not.toContain(" open=");

    query.setScope({ ...scope, relationshipType: "UNSEEN" });
    s.neighborhood.mockResolvedValueOnce(page());
    await query.neighborhood({ ...scope, relationshipType: "UNSEEN" }, 25);
    expect(query.getState().result).toMatchObject({
      addedNeighbors: 0,
      relationshipRecords: 0,
      recordCount: 0,
      noNewNeighbors: true,
      summary: null,
    });
    expect(query.getState().graph.nodes).toHaveLength(2);
    expect(query.getState().graph.relationships).toHaveLength(2);
  });

  it("retains accepted counts and provenance through cancellation, failure and late expansion", async () => {
    const s = setup();
    const query = createWorkspaceQuery(s.client);
    s.initial.mockResolvedValueOnce(page());
    await query.run({ operation: "initial", limit: 25 });
    s.neighborhood.mockResolvedValueOnce(expansion());
    const request = { operation: "neighborhood" as const, scope, limit: 25 };
    await query.run(request);
    const accepted = query.getState();
    const nextScope = { ...scope, relationshipType: "OTHER" };
    const late = deferred();
    s.neighborhood.mockReturnValueOnce(late.promise);
    const pending = query.run({ ...request, scope: nextScope });
    await Promise.resolve();
    expect(query.getState()).toMatchObject({
      status: "loading",
      graph: accepted.graph,
      result: accepted.result,
      successful: request,
      pageScope: null,
    });
    query.cancel();
    await pending;
    expect(query.getState()).toMatchObject({
      status: "cancelled",
      result: accepted.result,
      attempt: { requestMs: null },
    });
    s.neighborhood.mockRejectedValueOnce(new Error("private transport error"));
    await query.run({ ...request, scope: nextScope });
    const failed = query.getState();
    late.resolve(page());
    await Promise.resolve();
    expect(query.getState()).toEqual(failed);
    expect(failed).toMatchObject({
      status: "error",
      graph: accepted.graph,
      result: accepted.result,
      successful: request,
      pageScope: null,
    });
    expect(failed.result).toMatchObject({
      addedNeighbors: 1,
      relationshipRecords: 2,
      summary: { availableAfterMs: 0, consumedAfterMs: 4 },
    });
    expect(JSON.stringify(failed)).not.toContain("private transport error");
  });

  it("isolates replacement expansion observations from obsolete requests and another tab", async () => {
    const s = setup();
    const query = createWorkspaceQuery(s.client);
    s.initial.mockResolvedValueOnce(page());
    await query.run({ operation: "initial", limit: 25 });
    const late = deferred();
    s.neighborhood.mockReturnValueOnce(late.promise);
    const old = query.run({ operation: "neighborhood", scope, limit: 25 });
    await Promise.resolve();
    const nextScope = { ...scope, direction: "incoming" as const };
    s.neighborhood.mockResolvedValueOnce(page());
    await query.run({ operation: "neighborhood", scope: nextScope, limit: 25 });
    const accepted = query.getState();
    const other = setup();
    const otherTab = createWorkspaceQuery(other.client);
    other.initial.mockResolvedValueOnce(page([lin]));
    await otherTab.run({ operation: "initial", limit: 25 });
    const otherAccepted = otherTab.getState();
    late.resolve(expansion());
    await old;
    expect(query.getState()).toEqual(accepted);
    expect(accepted).toMatchObject({
      pageScope: scopeIdentity(nextScope),
      result: {
        addedNeighbors: 0,
        relationshipRecords: 0,
        recordCount: 0,
        summary: null,
      },
    });
    expect(accepted.graph.nodes).toEqual([grace]);
    expect(otherTab.getState()).toEqual(otherAccepted);
    expect(otherAccepted.graph.nodes).toEqual([lin]);
  });
});
