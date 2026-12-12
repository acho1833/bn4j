import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import type { ReadClient, ReadPage } from "../graph/query";
import { reconcilePositions } from "../graph/view/scene";
import {
  restoreScene,
  type SceneStateBinding,
} from "../graph/view/scene-state";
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

it("isolates local filters by source, preserves expansion and rejects replaced or stale emissions", async () => {
  const { tabs, initial, neighborhood } = fixture();
  const a = tabs.current();
  const offline = tabs.filter(a.key, "sample");
  const sampleFilter = { sourceId: "ada", direction: "incoming" as const };
  offline.onFilterChange(sampleFilter);
  // A callback expires after a newer edit, even before a tab/source exit.
  offline.onFilterChange({ relationshipType: "stale" });
  expect(tabs.filter(a.key, "sample").filter).toEqual(sampleFilter);
  initial.mockResolvedValue({ ...page("ada"), graph: sample });
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const live = tabs.filter(a.key, "live");
  expect(live.filter).toEqual({});
  const liveFilter = { relationshipType: "KNOWS" };
  live.onFilterChange(liveFilter);
  const beforeExpansion = tabs.filter(a.key, "live");
  neighborhood.mockResolvedValueOnce(page("new"));
  await tabs.run(a.key, {
    operation: "neighborhood",
    scope: { nodeId: "ada", direction: "both", relationshipType: null },
    limit: 25,
  });
  beforeExpansion.onFilterChange({ relationshipType: "stale expansion" });
  expect(tabs.filter(a.key, "live").filter).toEqual(liveFilter);
  tabs.showSample(a.key);
  expect(tabs.filter(a.key, "sample").filter).toEqual(sampleFilter);
  beforeExpansion.onFilterChange({});
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  expect(tabs.filter(a.key, "live").filter).toEqual({});
  const replacement = tabs.filter(a.key, "live");
  replacement.onFilterChange(liveFilter);
  const old = tabs.filter(a.key, "live");
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  old.onFilterChange({ relationshipType: "stale replacement" });
  expect(tabs.filter(a.key, "live").filter).toEqual({});
  tabs.showSample(a.key);
  const oldSample = tabs.filter(a.key, "sample");
  a.sample = { ...sample, nodes: [...sample.nodes] };
  oldSample.onFilterChange({ relationshipType: "foreign" });
  expect(tabs.filter(a.key, "sample").filter).toEqual({});
});

it("retains isolated inert drafts and named favorites across two tabs, sources and reopen", async () => {
  const { tabs, initial, neighborhood } = fixture();
  const a = tabs.current();
  const offline = tabs.draft(a.key, "sample");
  offline.onChange({ context: offline.context, text: "private offline draft" });
  const preview = tabs.history.previewFavorite(offline.context, {
    name: "Offline favorite",
    includeQueryText: true,
    queryText: "explicit text",
  });
  expect(preview.ok).toBe(true);
  if (!preview.ok) throw Error("Missing favorite preview");
  const saved = tabs.history.saveFavorite(offline.context, preview.value);
  expect(saved.ok).toBe(true);
  const b = tabs.controller.create();
  const other = tabs.draft(b, "sample");
  expect(other.context.tab).not.toBe(offline.context.tab);
  expect(tabs.history.searchFavorites(other.context)).toEqual([]);
  expect(other.value.text).toBe("");
  other.onChange({ context: other.context, text: "B draft" });
  await tabs.controller.activate(a.key);
  offline.onChange({ context: offline.context, text: "stale callback" });
  expect(tabs.draft(a.key, "sample").value.text).toBe("private offline draft");
  expect(tabs.history.searchFavorites(offline.context)).toHaveLength(1);
  expect(initial).not.toHaveBeenCalled();
  expect(neighborhood).not.toHaveBeenCalled();
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const live = tabs.draft(a.key, "live");
  expect(live.context.source.kind).toBe("live");
  expect(live.context.tab).toBe(offline.context.tab);
  expect(live.value.text).toBe("");
  expect(tabs.history.searchFavorites(live.context)).toEqual([]);
  live.onChange({ context: live.context, text: "private live draft" });
  tabs.showSample(a.key);
  live.onChange({ context: live.context, text: "late live edit" });
  expect(tabs.draft(a.key, "sample").value.text).toBe("private offline draft");
  tabs.controller.close(a.key);
  await tabs.controller.activate(a.key);
  expect(tabs.draft(a.key, "sample").value.text).toBe("private offline draft");
  expect(tabs.draft(a.key, "live").value.text).toBe("private live draft");
  expect(tabs.history.searchFavorites(offline.context)[0]?.name).toBe(
    "Offline favorite",
  );
  expect(tabs.draft(b, "sample").value.text).toBe("B draft");
  expect(initial).toHaveBeenCalledTimes(1);
});

