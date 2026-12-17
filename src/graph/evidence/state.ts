import type { Graph } from "../model";
import type { ProjectionSelection } from "../model/projection";
import { type ProjectionFilter, projectLoadedGraph } from "../model/projection";
import {
  buildTimeModel,
  type Granularity,
  type TimeRange,
} from "../time/model";

export type EvidenceMetric = "records" | "targets" | "loops";

/** One row per exact loaded relationship identity, never per query-result row. */
export function evidenceRows(
  records: Graph["relationships"],
  metric: EvidenceMetric,
) {
  return metric === "loops"
    ? records.filter((record) => record.source === record.target)
    : records;
}

export function loadedEvidence(
  graph: Graph,
  scope: string,
  filter: ProjectionFilter,
  selection?: { kind: "node" | "relationship"; id: string },
) {
  return projectLoadedGraph({ graph, scope }, filter, selection);
}

/** One current-snapshot boundary for event-time evidence consumers. Membership
 * comes from rangeResults, never bucket-compatible matching. No IDs survive a
 * call: replacing the graph or clearing the range derives a fresh projection.
 * Invalid ranges return no projection, so callers cannot consume stale results.
 */
export function loadedTimeEvidence<Scope>(
  graph: Graph,
  scope: Scope,
  filter: ProjectionFilter,
  options: {
    readonly field: string;
    readonly granularity: Granularity;
    readonly range?: TimeRange | null;
  },
  selection?: ProjectionSelection,
) {
  const time = buildTimeModel(graph, { ...options, filter });
  if (time.kind === "invalid-range") return time;
  return Object.freeze({
    kind: "ready" as const,
    time,
    projection: projectLoadedGraph(
      { graph, scope },
      filter,
      selection,
      new Set(time.rangeResults.recordIds),
    ),
  });
}
