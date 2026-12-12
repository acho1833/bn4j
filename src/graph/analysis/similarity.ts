import type { Direction, TraversalIndex } from ".";

export interface SimilarityOptions {
  readonly direction: Direction;
  /** Exact types; [] admits no edges. Omit to admit all types. */
  readonly relationshipTypes?: readonly string[];
  readonly topK?: number;
  /** Counts raw candidate entries, including duplicates and source. */
  readonly maxCandidates?: number;
  /** Counts all scanned adjacency records, including filtered/parallel edges. */
  readonly maxEdges?: number;
  readonly isCancelled?: () => boolean;
}
export interface SharedNeighbor {
  readonly nodeId: string;
  readonly sourceRelationshipIds: readonly string[];
  readonly candidateRelationshipIds: readonly string[];
}
export interface SimilarityMatch {
  readonly nodeId: string;
  readonly score: number;
  readonly intersectionCount: number;
  readonly unionCount: number;
  readonly candidateNeighborCount: number;
  readonly sharedNeighbors: readonly SharedNeighbor[];
}
interface Evidence {
  readonly scope: "loaded-snapshot";
  readonly inspectedEdges: number;
  readonly evaluatedCandidates: number;
}
export type SimilarityResult = Evidence &
  (
    | {
        readonly status: "complete";
        readonly direction: Direction;
        readonly relationshipTypes: readonly string[] | undefined;
        readonly sourceNeighborCount: number;
        readonly zeroUnionScore: 0;
        readonly zeroOverlapCandidates: number;
        readonly omittedCandidates: number;
        readonly truncated: boolean;
        readonly matches: readonly SimilarityMatch[];
      }
    | { readonly status: "missing-input"; readonly nodeIds: readonly unknown[] }
    | {
        readonly status:
          | "invalid-options"
          | "cancelled"
          | "candidate-limit"
          | "edge-limit";
      }
  );
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareMatch = (a: SimilarityMatch, b: SimilarityMatch) =>
  b.score - a.score || compareId(a.nodeId, b.nodeId);
const budget = (value: number | undefined) =>
  value === undefined || (Number.isSafeInteger(value) && value >= 0);

/** One selected source against an explicit loaded candidate pool, never all pairs. */
export function rankSimilarNeighbors(
  index: TraversalIndex,
  source: string,
  candidateIds: readonly string[],
  options: SimilarityOptions,
): SimilarityResult {
  let inspectedEdges = 0;
  let evaluatedCandidates = 0;
  const evidence = (): Evidence => ({
    scope: "loaded-snapshot",
    inspectedEdges,
    evaluatedCandidates,
  });
  if (
    !options ||
    !["incoming", "outgoing", "either"].includes(options.direction) ||
    !Array.isArray(candidateIds) ||
    !budget(options.maxEdges) ||
    !budget(options.maxCandidates) ||
    !budget(options.topK) ||
    !Number.isSafeInteger(options.topK ?? 10) ||
    (options.topK ?? 10) < 1 ||
    (options.topK ?? 10) > 1_000 ||
    (options.isCancelled !== undefined &&
      typeof options.isCancelled !== "function") ||
    (options.relationshipTypes !== undefined &&
      (!Array.isArray(options.relationshipTypes) ||
        !options.relationshipTypes.every((type) => typeof type === "string")))
  )
    return { ...evidence(), status: "invalid-options" };
  if (options.isCancelled?.()) return { ...evidence(), status: "cancelled" };
  if (candidateIds.length > (options.maxCandidates ?? 100_000))
    return { ...evidence(), status: "candidate-limit" };
  const candidates = new Set<string>();
  for (const id of [source, ...candidateIds]) {
    if (options.isCancelled?.()) return { ...evidence(), status: "cancelled" };
    if (typeof id !== "string" || !index.has(id))
      return { ...evidence(), status: "missing-input", nodeIds: [id] };
    if (id !== source) candidates.add(id);
  }
  const types =
    options.relationshipTypes === undefined
      ? undefined
      : new Set(options.relationshipTypes);
  let stopped: "cancelled" | "edge-limit" | undefined;
  const neighbors = (id: string): Map<string, string[]> => {
    const found = new Map<string, string[]>();
    for (const arc of index.arcs(id, options.direction)) {
      if (options.isCancelled?.()) {
        stopped = "cancelled";
        break;
      }
      if (inspectedEdges >= (options.maxEdges ?? 1_000_000)) {
        stopped = "edge-limit";
        break;
      }
      inspectedEdges++;
      if (types && !types.has(arc.type)) continue;
      const ids = found.get(arc.nodeId);
      if (ids) ids.push(arc.relationshipId);
      else found.set(arc.nodeId, [arc.relationshipId]);
    }
    return found;
  };
  const sourceNeighbors = neighbors(source);
  if (stopped) return { ...evidence(), status: stopped };
  const matches: SimilarityMatch[] = [];
  let zeroOverlapCandidates = 0;
  for (const nodeId of candidates) {
    if (options.isCancelled?.()) return { ...evidence(), status: "cancelled" };
    const candidate = neighbors(nodeId);
    if (stopped) return { ...evidence(), status: stopped };
    const sharedNeighbors: SharedNeighbor[] = [];
    // Index order already sorts IDs. Probe source once per candidate neighbor,
    // rather than scanning every source neighbor for every candidate.
    for (const [id, ids] of candidate) {
      if (options.isCancelled?.())
        return { ...evidence(), status: "cancelled" };
      const sourceIds = sourceNeighbors.get(id);
      if (sourceIds)
        sharedNeighbors.push({
          nodeId: id,
          sourceRelationshipIds: sourceIds,
          candidateRelationshipIds: ids,
        });
    }
    const intersectionCount = sharedNeighbors.length;
    const unionCount =
      sourceNeighbors.size + candidate.size - intersectionCount;
    if (!intersectionCount) zeroOverlapCandidates++;
    evaluatedCandidates++;
    const match: SimilarityMatch = {
      nodeId,
      score: unionCount === 0 ? 0 : intersectionCount / unionCount,
      intersectionCount,
      unionCount,
      candidateNeighborCount: candidate.size,
      sharedNeighbors,
    };
    // Binary insertion retains only K rows; discarded candidates release evidence.
    let low = 0;
    let high = matches.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compareMatch(match, matches[mid]) < 0) high = mid;
      else low = mid + 1;
    }
    if (low < (options.topK ?? 10)) {
      matches.splice(low, 0, match);
      if (matches.length > (options.topK ?? 10)) matches.pop();
    }
  }
  const omittedCandidates = evaluatedCandidates - matches.length;
  return {
    ...evidence(),
    status: "complete",
    direction: options.direction,
    relationshipTypes:
      types === undefined ? undefined : [...types].sort(compareId),
    sourceNeighborCount: sourceNeighbors.size,
    zeroUnionScore: 0,
    zeroOverlapCandidates,
    omittedCandidates,
    truncated: omittedCandidates > 0,
    matches,
  };
}