it("records fresh and cancelled reads only in their live context and ignores late source callbacks", async () => {
  const { tabs, initial } = fixture();
  const a = tabs.current();
  const offline = tabs.draft(a.key, "sample");
  const live = tabs.draft(a.key, "live");
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const retained = a.live.getState();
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
  const pending = tabs.run(a.key, { operation: "initial", limit: 26 });
  await ready;
  tabs.showSample(a.key);
  expect(await pending).toBe(false);
  resolve(page("late-secret"));
  await Promise.resolve();
  expect(a.view.mode).toBe("sample");
  expect(a.live.getState().result).toBe(retained.result);
  expect(a.live.getState().graph).toBe(retained.graph);
  expect(tabs.history.searchHistory(offline.context)).toEqual([]);
  expect(tabs.history.searchHistory(live.context)).toMatchObject([
    { operation: "initial", status: "cancelled" },
    { operation: "initial", status: "success", rows: 1 },
  ]);
  expect(JSON.stringify(tabs.history.searchHistory(live.context))).not.toMatch(
    /secret|fixed read|fetchLimit|parameters|template/,
  );
  const b = tabs.controller.create();
  expect(tabs.history.searchHistory(tabs.draft(b, "live").context)).toEqual([]);
  await tabs.controller.activate(a.key);
  expect(tabs.history.searchHistory(live.context)).toHaveLength(2);
  tabs.history.clearHistory(live.context);
  expect(tabs.history.searchHistory(live.context)).toEqual([]);
  expect(initial).toHaveBeenCalledTimes(2);
});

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

function placement(binding: SceneStateBinding, x: number) {
  return {
    scope: binding.scope,
    camera: { x, y: 55, scale: 2 },
    positions: [
      { id: "ada", x, y: 6, pinned: false },
      { id: "grace", x: 100, y: 200, pinned: true },
    ],
  };
}

it("restores camera, pins and manual placements for same-ID A/B/A and close/reopen without reads", async () => {
  const { tabs, initial, neighborhood } = fixture();
  const a = tabs.current();
  const sceneA = tabs.scene(a.key, "sample");
  expect(sceneA.graph).toBe(sample);
  expect(sceneA.sceneState.initialState).toBeUndefined();
  const savedA = placement(sceneA.sceneState, 44);
  sceneA.sceneState.onChange(savedA);
  const b = tabs.controller.create();
  const sceneB = tabs.scene(b, "sample");
  expect(sceneB.sceneState.scope).not.toEqual(sceneA.sceneState.scope);
  expect(sceneB.sceneState.initialState).toBeUndefined();
  const savedB = placement(sceneB.sceneState, 88);
  sceneB.sceneState.onChange(savedB);
  await tabs.controller.activate(a.key);
  const restoredA = tabs.scene(a.key, "sample");
  expect(restoredA.sceneState.scope).toEqual(sceneA.sceneState.scope);
  expect(restoredA.sceneState.initialState).toBe(savedA);
  expect(
    restoreScene(sample, restoredA.sceneState.scope, savedA),
  ).toMatchObject({
    camera: savedA.camera,
    positions: savedA.positions,
  });
  sceneA.sceneState.onChange(placement(sceneA.sceneState, -1));
  expect(tabs.scene(a.key, "sample").sceneState.initialState).toBe(savedA);
  tabs.controller.close(a.key);
  sceneB.sceneState.onChange(placement(sceneB.sceneState, -2));
  expect(tabs.scene(b, "sample").sceneState.initialState).toBe(savedB);
  await tabs.controller.activate(a.key);
  expect(tabs.scene(a.key, "sample").sceneState.initialState).toBe(savedA);
  expect(initial).not.toHaveBeenCalled();
  expect(neighborhood).not.toHaveBeenCalled();
});

