import { describe, expect, it } from "vitest";
import type { Graph } from "../model";
import {
  analystAnchors,
  analystGraph,
  distance,
  graphOf,
  hubGraph,
  overlapPairs,
} from "./fixtures";
import { LayoutInputError, layoutGraph } from "./index";

describe("hub-first layout", () => {
  it("places shared neighbors between anchored hubs, separates siblings and keeps leaves local", () => {
    const result = layoutGraph(analystGraph, { anchors: analystAnchors });
    const nodes = new Map(result.nodes.map((n) => [n.id, n]));
    for (const [id, point] of analystAnchors)
      expect(nodes.get(id)).toMatchObject(point);
    for (const id of ["Lin", "Sam"]) {
      expect(Math.abs(nodes.get(id)?.x ?? Infinity)).toBeLessThan(200);
      expect(Math.abs(nodes.get(id)?.y ?? Infinity)).toBeLessThan(200);
    }
    for (const [leaf, hub, other] of [
      ["Ada-leaf", "Ada", "Grace"],
      ["Grace-leaf", "Grace", "Ada"],
    ]) {
      const a = nodes.get(leaf),
        b = nodes.get(hub),
        c = nodes.get(other);
      if (!a || !b || !c) throw new Error("Missing fixture node");
      expect(distance(a, b)).toBeLessThan(distance(a, c));
    }
    expect(overlapPairs(result.nodes)).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.components.map((c) => c.length).sort()).toEqual([1, 2, 6]);
  });

  it("uses unique adjacency and deterministic IDs, independent of loops, direction and parallel records", () => {
    const base = layoutGraph(analystGraph);
    const reordered: Graph = {
      nodes: [...analystGraph.nodes].reverse(),
      relationships: [
        ...analystGraph.relationships
          .slice()
          .reverse()
          .map((e) => ({ ...e, source: e.target, target: e.source })),
        { ...analystGraph.relationships[0], id: "parallel" },
        {
          id: "loop",
          source: "Ada",
          target: "Ada",
          type: "SELF",
          properties: {},
        },
      ],
    };
    expect(layoutGraph(reordered)).toEqual(base);
  });

  it("keeps analyst scene recognizable when Grace hides and restores every previously seen position", () => {
    const initial = layoutGraph(analystGraph, { anchors: analystAnchors });
    const visible: Graph = {
      nodes: analystGraph.nodes.filter(
        (n) => n.id !== "Grace" && n.id !== "Grace-leaf",
      ),
      relationships: analystGraph.relationships.filter(
        (e) => e.source !== "Grace" && e.target !== "Grace",
      ),
    };
    const filtered = layoutGraph(visible, { previous: initial.state });
    for (const node of filtered.nodes)
      expect(node).toEqual(initial.nodes.find((n) => n.id === node.id));
    expect(filtered.state.positions.get("Grace")).toEqual(
      analystAnchors.get("Grace"),
    );
    const restored = layoutGraph(analystGraph, { previous: filtered.state });
    expect(restored.nodes).toEqual(initial.nodes);
    expect(overlapPairs(restored.nodes)).toEqual([]);
  });

  it("reuses prior coordinates and leaves unrelated components exact during expansion", () => {
    const before = layoutGraph(
      graphOf(
        ["A", "B", "C", "D"],
        [
          ["A", "B"],
          ["C", "D"],
        ],
      ),
    );
    const after = layoutGraph(
      graphOf(
        ["A", "B", "C", "D", "new"],
        [
          ["A", "B"],
          ["C", "D"],
          ["A", "new"],
        ],
      ),
      { previous: before.state },
    );
    for (const n of before.nodes)
      expect(after.nodes.find((a) => a.id === n.id)).toEqual(n);
    expect(overlapPairs(after.nodes)).toEqual([]);
    const prior = new Map([["opaque:001", { x: 123, y: -456 }]]);
    expect(
      layoutGraph(graphOf(["opaque:001"], []), { prior }).nodes[0],
    ).toMatchObject({ id: "opaque:001", x: 123, y: -456 });
  });

  it("preserves pins and manual drags even in conflict and explicitly reports the conflict", () => {
    const graph = graphOf(["pin", "drag"], [["pin", "drag"]]);
    const result = layoutGraph(graph, {
      pins: new Map([["pin", { x: 0, y: 0 }]]),
      anchors: new Map([
        ["drag", { x: 0, y: 0 }],
        ["pin", { x: 99, y: 99 }],
      ]),
    });
    expect(result.nodes.map(({ x, y }) => ({ x, y }))).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
    expect(result.unresolved).toContainEqual({
      ids: ["pin"],
      reason: "pin-overrides-anchor",
    });
    expect(
      result.unresolved.some(
        (c) =>
          c.reason === "fixed-overlap" &&
          c.ids.includes("pin") &&
          c.ids.includes("drag"),
      ),
    ).toBe(true);
    const released = layoutGraph(graph, {
      previous: result.state,
      pins: new Map([["pin", { x: 0, y: 0 }]]),
    });
    expect(released.nodes.find((n) => n.id === "pin")).toMatchObject({
      x: 0,
      y: 0,
      pinned: true,
    });
    expect(overlapPairs(released.nodes)).toEqual([]);
  });

  it("resolves unequal radii and reports impossible preserved conflicts", () => {
    const graph = graphOf(
      ["big", "small", "tiny"],
      [
        ["big", "small"],
        ["big", "tiny"],
      ],
    );
    const result = layoutGraph(graph, {
      radii: new Map([
        ["big", 180],
        ["small", 50],
        ["tiny", 0],
      ]),
    });
    expect(overlapPairs(result.nodes)).toEqual([]);
    const seeded = layoutGraph(graphOf(["a", "b"], []), {
      prior: new Map([
        ["a", { x: 0, y: 0 }],
        ["b", { x: 0, y: 0 }],
      ]),
    });
    expect(overlapPairs(seeded.nodes)).toEqual([]);
    const isolated = graphOf(["a", "b"], []);
    const before = layoutGraph(isolated);
    const b = before.state.positions.get("b");
    if (!b) throw new Error("Missing b");
    const conflict = layoutGraph(isolated, {
      previous: before.state,
      anchors: new Map([["a", b]]),
    });
    expect(conflict.state.positions.get("b")).toEqual(b);
    expect(conflict.unresolved).toContainEqual({
      ids: ["a", "b"],
      reason: "overlap",
    });
  });

  it("moves only affected free nodes after an anchor or radius changes", () => {
    const graph = graphOf(["A", "leaf", "untouched"], [["A", "leaf"]]);
    const first = layoutGraph(graph, {
      anchors: new Map([["A", { x: 0, y: 0 }]]),
    });
    const leaf = first.state.positions.get("leaf");
    if (!leaf) throw new Error("Missing leaf");
    const dragged = layoutGraph(graph, {
      previous: first.state,
      anchors: new Map([["A", leaf]]),
    });
    expect(dragged.state.positions.get("A")).toEqual(leaf);
    expect(dragged.state.positions.get("untouched")).toEqual(
      first.state.positions.get("untouched"),
    );
    expect(overlapPairs(dragged.nodes)).toEqual([]);
    const resized = layoutGraph(graph, {
      previous: first.state,
      radii: new Map([["leaf", 200]]),
    });
    expect(overlapPairs(resized.nodes)).toEqual([]);
    expect(resized.state.positions.get("untouched")).toEqual(
      first.state.positions.get("untouched"),
    );
  });

  it("handles empty, isolated, opaque IDs and disconnected graphs without losing nodes", () => {
    expect(layoutGraph(graphOf([], [])).nodes).toEqual([]);
    const graph = graphOf(
      ["__proto__", "", "001", "1", "constructor"],
      [["001", "1"]],
    );
    const result = layoutGraph(graph);
    expect(result.nodes.map((n) => n.id)).toEqual([
      "",
      "001",
      "1",
      "__proto__",
      "constructor",
    ]);
    expect(result.components).toHaveLength(4);
    expect(overlapPairs(result.nodes)).toEqual([]);
  });

  it("handles a connected cycle and chain with identical geometry under reordered input", () => {
    const graph = graphOf(
      ["a", "b", "c", "d", "e", "f"],
      [
        ["a", "b"],
        ["b", "c"],
        ["c", "d"],
        ["d", "a"],
        ["d", "e"],
        ["e", "f"],
      ],
    );
    const result = layoutGraph(graph);
    expect(result.components).toEqual([["a", "b", "c", "d", "e", "f"]]);
    expect(overlapPairs(result.nodes)).toEqual([]);
    expect(
      layoutGraph({
        nodes: [...graph.nodes].reverse(),
        relationships: [...graph.relationships].reverse(),
      }).nodes,
    ).toEqual(result.nodes);
  });

  it("bounds work and preserves every ID on zero budget and interruption", () => {
    const graph = hubGraph(1000);
    for (const options of [
      { maxCandidates: 0 },
      { maxComparisons: 0 },
      { shouldInterrupt: () => true },
    ]) {
      const result = layoutGraph(graph, options);
      expect(result.nodes).toHaveLength(1001);
      expect(result.work.complete).toBe(false);
      expect(result.work.comparisons).toBeLessThanOrEqual(1_000_000);
      expect(
        result.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)),
      ).toBe(true);
      expect(result.unresolved.length).toBeGreaterThan(0);
    }
    let calls = 0;
    const result = layoutGraph(graph, { shouldInterrupt: () => ++calls > 30 });
    expect(result.unresolved.some((c) => c.reason === "interrupted")).toBe(
      true,
    );
  });

  it.each([100, 1000, 10_000])(
    "lays out a bounded %i-neighbor hub with an independent overlap check",
    (count) => {
      const result = layoutGraph(hubGraph(count));
      expect(result.nodes).toHaveLength(count + 1);
      expect(result.work.complete).toBe(true);
      expect(result.unresolved).toEqual([]);
      expect(overlapPairs(result.nodes)).toEqual([]);
      expect(result.work.candidates).toBeLessThanOrEqual(250_000);
      expect(result.work.comparisons).toBeLessThanOrEqual(1_000_000);
    },
  );

  it("rejects invalid layout parameters and malformed topology without mutating inputs", () => {
    const graph = graphOf(["a"], []);
    for (const options of [
      { clearance: -1 },
      { edgeLength: Infinity },
      { maxCandidates: 0.5 },
      { maxComparisons: -1 },
      { relaxationPasses: 9 },
      { radii: new Map([["a", NaN]]) },
      { pins: new Map([["a", { x: Infinity, y: 0 }]]) },
    ])
      expect(() => layoutGraph(graph, options)).toThrow(LayoutInputError);
    expect(() => layoutGraph(graphOf(["a", "a"], []))).toThrow(
      LayoutInputError,
    );
    expect(() => layoutGraph(graphOf(["a"], [["a", "missing"]]))).toThrow(
      LayoutInputError,
    );
    const before = JSON.stringify(graph);
    const previous = layoutGraph(graph);
    const saved = [...previous.state.positions];
    layoutGraph(graph, { previous: previous.state });
    expect([...previous.state.positions]).toEqual(saved);
    expect(JSON.stringify(graph)).toBe(before);
  });
});
