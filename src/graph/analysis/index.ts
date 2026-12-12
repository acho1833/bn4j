import type { Graph } from "../model";

export {
  rankSimilarNeighbors,
  type SharedNeighbor,
  type SimilarityMatch,
  type SimilarityOptions,
  type SimilarityResult,
} from "./similarity";

export type Direction = "incoming" | "outgoing" | "either";
export interface TraversalOptions {
  readonly direction?: Direction;
  /** Exact type names; an empty list admits no relationships. */
  readonly relationshipTypes?: readonly string[];
  readonly maxNodes?: number;
  /** Counts adjacency records inspected, including filtered and parallel edges. */
  readonly maxEdges?: number;
  readonly maxDepth?: number;
  /** Synchronous cooperative cancellation, checked before each record. */
  readonly isCancelled?: () => boolean;
}
interface Arc {
  readonly nodeId: string;
  readonly relationshipId: string;
  readonly type: string;
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Build once from a validated, merged Graph. Copies topology only, never UI state. */
export class TraversalIndex {
  readonly #adjacency = new Map<string, Record<Direction, readonly Arc[]>>();

  constructor(graph: Graph) {
    const rows = new Map<string, Record<Direction, Arc[]>>();
    for (const { id } of graph.nodes)
      rows.set(id, { incoming: [], outgoing: [], either: [] });
    for (const edge of graph.relationships) {
      const forward = Object.freeze({
        nodeId: edge.target,
        relationshipId: edge.id,
        type: edge.type,
      });
      const reverse = Object.freeze({
        nodeId: edge.source,
        relationshipId: edge.id,
        type: edge.type,
      });
      rows.get(edge.source)?.outgoing.push(forward);
      rows.get(edge.target)?.incoming.push(reverse);
      rows.get(edge.source)?.either.push(forward);
      if (edge.source !== edge.target)
        rows.get(edge.target)?.either.push(reverse);
    }
    for (const [id, row] of rows) {
      for (const direction of ["incoming", "outgoing", "either"] as const) {
        row[direction].sort(
          (a, b) =>
            compare(a.nodeId, b.nodeId) ||
            compare(a.relationshipId, b.relationshipId),
        );
        Object.freeze(row[direction]);
      }
      this.#adjacency.set(id, Object.freeze(row));
    }
  }

