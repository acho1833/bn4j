import { expect, it } from "vitest";
import type { Graph } from "../model";
import { reconcilePositions } from "./scene";
import { restoreScene, snapshotPositions } from "./scene-state";

const scope = { investigationId: "A", sourceId: "sample", graphId: "v1" };
const graph: Graph = {
  nodes: ["one", "hidden"].map((id) => ({ id, labels: [], properties: {} })),
  relationships: [],
};
const saved = {
  scope,
  camera: { x: 44, y: 55, scale: 2 },
  positions: [
    { id: "one", x: 5, y: 6, pinned: false },
    { id: "hidden", x: 100, y: 200, pinned: true },
    { id: "stale", x: 1, y: 2, pinned: true },
  ],
};

it("restores exact canonical IDs and retains hidden positions through exploration", () => {
  const state = restoreScene(graph, scope, saved);
  expect(state.camera).toEqual(saved.camera);
  expect(snapshotPositions(state.positions)).toEqual(
    saved.positions.slice(0, 2),
  );
  expect(
    reconcilePositions(
      { ...graph, nodes: graph.nodes.slice(0, 1) },
      state.positions,
    ),
  ).toBe(state.positions);
  const expanded = reconcilePositions(
    {
      ...graph,
      nodes: [...graph.nodes, { id: "new", labels: [], properties: {} }],
    },
    state.positions,
  );
  expect(expanded.find((node) => node.id === "hidden")).toEqual(
    state.positions[1],
  );
  expect(expanded).toHaveLength(3);
});

it.each([
  null,
  {},
  { ...saved, scope: { ...scope, sourceId: "live" } },
  { ...saved, scope: { ...scope, graphId: "v2" } },
  ...[0, -1, Infinity, NaN, 4.1].map((scale) => ({
    ...saved,
    camera: { ...saved.camera, scale },
  })),
  { ...saved, positions: [{ id: "one", x: Infinity, y: 0, pinned: true }] },
  { ...saved, positions: [{ id: "one", x: 1e100, y: 0, pinned: true }] },
])("ignores invalid or mismatched state %#", (input) => {
  const restored = restoreScene(graph, scope, input);
  expect(restored.camera).toBeNull();
  expect(restored.positions[0]).toMatchObject({ id: "one", x: 0, y: 0 });
});
