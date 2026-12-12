import type { Graph } from "../model";
import { type ProjectionFilter, projectLoadedGraph } from "../model/projection";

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
