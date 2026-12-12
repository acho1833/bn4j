import {
  type Direction,
  rankSimilarNeighbors,
  type SimilarityMatch,
  type SupportingPath,
  shortestPath,
  TraversalIndex,
  twoHopNeighbors,
} from "../analysis";
import type { Graph } from "../model";

export interface ExplorationQuestion {
  source: string;
  target: string;
  kind: "exactly-two" | "within-two" | "connection" | "similar";
  direction: Direction;
  relationshipTypes?: readonly string[];
  exhaustive: boolean;
}
export interface ExplorationRow {
  nodeId: string;
  path?: SupportingPath;
  distance?: number;
  intermediaryCount?: number;
  similarity?: SimilarityMatch;
}
export interface ExplorationAnswer {
  status: string;
  rows: readonly ExplorationRow[];
  inspectedEdges: number;
  note: string;
}

/** UI adapter only; semantics and provenance remain owned by #21 and #22. */
export function explore(
  graph: Graph,
  question: ExplorationQuestion,
  isCancelled: () => boolean = () => false,
): ExplorationAnswer {
  const index = new TraversalIndex(graph);
  const options = {
    direction: question.direction,
    relationshipTypes: question.relationshipTypes,
    maxEdges: question.exhaustive ? Number.MAX_SAFE_INTEGER : 1_000_000,
    maxNodes: graph.nodes.length,
    maxDepth: graph.nodes.length,
    isCancelled,
  };
  if (question.kind === "similar") {
    const matches: SimilarityMatch[] = [];
    let inspectedEdges = 0;
    // Keep every candidate, including zero scores. API retains at most 1,000
    // matches per call, so partition candidates rather than silently losing any.
    const candidates = graph.nodes.filter(
      (node) => node.id !== question.source,
    );
    for (
      let start = 0;
      start < Math.max(1, candidates.length);
      start += 1_000
    ) {
      const result = rankSimilarNeighbors(
        index,
        question.source,
        candidates.slice(start, start + 1_000).map((node) => node.id),
        {
          ...options,
          maxEdges: options.maxEdges - inspectedEdges,
          topK: 1_000,
        },
      );
      inspectedEdges += result.inspectedEdges;
      if (result.status !== "complete")
        return {
          status: result.status,
          rows: [],
          inspectedEdges,
          note: "Search incomplete; no ranking asserted. Retry with the full search budget.",
        };
      matches.push(...result.matches);
    }
    matches.sort(
      (a, b) =>
        b.score - a.score ||
        (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0),
    );
    return {
      status: "complete",
      inspectedEdges,
      rows: matches.map((similarity) => ({
        nodeId: similarity.nodeId,
        similarity,
      })),
      note: "Jaccard = distinct shared neighbors / distinct union of neighbors. Empty union scores 0. Self-loops count as a neighbor; parallel edges do not add neighbors. Scores do not establish a relationship or property agreement.",
    };
  }
  if (question.kind === "connection") {
    const result = shortestPath(
      index,
      question.source,
      question.target,
      options,
    );
    if (result.status !== "complete")
      return {
        status: result.status,
        rows: [],
        inspectedEdges: result.inspectedEdges,
        note: "Search incomplete; absence of a connection is not established.",
      };
    return {
      status: "complete",
      inspectedEdges: result.inspectedEdges,
      rows:
        result.value.kind === "disconnected"
          ? []
          : [
              {
                nodeId: question.target,
                path: result.value.path,
                distance: result.value.distance,
              },
            ],
      note:
        result.value.kind === "disconnected"
          ? "Disconnected in the loaded snapshot with these filters only."
          : "One deterministic shortest path is shown; other equally short paths may exist.",
    };
  }
  const result = twoHopNeighbors(
    index,
    question.source,
    question.kind,
    options,
  );
  return {
    status: result.status,
    inspectedEdges: result.inspectedEdges,
    rows: result.status === "complete" ? result.value : [],
    note:
      result.status !== "complete"
        ? "Search incomplete; no absence asserted."
        : "Exactly two means shortest distance 2, excluding direct neighbors even if a two-edge walk exists. Within two includes shortest distance 1 and 2. All loaded node labels participate; ‘friends’ does not assert friendship.",
  };
}

/** Monotonic epochs invalidate answers after cancel, replacement or graph change. */
export class ExplorationEpoch {
  #value = 0;
  next() {
    return ++this.#value;
  }
  accepts(value: number) {
    return value === this.#value;
  }
}
