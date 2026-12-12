import type { Point, PositionedNode } from "../geometry";
import type { Graph } from "../model";

export interface LayoutState {
  /** Retain this map across filters, including IDs absent from the visible graph. */
  readonly positions: ReadonlyMap<string, Point>;
  readonly neighborhoods: ReadonlyMap<string, string>;
  /** Controls from last call, so releasing a drag/pin makes that node free. */
  readonly fixed: ReadonlySet<string>;
}

export interface LayoutOptions {
  readonly radii?: ReadonlyMap<string, number>;
  readonly previous?: LayoutState;
  /** Optional free seed coordinates when no retained state exists. */
  readonly prior?: ReadonlyMap<string, Point>;
  /** Current manual drags remain exact until removed from this map. */
  readonly anchors?: ReadonlyMap<string, Point>;
  /** Hard pins override manual anchors and remain exact, even in conflict. */
  readonly pins?: ReadonlyMap<string, Point>;
  readonly clearance?: number;
  readonly edgeLength?: number;
  readonly maxCandidates?: number;
  readonly maxComparisons?: number;
  /** Default 0: measured workload gains no quality from extra passes; maximum 8. */
  readonly relaxationPasses?: number;
  /** Checked between nodes and candidates; use in a worker for UI cancellation. */
  readonly shouldInterrupt?: () => boolean;
}

export interface LayoutConstraint {
  readonly ids: readonly string[];
  readonly reason:
    | "fixed-overlap"
    | "overlap"
    | "budget-exhausted"
    | "interrupted"
    | "pin-overrides-anchor";
}

export interface LayoutResult {
  readonly nodes: readonly PositionedNode[];
  readonly components: readonly (readonly string[])[];
  readonly state: LayoutState;
  readonly unresolved: readonly LayoutConstraint[];
  readonly work: {
    readonly candidates: number;
    readonly comparisons: number;
    /** True when every node was checked; see unresolved for preserved conflicts. */
    readonly complete: boolean;
  };
}

export class LayoutInputError extends RangeError {
  readonly code = "invalid-layout-input";
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
// Bounds protect arithmetic and spatial bucket keys, not application graph size.
const finiteCoordinate = (n: number) =>
  Number.isFinite(n) && Math.abs(n) <= 1e12;
const pointValid = (p: Point) => finiteCoordinate(p.x) && finiteCoordinate(p.y);
function requireInput(ok: boolean, message: string): asserts ok {
  if (!ok) throw new LayoutInputError(message);
}

function angle(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++)
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return ((hash >>> 0) / 4294967296) * Math.PI * 2;
}

/**
 * Original bounded hub-first placement, followed by local barycenter relaxation
 * and size-aware spatial collision search. No graph distances or all-pairs table.
 * Input graph is the merged model; topology is undirected for placement only.
 * Relationship identities, direction and properties remain in the caller's graph.
 * Stable prior nodes never move unless their neighborhood/radius/anchor changes
 * and they collide. New nodes yield to existing nodes, including other components.
 */
