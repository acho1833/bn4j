import {
  fitViewport,
  type Point,
  type Viewport,
  worldToScreen,
  zoomAt,
} from "../../src/graph/geometry/index.ts";
import type { GraphPayload } from "../fixtures/generate.ts";

export const WIDTH = 800;
export const HEIGHT = 600;
export const LIMITS = { minScale: 0.1, maxScale: 4 };
export type Scene = ReturnType<typeof scene>;
export function scene(graph: GraphPayload) {
  const nodes = graph.nodes.map((node, i) => ({
    ...node,
    x: 60 + (i % 10) * 65,
    y: 60 + Math.floor(i / 10) * 48,
    radius: 5,
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = graph.edges.map((edge) => {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) throw new Error("Missing edge endpoint");
    return { ...edge, source, target };
  });
  return {
    nodes,
    edges,
    initial: fitViewport(nodes, {
      ...LIMITS,
      width: WIDTH,
      height: HEIGHT,
      padding: 80,
    }).viewport,
  };
}

/** Bounded closed pan/zoom cycle, same inputs and world anchor for both backends. */
export function camera(initial: Viewport, frame: number): Viewport {
  const phase = ((frame % 120) / 120) * Math.PI * 2;
  const zoomed = zoomAt(
    initial,
    { x: 400, y: 300 },
    1 + 0.12 * Math.sin(phase),
    LIMITS,
  );
  return {
    ...zoomed,
    x: zoomed.x + 16 * Math.sin(phase),
    y: zoomed.y + 12 * Math.cos(phase),
  };
}

/** Identical CPU tessellation for Canvas and WebGL; directed edges, loops and parallel offsets. */
export function triangles(s: Scene, view: Viewport) {
  const edges: number[] = [];
  const nodes: number[] = [];
  const tri = (out: number[], a: Point, b: Point, c: Point) => {
    // Canvas fills a shared nonzero path: opposite winding cancels at crossings.
    const positive = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
    const second = positive ? b : c,
      third = positive ? c : b;
    out.push(a.x, a.y, second.x, second.y, third.x, third.y);
  };
  const line = (a: Point, b: Point) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const x = (-(b.y - a.y) / length) * 0.5,
      y = ((b.x - a.x) / length) * 0.5;
    const p = { x: a.x + x, y: a.y + y },
      q = { x: a.x - x, y: a.y - y };
    const r = { x: b.x + x, y: b.y + y },
      t = { x: b.x - x, y: b.y - y };
    tri(edges, p, q, r);
    tri(edges, q, r, t);
  };
  for (const [i, edge] of s.edges.entries()) {
    const a = worldToScreen(edge.source, view),
      b = worldToScreen(edge.target, view);
    if (edge.source.id === edge.target.id) {
      for (let j = 0; j < 16; j++) {
        const point = (k: number) => ({
          x: a.x + 8 * Math.cos((k * Math.PI) / 8),
          y: a.y - 8 + 8 * Math.sin((k * Math.PI) / 8),
        });
        line(point(j), point(j + 1));
      }
    } else {
      const offset = edge.kind === "parallel" ? 3 + (i % 2) * 3 : 0;
      const start = { x: a.x, y: a.y + offset },
        end = { x: b.x, y: b.y + offset };
      line(start, end);
      const dx = end.x - start.x,
        dy = end.y - start.y,
        length = Math.hypot(dx, dy);
      const tip = { x: start.x + dx * 0.65, y: start.y + dy * 0.65 };
      tri(
        edges,
        tip,
        {
          x: tip.x - (dx / length) * 6 - (dy / length) * 3,
          y: tip.y - (dy / length) * 6 + (dx / length) * 3,
        },
        {
          x: tip.x - (dx / length) * 6 + (dy / length) * 3,
          y: tip.y - (dy / length) * 6 - (dx / length) * 3,
        },
      );
    }
  }
  for (const node of s.nodes) {
    const p = worldToScreen(node, view),
      radius = node.radius * view.scale;
    for (let j = 0; j < 16; j++) {
      const point = (k: number) => ({
        x: p.x + Math.cos((k * Math.PI) / 8) * radius,
        y: p.y + Math.sin((k * Math.PI) / 8) * radius,
      });
      tri(nodes, p, point(j), point(j + 1));
    }
  }
  return { edges, nodes };
}
export function pick(s: Scene, view: Viewport, point: Point) {
  return s.nodes.findLast((node) => {
    const p = worldToScreen(node, view);
    return Math.hypot(point.x - p.x, point.y - p.y) <= node.radius * view.scale;
  })?.id;
}
export function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) throw new Error("No samples");
  return {
    median: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}
