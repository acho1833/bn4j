import type { Point, PositionedNode } from "../geometry";
import type { Graph } from "../model";

export function graphOf(
  ids: readonly string[],
  pairs: readonly (readonly [string, string])[],
): Graph {
  return {
    nodes: ids.map((id) => ({ id, labels: [], properties: {} })),
    relationships: pairs.map(([source, target], i) => ({
      id: `e${i}`,
      source,
      target,
      type: "LINK",
      properties: {},
    })),
  };
}

export function hubGraph(count: number): Graph {
  const leaves = Array.from(
    { length: count },
    (_, i) => `leaf${String(i).padStart(5, "0")}`,
  );
  return graphOf(
    ["hub", ...leaves],
    leaves.map((id) => ["hub", id]),
  );
}

export const analystGraph = graphOf(
  [
    "Ada",
    "Grace",
    "Lin",
    "Sam",
    "Ada-leaf",
    "Grace-leaf",
    "isolated",
    "other1",
    "other2",
  ],
  [
    ["Ada", "Lin"],
    ["Grace", "Lin"],
    ["Ada", "Sam"],
    ["Grace", "Sam"],
    ["Ada", "Ada-leaf"],
    ["Grace", "Grace-leaf"],
    ["other1", "other2"],
  ],
);
export const analystAnchors: ReadonlyMap<string, Point> = new Map([
  ["Ada", { x: -500, y: 0 }],
  ["Grace", { x: 500, y: 0 }],
]);

/** Independent sweep check: no production bucket/query or collision code. */
export function overlapPairs(
  nodes: readonly PositionedNode[],
  clearance = 12,
): string[][] {
  const ordered = [...nodes].sort((a, b) => a.x - a.radius - (b.x - b.radius));
  const overlaps: string[][] = [];
  let active: PositionedNode[] = [];
  for (const b of ordered) {
    active = active.filter((a) => a.x + a.radius + clearance > b.x - b.radius);
    for (const a of active) {
      const dx = a.x - b.x,
        dy = a.y - b.y;
      const required = a.radius + b.radius + clearance;
      if (dx * dx + dy * dy < (required - 1e-7) ** 2)
        overlaps.push([a.id, b.id]);
    }
    active.push(b);
  }
  return overlaps;
}

export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);
