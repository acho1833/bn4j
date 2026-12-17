import type { Graph, GraphNode, GraphRelationship } from "./index";

export type ProjectionDirection = "outgoing" | "incoming" | "both";

export interface ProjectionFilter {
  readonly sourceId?: string;
  readonly direction?: ProjectionDirection;
  readonly relationshipType?: string;
}

/** Kind namespaces remain separate even when opaque IDs are equal. */
export type ProjectionSelection = {
  readonly kind: "node" | "relationship";
  readonly id: string;
};

export type ProjectedSelection =
  | { readonly state: "none" }
  | {
      readonly state: "missing";
      readonly selection: ProjectionSelection;
    }
  | {
      readonly state: "visible" | "filtered-out";
      readonly selection: ProjectionSelection;
      readonly entity: GraphNode | GraphRelationship;
    };

export interface ProjectionCounts {
  readonly nodes: number;
  readonly relationshipRecords: number;
  /** Original relationship targets, not undirected neighbors or table rows. */
  readonly distinctTargets: number;
}

/** A directed typed link retains every supporting record, including parallels. */
export interface ProjectedLink {
  readonly source: string;
  readonly target: string;
  readonly type: string;
  readonly records: readonly GraphRelationship[];
  readonly recordIds: readonly string[];
}

export interface LoadedProjection<Scope> {
  readonly basis: "loaded-snapshot";
  /** Caller metadata is passed through verbatim; no completeness is inferred. */
  readonly scope: Scope;
  readonly nodes: readonly GraphNode[];
  readonly relationships: readonly GraphRelationship[];
  readonly links: readonly ProjectedLink[];
  readonly representedRecordIds: readonly string[];
  readonly distinctTargetIds: readonly string[];
  readonly counts: {
    readonly loaded: ProjectionCounts;
    readonly visible: ProjectionCounts;
  };
  readonly sourceState: "none" | "loaded" | "missing";
  readonly selection: ProjectedSelection;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: { readonly id: string }, b: { readonly id: string }) =>
  compare(a.id, b.id);

/**
 * Pure local view of an already validated decodeGraph/mergeGraph snapshot.
 * Usage: projectLoadedGraph({ graph, scope: queryMetadata }, filters, selection).
 * Source means the focus node: outgoing matches source, incoming matches target,
 * both matches either once (including loops). Direction without source is inert.
 * Type and IDs match exactly, including empty strings. Without source/type filters,
 * isolated nodes remain visible; type-only filters retain matching endpoints.
 * A loaded focus is retained
 * even with zero matches; a missing focus yields an empty view. Clearing filters
 * restores entities and a retained filtered-out selection without editing either.
 * Targets always mean original directed targets, including the focus on incoming
 * records and loops. Counts describe loaded data only, never database totals.
 *
 * O(N + R) scans/storage apart from deterministic UTF-16 sorting:
 * O(N log N + R log R). IDs/types contribute their string comparison/key costs.
 * Links sort by (source, target, type); records and entity arrays sort by ID.
 * Input entities and scope retain reference identity; only owned containers are
 * frozen. Validation, I/O, fetching and completeness decisions belong upstream.
 * Optional record membership restricts visible relationships only; loaded totals,
 * canonical selection resolution and source/isolated-node behavior stay intact.
 */
export function projectLoadedGraph<Scope>(
  snapshot: { readonly graph: Graph; readonly scope: Scope },
  filter: ProjectionFilter = {},
  selection?: ProjectionSelection,
  recordIds?: ReadonlySet<string>,
): LoadedProjection<Scope> {
  const { graph, scope } = snapshot;
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const hasSource = filter.sourceId !== undefined;
  const sourceState =
    filter.sourceId === undefined
      ? "none"
      : nodesById.has(filter.sourceId)
        ? "loaded"
        : "missing";
  const direction = filter.direction ?? "outgoing";
  const visibleNodeIds = new Set<string>();
  if (!hasSource && filter.relationshipType === undefined) {
    for (const node of graph.nodes) visibleNodeIds.add(node.id);
  } else if (sourceState === "loaded" && filter.sourceId !== undefined) {
    visibleNodeIds.add(filter.sourceId);
  }

  const relationships: GraphRelationship[] = [];
  const loadedTargets = new Set<string>();
  const visibleTargets = new Set<string>();
  let selectedEntity: GraphNode | GraphRelationship | undefined =
    selection?.kind === "node" ? nodesById.get(selection.id) : undefined;
  for (const record of graph.relationships) {
    loadedTargets.add(record.target);
    if (selection?.kind === "relationship" && selection.id === record.id) {
      selectedEntity = record;
    }
    if (sourceState === "missing") continue;
    if (recordIds !== undefined && !recordIds.has(record.id)) continue;
    if (
      filter.relationshipType !== undefined &&
      record.type !== filter.relationshipType
    )
      continue;
    if (
      hasSource &&
      !(
        (direction !== "incoming" && record.source === filter.sourceId) ||
        (direction !== "outgoing" && record.target === filter.sourceId)
      )
    )
      continue;
    relationships.push(record);
    visibleNodeIds.add(record.source);
    visibleNodeIds.add(record.target);
    visibleTargets.add(record.target);
  }
  relationships.sort(byId);
  const nodes = graph.nodes
    .filter((node) => visibleNodeIds.has(node.id))
    .sort(byId);
  const grouped = new Map<string, GraphRelationship[]>();
  for (const record of relationships) {
    const key = JSON.stringify([record.source, record.target, record.type]);
    const records = grouped.get(key);
    if (records) records.push(record);
    else grouped.set(key, [record]);
  }
  const links = [...grouped.values()]
    .map((records) =>
      Object.freeze({
        source: records[0].source,
        target: records[0].target,
        type: records[0].type,
        records: Object.freeze(records),
        recordIds: Object.freeze(records.map((record) => record.id)),
      }),
    )
    .sort(
      (a, b) =>
        compare(a.source, b.source) ||
        compare(a.target, b.target) ||
        compare(a.type, b.type),
    );
  const selectionVisible =
    selection?.kind === "node"
      ? visibleNodeIds.has(selection.id)
      : relationships.some((record) => record.id === selection?.id);
  const projectedSelection: ProjectedSelection = !selection
    ? Object.freeze({ state: "none" })
    : !selectedEntity
      ? Object.freeze({ state: "missing", selection })
      : Object.freeze({
          state: selectionVisible ? "visible" : "filtered-out",
          selection,
          entity: selectedEntity,
        });
  return Object.freeze({
    basis: "loaded-snapshot",
    scope,
    nodes: Object.freeze(nodes),
    relationships: Object.freeze(relationships),
    links: Object.freeze(links),
    representedRecordIds: Object.freeze(
      relationships.map((record) => record.id),
    ),
    distinctTargetIds: Object.freeze([...visibleTargets].sort(compare)),
    counts: Object.freeze({
      loaded: Object.freeze({
        nodes: graph.nodes.length,
        relationshipRecords: graph.relationships.length,
        distinctTargets: loadedTargets.size,
      }),
      visible: Object.freeze({
        nodes: nodes.length,
        relationshipRecords: relationships.length,
        distinctTargets: visibleTargets.size,
      }),
    }),
    sourceState,
    selection: projectedSelection,
  });
}
