import {
  expandNeighborhood,
  type Point,
  type PositionedNode,
} from "../geometry";
import type { Graph } from "../model";

export interface EdgePath {
  id: string;
  points: readonly Point[];
  label: Point;
}

/** Keep cached positions for filtered records; only new identities need placement. */
export function reconcilePositions(
  graph: Graph,
  previous: readonly PositionedNode[],
): readonly PositionedNode[] {
  if (!previous.length) return initialPositions(graph);
  const known = new Set(previous.map((node) => node.id));
  const requests = graph.nodes
    .filter((node) => !known.has(node.id))
    .map((node) => ({ id: node.id, radius: 32 }));
  if (!requests.length) return previous;
  const connecting = graph.relationships.find(
    (edge) => known.has(edge.source) !== known.has(edge.target),
  );
  const anchor = connecting
    ? known.has(connecting.source)
      ? connecting.source
      : connecting.target
    : previous[0]?.id;
  if (anchor === undefined) return initialPositions(graph);
  const result = expandNeighborhood(previous, requests, anchor, {
    clearance: 70,
  });
  return [
    ...result.nodes,
    ...result.unsatisfied.map(({ id }, index) => ({
      id,
      x: index * 90,
      y: 200,
      radius: 32,
    })),
  ];
}

/** Deterministic initial placement; failed placements retain a recoverable node. */
export function initialPositions(graph: Graph): readonly PositionedNode[] {
  const first = graph.nodes[0];
  if (!first) return [];
  const result = expandNeighborhood(
    [{ id: first.id, x: 0, y: 0, radius: 32 }],
    graph.nodes.slice(1).map((node) => ({ id: node.id, radius: 32 })),
    first.id,
    { clearance: 180 },
  );
  return [
    ...result.nodes,
    ...result.unsatisfied.map(({ id }, index) => ({
      id,
      x: index * 90,
      y: 200,
      radius: 32,
    })),
  ];
}

export function moveNode(
  nodes: readonly PositionedNode[],
  id: string,
  point: Point,
) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return nodes;
  return nodes.map((node) =>
    node.id === id && !node.pinned ? { ...node, ...point } : node,
  );
}

export function overlaps(nodes: readonly PositionedNode[]) {
  return nodes.flatMap((node, index) =>
    nodes
      .slice(index + 1)
      .filter(
        (other) =>
          Math.hypot(node.x - other.x, node.y - other.y) <
          node.radius + other.radius + 12,
      )
      .map((other) => [node.id, other.id] as const),
  );
}

/** Sampled curves are shared by drawing and hit testing, including self-loops. */
export function edgePaths(
  graph: Graph,
  nodes: readonly PositionedNode[],
): EdgePath[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const groups = new Map<string, string[]>();
  for (const edge of graph.relationships) {
    const key = JSON.stringify([edge.source, edge.target].sort());
    groups.set(key, [...(groups.get(key) ?? []), edge.id]);
  }
  return graph.relationships.flatMap((edge) => {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) return [];
    const group =
      groups.get(JSON.stringify([edge.source, edge.target].sort())) ?? [];
    const index = group.indexOf(edge.id);
    const points: Point[] = [];
    // A coincident drag still needs finite geometry until overlap recovery.
    if (
      source.id === target.id ||
      (source.x === target.x && source.y === target.y)
    ) {
      const radius = 90 + index * 30;
      const offset = source.radius / Math.sqrt(2);
      const start = { x: source.x - offset, y: source.y - offset };
      const end = { x: source.x + offset, y: source.y - offset };
      for (let step = 0; step <= 48; step++) {
        const t = step / 48;
        points.push({
          x:
            (1 - t) ** 3 * start.x +
            3 * (1 - t) ** 2 * t * (source.x - radius) +
            3 * (1 - t) * t * t * (source.x + radius) +
            t ** 3 * end.x,
          y:
            (1 - t) ** 3 * start.y +
            3 * (1 - t) * t * (source.y - radius * 1.7) +
            t ** 3 * end.y,
        });
      }
    } else {
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const length = Math.hypot(dx, dy) || 1;
      // Canonical orientation keeps reverse edges in distinct lanes too.
      const lane =
        (index - (group.length - 1) / 2) *
        170 *
        (source.id < target.id ? 1 : -1);
      const control = {
        x: (source.x + target.x) / 2 - (dy / length) * lane,
        y: (source.y + target.y) / 2 + (dx / length) * lane,
      };
      const start = {
        x:
          source.x +
          ((control.x - source.x) /
            Math.hypot(control.x - source.x, control.y - source.y)) *
            source.radius,
        y:
          source.y +
          ((control.y - source.y) /
            Math.hypot(control.x - source.x, control.y - source.y)) *
            source.radius,
      };
      const end = {
        x:
          target.x +
          ((control.x - target.x) /
            Math.hypot(control.x - target.x, control.y - target.y)) *
            target.radius,
        y:
          target.y +
          ((control.y - target.y) /
            Math.hypot(control.x - target.x, control.y - target.y)) *
            target.radius,
      };
      for (let step = 0; step <= 48; step++) {
        const t = step / 48;
        points.push({
          x:
            (1 - t) ** 2 * start.x +
            2 * (1 - t) * t * control.x +
            t * t * end.x,
          y:
            (1 - t) ** 2 * start.y +
            2 * (1 - t) * t * control.y +
            t * t * end.y,
        });
      }
    }
    const labelIndex =
      source.id === target.id || group.length === 1
        ? 24
        : index % 2 === 0
          ? 15
          : 33;
    return [{ id: edge.id, points, label: points[labelIndex] as Point }];
  });
}

export function hitEdge(
  paths: readonly EdgePath[],
  point: Point,
  tolerance: number,
) {
  let closest: string | undefined;
  let distance = tolerance;
  for (const path of paths) {
    for (let i = 1; i < path.points.length; i++) {
      const a = path.points[i - 1] as Point;
      const b = path.points[i] as Point;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const t = Math.max(
        0,
        Math.min(
          1,
          ((point.x - a.x) * dx + (point.y - a.y) * dy) /
            (dx * dx + dy * dy || 1),
        ),
      );
      const current = Math.hypot(
        point.x - a.x - t * dx,
        point.y - a.y - t * dy,
      );
      if (current < distance) {
        distance = current;
        closest = path.id;
      }
    }
  }
  return closest;
}
