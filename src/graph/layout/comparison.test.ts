import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import {
  expandNeighborhood,
  type Point,
  type PositionedNode,
} from "../geometry";
import type { Graph } from "../model";
import {
  analystAnchors,
  analystGraph,
  distance,
  hubGraph,
  overlapPairs,
} from "./fixtures";
import { type LayoutOptions, type LayoutResult, layoutGraph } from "./index";

/** Reproduce #48 at 838f5d9, including its bounded-search fallback. */
function scene48(graph: Graph): readonly PositionedNode[] {
  if (graph.nodes.length === 0) return [];
  const first = graph.nodes[0].id;
  const placed = expandNeighborhood(
    [{ id: first, x: 0, y: 0, radius: 32 }],
    graph.nodes.slice(1).map(({ id }) => ({ id, radius: 32 })),
    first,
    { clearance: 180 },
  );
  return [
    ...placed.nodes,
    ...placed.unsatisfied.map(({ id }, i) => ({
      id,
      x: i * 90,
      y: 200,
      radius: 32,
    })),
  ];
}

/**
 * Experimental representative-distance stress, intentionally test-only. Four
 * deterministic high-degree pivots, BFS distances, four capped gradient steps.
 * This is a small original experiment, not an implementation of Ortmann et al.
 * It uses O(4V) distance storage, never an all-pairs matrix.
 */
function pivotStress(graph: Graph, options: LayoutOptions): LayoutResult {
  const seed = layoutGraph(graph, { ...options, relaxationPasses: 0 });
  const adjacency = new Map(
    graph.nodes.map(({ id }) => [id, new Set<string>()]),
  );
  for (const e of graph.relationships) {
    if (e.source === e.target) continue;
    adjacency.get(e.source)?.add(e.target);
    adjacency.get(e.target)?.add(e.source);
  }
  const ids = [...adjacency.keys()].sort();
  const pivots = [...ids]
    .sort(
      (a, b) =>
        (adjacency.get(b)?.size ?? 0) - (adjacency.get(a)?.size ?? 0) ||
        (a < b ? -1 : 1),
    )
    .slice(0, 4);
  const distances = pivots.map((pivot) => {
    const map = new Map([[pivot, 0]]),
      queue = [pivot];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      for (const n of adjacency.get(id) ?? [])
        if (!map.has(n)) {
          map.set(n, (map.get(id) ?? 0) + 1);
          queue.push(n);
        }
    }
    return map;
  });
  let positions = new Map(seed.state.positions);
  for (let pass = 0; pass < 4; pass++) {
    const next = new Map(positions);
    for (const id of ids) {
      if (options.anchors?.has(id) || options.pins?.has(id)) continue;
      const p = positions.get(id) as Point;
      let dx = 0,
        dy = 0,
        weight = 0;
      for (let j = 0; j < pivots.length; j++) {
        const hops = distances[j].get(id);
        if (!hops) continue;
        const q = positions.get(pivots[j]) as Point;
        const length = distance(p, q) || 1;
        const w = 1 / hops ** 2;
        const factor = (length - hops * 160) / length;
        dx += (q.x - p.x) * factor * w;
        dy += (q.y - p.y) * factor * w;
        weight += w;
      }
      const scale = Math.min(
        0.25 / (weight || 1),
        40 / (Math.hypot(dx, dy) || 1),
      );
      next.set(id, { x: p.x + dx * scale, y: p.y + dy * scale });
    }
    positions = next;
  }
  // Empty signatures make these coordinates movable collision-repair seeds.
  return layoutGraph(graph, {
    ...options,
    previous: { positions, neighborhoods: new Map(), fixed: new Set() },
    relaxationPasses: 0,
  });
}

