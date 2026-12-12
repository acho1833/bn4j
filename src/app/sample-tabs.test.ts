import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import type { ReadClient, ReadPage } from "../graph/query";
import { createSampleTabs } from "./sample-tabs";

const sample: Graph = {
  nodes: ["ada", "grace"].map((id) => ({
    id,
    labels: ["Person"],
    properties: { name: id },
  })),
  relationships: [
    {
      id: "knows",
      source: "ada",
      target: "grace",
      type: "KNOWS",
      properties: {},
    },
  ],
};
const page = (id: string): ReadPage => ({
  graph: { nodes: [{ id, labels: [], properties: {} }], relationships: [] },
  recordCount: 1,
  hasMore: false,
  paging: { limit: 25, hasMore: false, nextCursor: null },
  execution: { template: "fixed read", parameters: { fetchLimit: 26 } },
});
function fixture() {
  const initial = vi
    .fn<ReadClient["initial"]["query"]>()
    .mockResolvedValue(page("live-a"));
  const neighborhood = vi.fn<ReadClient["neighborhood"]["query"]>();
  const tabs = createSampleTabs(sample, {
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  });
  return { tabs, initial, neighborhood };
}

it("starts one interactive Explore sample without requests and projects metadata without graphs", () => {
  const { tabs, initial, neighborhood } = fixture();
  expect(tabs.summary().open).toHaveLength(1);
  expect(tabs.summary().tabs[0]).toMatchObject({
    name: "Explore",
    source: "sample",
    dirty: true,
  });
  expect(tabs.current().sample).toBe(sample);
  expect(tabs.current().sample.nodes).toHaveLength(2);
  expect(initial).not.toHaveBeenCalled();
  expect(neighborhood).not.toHaveBeenCalled();
  expect(JSON.stringify(tabs.summary())).not.toContain("nodes");
});

it("retains two different results, selections and query inputs across switch, close and reopen without requests", async () => {
  const { tabs, initial } = fixture();
  const a = tabs.current();
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  a.view = {
    ...a.view,
    selection: { kind: "node", id: "live-a" },
    relationshipType: "KNOWS",
    limit: 13,
    detailsOpen: true,
  };
  const graphA = a.live.getState().graph;
  const resultA = a.live.getState().result;
  const bKey = tabs.controller.create();
  initial.mockResolvedValueOnce(page("live-b"));
  await tabs.run(bKey, { operation: "initial", limit: 5 });
  const b = tabs.current();
  b.view = {
    ...b.view,
    selection: { kind: "node", id: "live-b" },
    relationshipType: "WORKS_WITH",
    limit: 5,
  };
  tabs.controller.edit(bKey, { name: "Second investigation" });
  tabs.controller.reorder([bKey, a.key]);
  await tabs.controller.activate(a.key);
  expect(tabs.current()).toBe(a);
  expect(a.view).toMatchObject({
    mode: "live",
    selection: { id: "live-a" },
    relationshipType: "KNOWS",
    limit: 13,
    detailsOpen: true,
  });
  expect(a.live.getState().graph).toBe(graphA);
  expect(a.live.getState().result).toBe(resultA);
  tabs.controller.close(a.key);
  await tabs.controller.restoreActive();
  expect(tabs.current()).toBe(b);
  expect(b.view.selection?.id).toBe("live-b");
  expect(b.live.getState().graph.nodes[0]?.id).toBe("live-b");
  await tabs.controller.activate(a.key);
  expect(tabs.current().view.selection?.id).toBe("live-a");
  expect(tabs.current().live.getState().graph).toBe(graphA);
  expect(initial).toHaveBeenCalledTimes(2);
});

it("rejects a late completion after switching away and back, retaining both investigations", async () => {
  const { tabs, initial } = fixture();
  const a = tabs.current();
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  a.view.selection = { kind: "node", id: "live-a" };
  const graphA = a.live.getState().graph;
  let resolve!: (value: ReadPage) => void;
  let started!: () => void;
  const ready = new Promise<void>((done) => {
    started = done;
  });
  initial.mockImplementationOnce(() => {
    started();
    return new Promise<ReadPage>((done) => {
      resolve = done;
    });
  });
  const pending = tabs.run(a.key, { operation: "initial", limit: 25 });
  await ready;
  const bKey = tabs.controller.create();
  expect(initial.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await tabs.controller.activate(a.key);
  expect(await pending).toBe(false);
  resolve(page("stale-secret"));
  await Promise.resolve();
  expect(a.live.getState().graph).toBe(graphA);
  expect(a.view.selection?.id).toBe("live-a");
  expect(tabs.current(bKey).view.mode).toBe("sample");
  expect(tabs.current(bKey).live.getState().graph.nodes).toHaveLength(0);
  expect(initial).toHaveBeenCalledTimes(2);
});

it("closing every open tab creates a sample while keeping closed drafts recoverable", async () => {
  const { tabs, initial } = fixture();
  const a = tabs.current();
  a.view.selection = { kind: "node", id: "ada" };
  tabs.controller.close(a.key);
  expect(tabs.summary().open).toHaveLength(1);
  expect(tabs.current().key).not.toBe(a.key);
  expect(tabs.current().view.mode).toBe("sample");
  expect(tabs.summary().closed).toEqual([{ key: a.key, name: "Explore" }]);
  await tabs.controller.activate(a.key);
  expect(tabs.current().view.selection?.id).toBe("ada");
  expect(initial).not.toHaveBeenCalled();
});

it("keeps the selected source on an accepted live neighborhood page", async () => {
  const { tabs, neighborhood } = fixture();
  const a = tabs.current();
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  a.view.selection = { kind: "node", id: "live-a" };
  neighborhood.mockResolvedValueOnce(page("neighbor"));
  await tabs.run(a.key, {
    operation: "neighborhood",
    scope: { nodeId: "live-a", direction: "both", relationshipType: null },
    limit: 25,
  });
  expect(a.view.selection).toEqual({ kind: "node", id: "live-a" });
});