it("isolates sample and live scene generations even with identical node IDs", async () => {
  const { tabs, initial } = fixture();
  const a = tabs.current();
  const sampleScene = tabs.scene(a.key, "sample");
  const saved = placement(sampleScene.sceneState, 10);
  sampleScene.sceneState.onChange(saved);
  initial.mockResolvedValue({ ...page("ada"), graph: sample });
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const liveScene = tabs.scene(a.key, "live");
  expect(liveScene.sceneState.scope.sourceId).not.toBe(
    sampleScene.sceneState.scope.sourceId,
  );
  expect(liveScene.sceneState.initialState).toBeUndefined();
  const liveSaved = placement(liveScene.sceneState, 20);
  liveScene.sceneState.onChange(liveSaved);
  // The existing Show sample action changes the displayed mode explicitly.
  a.view.mode = "sample";
  const returned = tabs.scene(a.key, "sample");
  sampleScene.sceneState.onChange(placement(sampleScene.sceneState, -1));
  liveScene.sceneState.onChange(placement(liveScene.sceneState, -2));
  expect(returned.sceneState.initialState).toBe(saved);
  expect(tabs.scene(a.key, "sample").sceneState.initialState).toBe(saved);
  a.view.mode = "live";
  expect(tabs.scene(a.key, "live").sceneState.initialState).toBe(liveSaved);
  expect(initial).toHaveBeenCalledTimes(1);
});

it("keeps canonical hidden and shared placements on expansion but resets on an unrelated initial replacement", async () => {
  const { tabs, initial, neighborhood } = fixture();
  const a = tabs.current();
  initial.mockResolvedValue({ ...page("ada"), graph: sample });
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const before = tabs.scene(a.key, "live");
  const saved = placement(before.sceneState, 44);
  before.sceneState.onChange(saved);
  neighborhood.mockResolvedValue(page("new"));
  await tabs.run(a.key, {
    operation: "neighborhood",
    scope: { nodeId: "ada", direction: "both", relationshipType: null },
    limit: 25,
  });
  const expanded = tabs.scene(a.key, "live");
  expect(expanded.graph.nodes.map(({ id }) => id)).toEqual([
    "ada",
    "grace",
    "new",
  ]);
  expect(expanded.sceneState.scope).toEqual(before.sceneState.scope);
  expect(expanded.sceneState.initialState).toBe(saved);
  before.sceneState.onChange(placement(before.sceneState, -1));
  expect(tabs.scene(a.key, "live").sceneState.initialState).toBe(saved);
  const restored = restoreScene(
    expanded.graph,
    expanded.sceneState.scope,
    saved,
  );
  const projected = reconcilePositions(
    { ...expanded.graph, nodes: expanded.graph.nodes.slice(0, 1) },
    restored.positions,
  );
  expect(projected.find(({ id }) => id === "grace")).toMatchObject(
    saved.positions[1],
  );
  expect(restored.positions.find(({ id }) => id === "ada")).toMatchObject(
    saved.positions[0],
  );
  await tabs.run(a.key, { operation: "initial", limit: 25 });
  const replaced = tabs.scene(a.key, "live");
  expect(replaced.sceneState.scope.graphId).not.toBe(
    expanded.sceneState.scope.graphId,
  );
  expect(replaced.sceneState.initialState).toBeUndefined();
  expanded.sceneState.onChange(saved);
  expect(tabs.scene(a.key, "live").sceneState.initialState).toBeUndefined();
});

it("rejects mismatched payloads and unrelated graph replacement outside the accepted expansion path", () => {
  const { tabs } = fixture();
  const a = tabs.current();
  const before = tabs.scene(a.key, "sample");
  const saved = placement(before.sceneState, 44);
  before.sceneState.onChange({
    ...saved,
    scope: { ...saved.scope, graphId: "foreign" },
  });
  expect(tabs.scene(a.key, "sample").sceneState.initialState).toBeUndefined();
  before.sceneState.onChange(saved);
  a.sample = { ...sample, nodes: [...sample.nodes] };
  // An old callback must fail even before the replacement is rendered.
  before.sceneState.onChange(placement(before.sceneState, -1));
  const after = tabs.scene(a.key, "sample");
  expect(after.sceneState.scope.graphId).not.toBe(
    before.sceneState.scope.graphId,
  );
  expect(after.sceneState.initialState).toBeUndefined();
});
