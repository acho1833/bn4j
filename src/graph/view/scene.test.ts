import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { screenToWorld, zoomAt } from "../geometry";
import { decodeGraph } from "../model";
import { representativeQuery } from "../model/fixture";
import {
  edgePaths,
  hitEdge,
  initialPositions,
  moveNode,
  overlaps,
  reconcilePositions,
} from "./scene";

const graph = Effect.runSync(decodeGraph(representativeQuery));
describe("small scene", () => {
  it("retains pins and unrelated coordinates across expansion and filter restoration", () => {
    const previous = initialPositions(graph).map((node, index) => ({
      ...node,
      x: 900 + index * 120,
      y: -300,
      pinned: index === 0,
    }));
    const expanded = {
      ...graph,
      nodes: [...graph.nodes, { id: "new", labels: [], properties: {} }],
    };
    const next = reconcilePositions(expanded, previous);
    for (const node of previous)
      expect(next.find((item) => item.id === node.id)).toBe(node);
    expect(next).toHaveLength(previous.length + 1);
    const filtered = reconcilePositions({ ...graph, nodes: [] }, next);
    expect(reconcilePositions(expanded, filtered)).toEqual(next);
  });
  it("preserves every opaque identity and places without overlaps", () => {
    const nodes = initialPositions(graph);
    expect(nodes.map((n) => n.id)).toEqual(graph.nodes.map((n) => n.id));
    expect(overlaps(nodes)).toEqual([]);
  });
  it("draws separately hittable parallel records and a self-loop", () => {
    const paths = edgePaths(graph, initialPositions(graph));
    expect(paths).toHaveLength(3);
    for (const path of paths)
      expect(hitEdge(paths, path.label, 8)).toBe(path.id);
    expect(paths.find((p) => p.id === "loop")?.points[0]).not.toEqual(
      paths.find((p) => p.id === "loop")?.label,
    );
  });
  it("attaches both self-loop endpoints to its node boundary", () => {
    const nodes = initialPositions(graph);
    const node = nodes.find((node) => node.id === "001");
    const loop = edgePaths(graph, nodes).find((path) => path.id === "loop");
    if (!node || !loop) throw Error("missing fixture");
    for (const point of [loop.points[0], loop.points.at(-1)]) {
      if (!point) throw Error("missing endpoint");
      expect(Math.hypot(point.x - node.x, point.y - node.y)).toBeCloseTo(
        node.radius,
      );
    }
    expect(loop.label.y).toBeLessThan(node.y - node.radius - 20);
  });
  it("keeps pins stationary and reports drag overlaps", () => {
    const nodes = initialPositions(graph);
    const first = nodes[0];
    if (!first) throw Error("missing fixture");
    const pinned = nodes.map((n) => ({ ...n, pinned: true }));
    expect(moveNode(pinned, first.id, { x: 9, y: 9 })).toEqual(pinned);
    expect(overlaps(moveNode(nodes, nodes[1]?.id ?? "", first))).toHaveLength(
      1,
    );
  });
  it("keeps every edge finite when a drag makes endpoints coincide", () => {
    const coincident = initialPositions(graph).map((node) => ({
      ...node,
      x: 0,
      y: 0,
    }));
    for (const path of edgePaths(graph, coincident)) {
      expect(
        path.points.every(
          (point) => Number.isFinite(point.x) && Number.isFinite(point.y),
        ),
      ).toBe(true);
    }
  });
  it("keeps cursor anchor while zooming", () => {
    const camera = { x: 100, y: 70, scale: 1 };
    const cursor = { x: 215, y: 90 };
    const after = zoomAt(camera, cursor, 1.5, { minScale: 0.2, maxScale: 4 });
    expect(screenToWorld(cursor, after)).toEqual(screenToWorld(cursor, camera));
  });
});
