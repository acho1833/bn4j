import type { GraphRelationship } from "../model";
import type {
  RelationshipGroup,
  RelationshipGroups,
} from "./relationship-groups";
import { type EdgePath, hitEdge } from "./scene";

export interface RelationshipPath extends EdgePath {
  readonly records: readonly GraphRelationship[];
  readonly caption: string;
  readonly canvasCaption: string;
  readonly counted: boolean;
}

export interface ResultScope {
  readonly filtered?: boolean;
  readonly partial?: boolean;
  readonly total?: number;
}

export function scopeCaption(scope?: ResultScope): string {
  return `${scope?.filtered === undefined ? "Filter scope unspecified." : scope.filtered ? "Filtered loaded view." : "Unfiltered loaded view."} ${scope?.partial === undefined ? "Completeness unspecified." : scope.partial ? "Partial results." : "Complete loaded result."} ${scope?.total === undefined ? "Database total unknown." : `Reported total: ${scope.total}.`}`;
}

export function groupCaption(group: RelationshipGroup): string {
  const [a, b] = group.endpoints.map((id) => JSON.stringify(id));
  const types = new Map<string, number>();
  for (const record of group.relationships)
    types.set(record.type, (types.get(record.type) ?? 0) + 1);
  return `${group.relationshipCount} loaded records · ${group.loopCount ? `${group.loopCount} self-loops` : `1 neighbor · ${a} → ${b}: ${group.forwardCount} · ${b} → ${a}: ${group.reverseCount}`} · ${[...types].map(([type, count]) => `${JSON.stringify(type)}: ${count}`).join(", ")}`;
}

/** Reuses snapshot grouping and sampled geometry. No regrouping on zoom/pan.
 * Hysteresis applies to screen-space central hit targets; shared endpoints are
 * deliberately node targets. Dense pairs stay counted instead of quadratic work.
 */
export function relationshipDetail(
  grouping: RelationshipGroups,
  paths: readonly EdgePath[],
  scale: number,
  previous: ReadonlySet<RelationshipGroup>,
): { paths: RelationshipPath[]; expanded: Set<RelationshipGroup> } {
  const byId = new Map(paths.map((path) => [path.id, path]));
  const expanded = new Set<RelationshipGroup>();
  const result: RelationshipPath[] = [];
  for (const group of grouping.groups) {
    const candidates = group.relationships.flatMap((record) => {
      const path = byId.get(record.id);
      return path ? [{ ...path, record }] : [];
    });
    if (!candidates.length) continue;
    const wasExpanded = previous.has(group);
    const threshold = wasExpanded ? 24 : 32;
    const enoughRoom = scale >= (wasExpanded ? 0.65 : 0.85);
    const separated =
      enoughRoom &&
      candidates.length <= 32 &&
      candidates.every((path, index) =>
        candidates
          .slice(index + 1)
          .every(
            (other) =>
              Math.hypot(
                path.label.x - other.label.x,
                path.label.y - other.label.y,
              ) *
                scale >=
                threshold &&
              hitEdge([other], path.label, threshold / scale) === undefined &&
              hitEdge([path], other.label, threshold / scale) === undefined,
          ),
      );
    if (candidates.length === 1 || separated) {
      expanded.add(group);
      for (const path of candidates)
        result.push({
          ...path,
          records: [path.record],
          counted: false,
          canvasCaption: `${path.record.type} · ${Object.hasOwn(path.record.properties, "since") ? `since ${JSON.stringify(path.record.properties.since)}` : "date unknown"}${path.record.source === path.record.target ? " · self-loop" : ""}`,
          caption: `${path.record.type} · ${JSON.stringify(path.record.source)} → ${JSON.stringify(path.record.target)}${path.record.source === path.record.target ? " · self-loop" : ""} · ${Object.hasOwn(path.record.properties, "since") ? `since ${JSON.stringify(path.record.properties.since)}` : "date unknown"}`,
        });
    } else {
      // Choose the same middle lane at every counted level; IDs remain opaque.
      const path = candidates[Math.floor(candidates.length / 2)];
      if (path)
        result.push({
          ...path,
          records: group.relationships,
          counted: true,
          caption: groupCaption(group),
          canvasCaption: `${group.relationshipCount} loaded records · ${group.loopCount ? `${group.loopCount} self-loops` : `1 neighbor\n${JSON.stringify(group.endpoints[0])} → ${JSON.stringify(group.endpoints[1])}: ${group.forwardCount} · ${JSON.stringify(group.endpoints[1])} → ${JSON.stringify(group.endpoints[0])}: ${group.reverseCount}`}`,
        });
    }
  }
  return { paths: result, expanded };
}
