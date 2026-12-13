import { type Direction, TraversalIndex } from "../analysis";
import type { Graph, GraphNode, PropertyValue } from "../model";

export type ComparisonStatus = "same" | "changed" | "a-only" | "b-only";
export type PropertyPresence =
  | { readonly kind: "missing" }
  | { readonly kind: "present"; readonly value: PropertyValue };
export interface PropertyComparison {
  readonly key: string;
  readonly status: ComparisonStatus;
  readonly a: PropertyPresence;
  readonly b: PropertyPresence;
}
export interface LabelComparison {
  readonly label: string;
  readonly status: Exclude<ComparisonStatus, "changed">;
  readonly a: boolean;
  readonly b: boolean;
}
export interface NeighborComparison {
  readonly nodeId: string;
  readonly aRelationshipIds: readonly string[];
  readonly bRelationshipIds: readonly string[];
}
export interface ComparisonOptions {
  readonly direction: Direction;
  /** Omit for all types; [] admits none. Names match exactly. */
  readonly relationshipTypes?: readonly string[];
}
export interface NodeComparison {
  readonly a: GraphNode;
  readonly b: GraphNode;
  readonly direction: Direction;
  readonly relationshipTypes: readonly string[] | undefined;
  readonly labels: readonly LabelComparison[];
  readonly properties: readonly PropertyComparison[];
  readonly neighbors: {
    readonly common: readonly NeighborComparison[];
    readonly aOnly: readonly NeighborComparison[];
    readonly bOnly: readonly NeighborComparison[];
    readonly aCount: number;
    readonly bCount: number;
    readonly aRelationshipCount: number;
    readonly bRelationshipCount: number;
  };
}
export type ComparisonResult = { readonly scope: "loaded-snapshot" } & (
  | { readonly status: "complete"; readonly value: NodeComparison }
  | { readonly status: "missing-input"; readonly nodeIds: readonly string[] }
  | { readonly status: "invalid-options" }
);

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const union = (a: Iterable<string>, b: Iterable<string>) =>
  [...new Set([...a, ...b])].sort(compare);

/** Structural equality of decoded values: object order is irrelevant, array order is not. */
function equal(a: PropertyValue, b: PropertyValue): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => equal(value, b[i]))
    );
  }
  const left = a as Readonly<Record<string, PropertyValue>>;
  const right = b as Readonly<Record<string, PropertyValue>>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && equal(left[key], right[key]),
    )
  );
}

/**
 * Compare a validated, merged loaded Graph, never database-wide absence or similarity.
 * IDs are opaque; captions and property agreement never establish node identity.
 * Builds one topology index, then scans only A/B adjacency (no scan per neighbor).
 * A self-loop contributes the selected node as one neighbor and its ID once per
 * side, including in `either`; parallel and reverse records keep separate IDs.
 * Counts cover all node kinds in the supplied projection, not just Person labels.
 * Missing selected nodes return no comparison; absent properties remain distinct
 * from explicit null. Inputs are never mutated. Rows and evidence use UTF-16 order.
 */
export function compareNodes(
  graph: Graph,
  aId: string,
  bId: string,
  options: ComparisonOptions,
): ComparisonResult {
  const scope = "loaded-snapshot" as const;
  if (
    !options ||
    !["incoming", "outgoing", "either"].includes(options.direction) ||
    (options.relationshipTypes !== undefined &&
      (!Array.isArray(options.relationshipTypes) ||
        !options.relationshipTypes.every((type) => typeof type === "string")))
  )
    return { scope, status: "invalid-options" };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const a = nodes.get(aId);
  const b = nodes.get(bId);
  if (!a || !b)
    return {
      scope,
      status: "missing-input",
      nodeIds: union(a ? [] : [aId], b ? [] : [bId]),
    };
  const aLabels = new Set(a.labels);
  const bLabels = new Set(b.labels);
  const labels = union(aLabels, bLabels).map(
    (label): LabelComparison => ({
      label,
      a: aLabels.has(label),
      b: bLabels.has(label),
      status: aLabels.has(label)
        ? bLabels.has(label)
          ? "same"
          : "a-only"
        : "b-only",
    }),
  );
  const presence = (node: GraphNode, key: string): PropertyPresence =>
    Object.hasOwn(node.properties, key)
      ? { kind: "present", value: node.properties[key] }
      : { kind: "missing" };
  const properties = union(
    Object.keys(a.properties),
    Object.keys(b.properties),
  ).map((key): PropertyComparison => {
    const left = presence(a, key);
    const right = presence(b, key);
    return {
      key,
      a: left,
      b: right,
      status:
        left.kind === "missing"
          ? "b-only"
          : right.kind === "missing"
            ? "a-only"
            : equal(left.value, right.value)
              ? "same"
              : "changed",
    };
  });
  const index = new TraversalIndex(graph);
  const types =
    options.relationshipTypes === undefined
      ? undefined
      : new Set(options.relationshipTypes);
  const neighbors = (id: string) => {
    const found = new Map<string, string[]>();
    for (const arc of index.arcs(id, options.direction)) {
      if (types && !types.has(arc.type)) continue;
      const ids = found.get(arc.nodeId);
      if (ids) ids.push(arc.relationshipId);
      else found.set(arc.nodeId, [arc.relationshipId]);
    }
    return found;
  };
  const left = neighbors(aId);
  const right = neighbors(bId);
  const common: NeighborComparison[] = [];
  const aOnly: NeighborComparison[] = [];
  const bOnly: NeighborComparison[] = [];
  let aRelationshipCount = 0;
  let bRelationshipCount = 0;
  for (const nodeId of union(left.keys(), right.keys())) {
    const aRelationshipIds = left.get(nodeId) ?? [];
    const bRelationshipIds = right.get(nodeId) ?? [];
    aRelationshipCount += aRelationshipIds.length;
    bRelationshipCount += bRelationshipIds.length;
    const row = { nodeId, aRelationshipIds, bRelationshipIds };
    (left.has(nodeId) ? (right.has(nodeId) ? common : aOnly) : bOnly).push(row);
  }
  return {
    scope,
    status: "complete",
    value: {
      a,
      b,
      direction: options.direction,
      relationshipTypes:
        types === undefined ? undefined : [...types].sort(compare),
      labels,
      properties,
      neighbors: {
        common,
        aOnly,
        bOnly,
        aCount: left.size,
        bCount: right.size,
        aRelationshipCount,
        bRelationshipCount,
      },
    },
  };
}