const variants = ["scene48", "hub-first", "relax-2", "pivot-4"] as const;
type Variant = (typeof variants)[number];
function run(
  variant: Variant,
  graph: Graph,
  options: LayoutOptions,
): LayoutResult | readonly PositionedNode[] {
  if (variant === "scene48") return scene48(graph);
  if (variant === "pivot-4") return pivotStress(graph, options);
  return layoutGraph(graph, {
    ...options,
    relaxationPasses: variant === "hub-first" ? 0 : 2,
  });
}
function isResult(
  result: LayoutResult | readonly PositionedNode[],
): result is LayoutResult {
  return "nodes" in result;
}
const nodesOf = (result: LayoutResult | readonly PositionedNode[]) =>
  isResult(result) ? result.nodes : result;
function metrics(graph: Graph, nodes: readonly PositionedNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lengths = graph.relationships.map((e) =>
    distance(byId.get(e.source) as Point, byId.get(e.target) as Point),
  );
  const bridge = ["Lin", "Sam"].flatMap((id) => {
    const p = byId.get(id),
      a = byId.get("Ada"),
      b = byId.get("Grace");
    return p && a && b
      ? [distance(p, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })]
      : [];
  });
  return {
    edgeMean: Math.round(
      lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1),
    ),
    edgeMax: Math.round(Math.max(0, ...lengths)),
    bridgeMidpointMean: bridge.length
      ? Math.round(bridge.reduce((a, b) => a + b, 0) / bridge.length)
      : null,
    overlaps: overlapPairs(nodes).length,
  };
}

it.skipIf(process.env.BN4J_LAYOUT_COMPARE !== "1")(
  "prints a reproducible same-workload comparison",
  () => {
    const gc = (globalThis as { gc?: () => void }).gc;
    const rows: object[] = [];
    for (const [name, graph, options] of [
      ["analyst", analystGraph, { anchors: analystAnchors }],
      ...[100, 1000, 10_000].map(
        (count) => [`hub-${count}`, hubGraph(count), {}] as const,
      ),
    ] as const) {
      for (const variant of variants) {
        run(variant, graph, options); // Warm code before measurement.
        const samples: { ms: number; retainedKiB: number | null }[] = [];
        let result: ReturnType<typeof run> = [];
        for (let i = 0; i < 3; i++) {
          result = [];
          gc?.();
          const before = process.memoryUsage().heapUsed;
          const start = performance.now();
          result = run(variant, graph, options);
          const ms = performance.now() - start;
          gc?.();
          samples.push({
            ms,
            retainedKiB: gc
              ? Math.round((process.memoryUsage().heapUsed - before) / 1024)
              : null,
          });
        }
        const ordered = samples.sort((a, b) => a.ms - b.ms);
        const median = ordered[1];
        rows.push({
          graph: name,
          variant,
          ms: +median.ms.toFixed(2),
          retainedKiB: median.retainedKiB,
          ...metrics(graph, nodesOf(result)),
          unresolved: isResult(result) ? result.unresolved.length : null,
          comparisons: isResult(result) ? result.work.comparisons : null,
        });
        expect(nodesOf(result)).toHaveLength(graph.nodes.length);
      }
    }
    const filtered = {
      nodes: analystGraph.nodes.filter(
        (n) => n.id !== "Grace" && n.id !== "Grace-leaf",
      ),
      relationships: analystGraph.relationships.filter(
        (e) => e.source !== "Grace" && e.target !== "Grace",
      ),
    };
    for (const variant of variants) {
      const before = run(variant, analystGraph, { anchors: analystAnchors });
      const hidden = run(variant, filtered, {
        previous: isResult(before) ? before.state : undefined,
      });
      const restored = run(variant, analystGraph, {
        previous: isResult(hidden) ? hidden.state : undefined,
      });
      const original = new Map(nodesOf(before).map((n) => [n.id, n]));
      rows.push({
        graph: "filter-restore",
        variant,
        hiddenMaxDisplacement: Math.max(
          ...nodesOf(hidden).map((n) =>
            distance(n, original.get(n.id) as Point),
          ),
        ),
        restoredMaxDisplacement: Math.max(
          ...nodesOf(restored).map((n) =>
            distance(n, original.get(n.id) as Point),
          ),
        ),
      });
    }
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          gc: Boolean(gc),
          rows,
        },
        null,
        2,
      ),
    );
  },
  30_000,
);