  has(id: string): boolean {
    return this.#adjacency.has(id);
  }
  arcs(id: string, direction: Direction): readonly Arc[] {
    return this.#adjacency.get(id)?.[direction] ?? [];
  }
}

export interface SupportingPath {
  readonly nodeIds: readonly string[];
  /** Original IDs in traversal order; incoming traversal may reverse edge direction. */
  readonly relationshipIds: readonly string[];
}
export interface Neighbor {
  readonly nodeId: string;
  readonly distance: number;
  readonly path: SupportingPath;
  /** Present for distance two; distinct first-hop people, never edge multiplicity. */
  readonly intermediaryCount?: number;
}
type Stop = "cancelled" | "node-limit" | "edge-limit" | "depth-limit";
interface Evidence {
  readonly scope: "loaded-snapshot";
  readonly visitedNodes: number;
  readonly inspectedEdges: number;
}
export type TraversalResult<T> = Evidence &
  (
    | { readonly status: "complete"; readonly value: T }
    | { readonly status: Stop }
    | { readonly status: "missing-input"; readonly nodeIds: readonly unknown[] }
    | { readonly status: "invalid-options" }
  );
export type Connection =
  | {
      readonly kind: "self";
      readonly path: SupportingPath;
      readonly distance: 0;
    }
  | {
      readonly kind: "connected";
      readonly path: SupportingPath;
      readonly distance: number;
    }
  | { readonly kind: "disconnected" };

interface Parent {
  readonly nodeId: string;
  readonly relationshipId: string;
}
function pathTo(
  source: string,
  target: string,
  parents: Map<string, Parent>,
): SupportingPath {
  const nodeIds = [target];
  const relationshipIds: string[] = [];
  let current = target;
  while (current !== source) {
    const parent = parents.get(current);
    if (!parent) throw new Error("Traversal parent invariant");
    relationshipIds.push(parent.relationshipId);
    nodeIds.push(parent.nodeId);
    current = parent.nodeId;
  }
  return {
    nodeIds: nodeIds.reverse(),
    relationshipIds: relationshipIds.reverse(),
  };
}

function validOptions(options: TraversalOptions): boolean {
  return (
    [undefined, "incoming", "outgoing", "either"].includes(options.direction) &&
    (options.relationshipTypes === undefined ||
      (Array.isArray(options.relationshipTypes) &&
        options.relationshipTypes.every((type) => typeof type === "string"))) &&
    [options.maxNodes, options.maxEdges, options.maxDepth].every(
      (value) =>
        value === undefined || (Number.isSafeInteger(value) && value >= 0),
    ) &&
    (options.isCancelled === undefined ||
      typeof options.isCancelled === "function")
  );
}

function search(
  index: TraversalIndex,
  source: string,
  target: string | undefined,
  options: TraversalOptions,
  neighborhood: boolean,
): TraversalResult<Connection | readonly Neighbor[]> {
  let inspectedEdges = 0;
  const distances = new Map<string, number>();
  const parents = new Map<string, Parent>();
  const counts = new Map<string, number>();
  const evidence = (): Evidence => ({
    scope: "loaded-snapshot",
    visitedNodes: distances.size,
    inspectedEdges,
  });
  const stop = (status: Stop): TraversalResult<never> => ({
    ...evidence(),
    status,
  });
  if (!validOptions(options))
    return { ...evidence(), status: "invalid-options" };
  const missing = [source, ...(target === undefined ? [] : [target])].filter(
    (id) => typeof id !== "string" || !index.has(id),
  );
  if (missing.length)
    return {
      ...evidence(),
      status: "missing-input",
      nodeIds: [...new Set(missing)],
    };
  if (options.isCancelled?.()) return stop("cancelled");
  const maxNodes = options.maxNodes ?? 100_000;
  const maxEdges = options.maxEdges ?? 1_000_000;
  const maxDepth = Math.min(
    options.maxDepth ?? 10_000,
    neighborhood ? 2 : Number.MAX_SAFE_INTEGER,
  );
  if (maxNodes === 0) return stop("node-limit");
  distances.set(source, 0);
  if (target === source)
    return {
      ...evidence(),
      status: "complete",
      value: {
        kind: "self",
        distance: 0,
        path: pathTo(source, source, parents),
      },
    };
  const types =
    options.relationshipTypes === undefined
      ? undefined
      : new Set(options.relationshipTypes);
  const queue = [source];
  let depthLimited = false;
  for (let head = 0; head < queue.length; head++) {
    if (options.isCancelled?.()) return stop("cancelled");
    const current = queue[head];
    const depth = distances.get(current) ?? 0;
    if (neighborhood && depth === 2) continue;
    const counted = new Set<string>();
    for (const arc of index.arcs(current, options.direction ?? "outgoing")) {
      if (options.isCancelled?.()) return stop("cancelled");
      if (inspectedEdges >= maxEdges) return stop("edge-limit");
      inspectedEdges++;
      if (types && !types.has(arc.type)) continue;
      if (depth >= maxDepth) {
        if (!distances.has(arc.nodeId)) depthLimited = true;
        continue;
      }
      if (!distances.has(arc.nodeId)) {
        if (distances.size >= maxNodes) return stop("node-limit");
        distances.set(arc.nodeId, depth + 1);
        parents.set(arc.nodeId, {
          nodeId: current,
          relationshipId: arc.relationshipId,
        });
        queue.push(arc.nodeId);
        if (arc.nodeId === target)
          return {
            ...evidence(),
            status: "complete",
            value: {
              kind: "connected",
              distance: depth + 1,
              path: pathTo(source, target, parents),
            },
          };
      }
      if (
        neighborhood &&
        depth === 1 &&
        distances.get(arc.nodeId) === 2 &&
        !counted.has(arc.nodeId)
      ) {
        counted.add(arc.nodeId);
        counts.set(arc.nodeId, (counts.get(arc.nodeId) ?? 0) + 1);
      }
    }
  }
  if (depthLimited) return stop("depth-limit");
  if (!neighborhood)
    return {
      ...evidence(),
      status: "complete",
      value: { kind: "disconnected" },
    };
  const value: Neighbor[] = [...distances]
    .filter(([id]) => id !== source)
    .sort(([a], [b]) => compare(a, b))
    .map(([nodeId, distance]) => ({
      nodeId,
      distance,
      path: pathTo(source, nodeId, parents),
      ...(distance === 2 ? { intermediaryCount: counts.get(nodeId) ?? 0 } : {}),
    }));
  return { ...evidence(), status: "complete", value };
}

/** BFS retains one predecessor per discovered vertex; no path copies in the queue. */
export function shortestPath(
  index: TraversalIndex,
  source: string,
  target: string,
  options: TraversalOptions = {},
): TraversalResult<Connection> {
  // Target is required even at JavaScript call sites.
  if (typeof target !== "string")
    return {
      scope: "loaded-snapshot",
      visitedNodes: 0,
      inspectedEdges: 0,
      status: "missing-input",
      nodeIds: [target],
    };
  return search(
    index,
    source,
    target,
    options,
    false,
  ) as TraversalResult<Connection>;
}

/** All node records are treated as people; callers choose the loaded projection. */
export function twoHopNeighbors(
  index: TraversalIndex,
  source: string,
  mode: "exactly-two" | "within-two" = "exactly-two",
  options: TraversalOptions = {},
): TraversalResult<readonly Neighbor[]> {
  if (mode !== "exactly-two" && mode !== "within-two")
    return {
      scope: "loaded-snapshot",
      visitedNodes: 0,
      inspectedEdges: 0,
      status: "invalid-options",
    };
  const result = search(
    index,
    source,
    undefined,
    options,
    true,
  ) as TraversalResult<readonly Neighbor[]>;
  return result.status === "complete" && mode === "exactly-two"
    ? { ...result, value: result.value.filter((node) => node.distance === 2) }
    : result;
}