export function layoutGraph(
  graph: Graph,
  options: LayoutOptions = {},
): LayoutResult {
  const {
    clearance = 12,
    edgeLength = 160,
    maxCandidates = 250_000,
    maxComparisons = 1_000_000,
    relaxationPasses = 0,
  } = options;
  requireInput(
    Number.isFinite(clearance) && clearance >= 0 && clearance <= 1e6,
    "Invalid clearance",
  );
  requireInput(
    Number.isFinite(edgeLength) && edgeLength > 0 && edgeLength <= 1e6,
    "Invalid edge length",
  );
  for (const [name, value, limit] of [
    ["candidate budget", maxCandidates, 2_000_000],
    ["comparison budget", maxComparisons, 10_000_000],
    ["relaxation passes", relaxationPasses, 8],
  ] as const)
    requireInput(
      Number.isInteger(value) && value >= 0 && value <= limit,
      `Invalid ${name}`,
    );
  for (const map of [
    options.prior,
    options.previous?.positions,
    options.anchors,
    options.pins,
  ])
    if (map)
      for (const p of map.values())
        requireInput(pointValid(p), "Invalid coordinates");
  const ids = graph.nodes.map((n) => n.id).sort(compare);
  requireInput(
    ids.every((id) => typeof id === "string") &&
      new Set(ids).size === ids.length,
    "Node IDs must be unique strings",
  );
  const adjacency = new Map(ids.map((id) => [id, new Set<string>()]));
  for (const e of graph.relationships) {
    requireInput(
      adjacency.has(e.source) && adjacency.has(e.target),
      "Missing visible endpoint",
    );
    if (e.source === e.target) continue;
    adjacency.get(e.source)?.add(e.target);
    adjacency.get(e.target)?.add(e.source);
  }
  const neighbors = new Map(
    [...adjacency].map(([id, set]) => [id, [...set].sort(compare)]),
  );
  const radii = new Map<string, number>();
  for (const id of ids) {
    const radius = options.radii?.get(id) ?? 32;
    requireInput(
      Number.isFinite(radius) && radius >= 0 && radius <= 1e6,
      "Invalid radius",
    );
    radii.set(id, radius);
  }
  const signatures = new Map(
    [...neighbors].map(([id, list]) => [
      id,
      JSON.stringify([radii.get(id), clearance, list]),
    ]),
  );
  const components: string[][] = [];
  const visited = new Set<string>();
  for (const id of ids) {
    if (visited.has(id)) continue;
    const queue = [id];
    visited.add(id);
    for (let i = 0; i < queue.length; i++)
      for (const n of neighbors.get(queue[i]) ?? [])
        if (!visited.has(n)) {
          visited.add(n);
          queue.push(n);
        }
    components.push(queue.sort(compare));
  }
  const positions = new Map<string, Point>(options.prior);
  for (const [id, p] of options.previous?.positions ?? [])
    positions.set(id, { ...p });
  const fixed = new Set<string>();
  const stable = new Set<string>();
  const fresh = new Set<string>();
  const movedControls = new Set<string>();
  const unresolved: LayoutConstraint[] = [];
  for (const id of ids) {
    const pin = options.pins?.get(id);
    const anchor = options.anchors?.get(id);
    if (pin && anchor && (pin.x !== anchor.x || pin.y !== anchor.y))
      unresolved.push({ ids: [id], reason: "pin-overrides-anchor" });
    if (pin || anchor) {
      const old = positions.get(id);
      const current = (pin ?? anchor) as Point;
      if (!old || old.x !== current.x || old.y !== current.y)
        movedControls.add(id);
      positions.set(id, { ...((pin ?? anchor) as Point) });
      fixed.add(id);
    } else if (positions.has(id)) {
      if (
        options.previous &&
        options.previous.neighborhoods.get(id) === signatures.get(id) &&
        !options.previous.fixed.has(id)
      )
        stable.add(id);
    } else fresh.add(id);
  }
  for (const id of movedControls)
    for (const neighbor of neighbors.get(id) ?? []) stable.delete(neighbor);
  // Reserve a separate horizontal region for new disconnected components.
  let cursor = 0;
  for (const id of ids) {
    const p = positions.get(id);
    if (p)
      cursor = Math.max(cursor, p.x + (radii.get(id) ?? 32) + edgeLength * 2);
  }
  const order: string[] = [];
  const slots = new Map<string, number>();
  for (const component of components) {
    const sorted = [...component].sort(
      (a, b) =>
        (neighbors.get(b)?.length ?? 0) - (neighbors.get(a)?.length ?? 0) ||
        compare(a, b),
    );
    let seeds = 0;
    const origin = cursor;
    for (const id of sorted) {
      order.push(id);
      if (positions.has(id)) continue;
      const placed = (neighbors.get(id) ?? []).filter((n) => positions.has(n));
      let p: Point;
      if (placed.length > 1) {
        p = { x: 0, y: 0 };
        for (const n of placed) {
          const q = positions.get(n) as Point;
          p = { x: p.x + q.x / placed.length, y: p.y + q.y / placed.length };
        }
      } else if (placed.length === 1) {
        const parent = placed[0];
        const q = positions.get(parent) as Point;
        const slot = (slots.get(parent) ?? 0) + 1;
        slots.set(parent, slot);
        const spacing =
          2 * Math.max(radii.get(id) ?? 32, radii.get(parent) ?? 32) +
          clearance;
        const distance = Math.max(
          edgeLength,
          spacing,
          Math.sqrt(slot) * spacing * 0.85,
        );
        const theta = angle(parent) + slot * goldenAngle;
        p = {
          x: q.x + Math.cos(theta) * distance,
          y: q.y + Math.sin(theta) * distance,
        };
      } else {
        p = { x: origin + seeds++ * edgeLength * 3, y: 0 };
      }
      positions.set(id, p);
      cursor = Math.max(cursor, p.x + (radii.get(id) ?? 32) + edgeLength * 2);
    }
    cursor += edgeLength * 2;
  }
  let interrupted = false;
  const stop = () => {
    interrupted ||= options.shouldInterrupt?.() ?? false;
    return interrupted;
  };
  // Only fresh shared nodes relax. Prior coordinates are stronger context than
  // a changed visible barycenter: filtering must not rotate or collapse a scene.
  for (let pass = 0; pass < relaxationPasses && !stop(); pass++) {
    const updates = new Map<string, Point>();
    for (const id of order) {
      if (stop()) break;
      const list = neighbors.get(id) ?? [];
      if (!fresh.has(id) || list.length < 2) continue;
      let x = 0,
        y = 0;
      for (const n of list) {
        if (stop()) break;
        const p = positions.get(n) as Point;
        x += p.x / list.length;
        y += p.y / list.length;
      }
      const p = positions.get(id) as Point;
      if (interrupted) break;
      const dx = x - p.x,
        dy = y - p.y;
      const scale = Math.min(0.5, edgeLength / (Math.hypot(dx, dy) || 1));
      updates.set(id, { x: p.x + dx * scale, y: p.y + dy * scale });
    }
    for (const [id, p] of updates) positions.set(id, p);
  }
  // Center buckets sized by largest circle guarantee a 3x3 neighborhood query.
  let maxRadius = 0;
  for (const r of radii.values()) maxRadius = Math.max(maxRadius, r);
  const cell = Math.max(1, 2 * maxRadius + clearance);
  const buckets = new Map<string, PositionedNode[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  let candidates = 0,
    comparisons = 0,
    complete = true;
  const accepted = new Map<string, PositionedNode>();
  // Protect unchanged nodes before placing affected or new nodes around them.
  const collisionOrder = [...order].sort(
    (a, b) =>
      Number(fixed.has(b)) - Number(fixed.has(a)) ||
      Number(stable.has(b)) - Number(stable.has(a)),
  );
  for (const id of collisionOrder) {
    const origin = positions.get(id) as Point;
    const radius = radii.get(id) as number;
    const immovable = fixed.has(id) || stable.has(id);
    let p = origin;
    let resolved = false;
    let failure: LayoutConstraint["reason"] = "overlap";
    for (let sample = 0; sample < 128; sample++) {
      if (stop()) {
        failure = "interrupted";
        break;
      }
      if (candidates >= maxCandidates) {
        failure = "budget-exhausted";
        break;
      }
      candidates++;
      if (sample) {
        const distance =
          Math.sqrt(sample) * Math.max(1, radius * 2 + clearance);
        const theta = angle(id) + sample * goldenAngle;
        p = {
          x: origin.x + Math.cos(theta) * distance,
          y: origin.y + Math.sin(theta) * distance,
        };
      }
      const bx = Math.floor(p.x / cell),
        by = Math.floor(p.y / cell);
      const conflicts: string[] = [];
      let exhausted = false;
      for (let dx = -1; dx <= 1 && !exhausted; dx++)
        for (let dy = -1; dy <= 1 && !exhausted; dy++)
          for (const other of buckets.get(key(bx + dx, by + dy)) ?? []) {
            if (comparisons >= maxComparisons) {
              exhausted = true;
              break;
            }
            comparisons++;
            if (
              Math.hypot(p.x - other.x, p.y - other.y) + 1e-8 <
              radius + other.radius + clearance
            )
              conflicts.push(other.id);
          }
      if (exhausted) {
        failure = "budget-exhausted";
        break;
      }
      if (!conflicts.length) {
        resolved = true;
        break;
      }
      if (immovable) {
        for (const other of conflicts)
          unresolved.push({
            ids: [other, id],
            reason:
              fixed.has(id) && fixed.has(other) ? "fixed-overlap" : "overlap",
          });
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      complete = false;
      unresolved.push({ ids: [id], reason: failure });
      p = origin;
    }
    const node: PositionedNode = {
      id,
      ...p,
      radius,
      ...(options.pins?.has(id) ? { pinned: true } : {}),
    };
    accepted.set(id, node);
    positions.set(id, { x: p.x, y: p.y });
    const bucketKey = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const bucket = buckets.get(bucketKey) ?? [];
    bucket.push(node);
    buckets.set(bucketKey, bucket);
  }
  return {
    nodes: ids.map((id) => accepted.get(id) as PositionedNode),
    components,
    state: { positions, neighborhoods: signatures, fixed },
    unresolved,
    work: { candidates, comparisons, complete },
  };
}
