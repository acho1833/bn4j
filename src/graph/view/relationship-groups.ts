import type { GraphRelationship } from "../model";

export interface RelationshipGroup {
  /** Exact endpoint IDs in UTF-16 order; equal endpoints denote a loop. */
  readonly endpoints: readonly [string, string];
  /** Original objects, in input order, regardless of type or direction. */
  readonly relationships: readonly GraphRelationship[];
  readonly relationshipCount: number;
  /** First endpoint to second, excluding loops. */
  readonly forwardCount: number;
  readonly reverseCount: number;
  readonly loopCount: number;
}

export interface RelationshipLocation {
  readonly group: RelationshipGroup;
  /** Zero-based input order within this pair; preserves existing curve lanes. */
  readonly ordinal: number;
}

export interface RelationshipCounts {
  /** Incident relationships; a loop contributes once. */
  readonly relationshipCount: number;
  /** Directional counts include each loop once in each direction. */
  readonly incomingCount: number;
  readonly outgoingCount: number;
  readonly loopCount: number;
  /** Distinct adjacent IDs, including self when a loop exists. */
  readonly neighborCount: number;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type BuildingGroup = Mutable<RelationshipGroup> & {
  relationships: GraphRelationship[];
};

/**
 * Pure loaded-snapshot projection of validated merged-model relationships (unique
 * IDs). O(R) construction/storage, expected O(1) pair/ID/count lookup with Maps.
 * No payload copies, validation, sorting of records, or visual zoom policy.
 * Build at the integration boundary only when the immutable relationships array
 * changes; reuse across selection, pan and zoom. Old indexes retain their snapshot.
 */
export class RelationshipGroups {
  readonly groups: readonly RelationshipGroup[];
  readonly #pairs = new Map<string, Map<string, RelationshipGroup>>();
  readonly #locations = new Map<string, RelationshipLocation>();
  readonly #counts = new Map<string, RelationshipCounts>();

  constructor(relationships: readonly GraphRelationship[]) {
    const groups: BuildingGroup[] = [];
    const counts = new Map<
      string,
      Mutable<RelationshipCounts> & { neighbors: Set<string> }
    >();
    const incident = (id: string, neighbor: string) => {
      let row = counts.get(id);
      if (!row) {
        row = {
          relationshipCount: 0,
          incomingCount: 0,
          outgoingCount: 0,
          loopCount: 0,
          neighborCount: 0,
          neighbors: new Set(),
        };
        counts.set(id, row);
      }
      row.relationshipCount++;
      row.neighbors.add(neighbor);
      return row;
    };
    for (const edge of relationships) {
      const [a, b] =
        edge.source < edge.target
          ? [edge.source, edge.target]
          : [edge.target, edge.source];
      let pairs = this.#pairs.get(a);
      if (!pairs) {
        pairs = new Map();
        this.#pairs.set(a, pairs);
      }
      let group = pairs.get(b) as BuildingGroup | undefined;
      if (!group) {
        group = {
          endpoints: Object.freeze([a, b]),
          relationships: [],
          relationshipCount: 0,
          forwardCount: 0,
          reverseCount: 0,
          loopCount: 0,
        };
        pairs.set(b, group);
        groups.push(group);
      }
      this.#locations.set(
        edge.id,
        Object.freeze({ group, ordinal: group.relationships.length }),
      );
      group.relationships.push(edge);
      group.relationshipCount++;
      if (a === b) group.loopCount++;
      else if (edge.source === a) group.forwardCount++;
      else group.reverseCount++;

      const source = incident(edge.source, edge.target);
      source.outgoingCount++;
      if (a === b) {
        source.incomingCount++;
        source.loopCount++;
      } else {
        incident(edge.target, edge.source).incomingCount++;
      }
    }
    for (const group of groups) {
      Object.freeze(group.relationships);
      Object.freeze(group);
    }
    this.groups = Object.freeze(groups);
    for (const [id, { neighbors, ...row }] of counts) {
      this.#counts.set(
        id,
        Object.freeze({ ...row, neighborCount: neighbors.size }),
      );
    }
    Object.freeze(this);
  }

  pair(a: string, b: string): RelationshipGroup | undefined {
    return a < b ? this.#pairs.get(a)?.get(b) : this.#pairs.get(b)?.get(a);
  }

  relationship(id: string): RelationshipLocation | undefined {
    return this.#locations.get(id);
  }

  /** Undefined for IDs with no loaded incident relationship, including isolates. */
  counts(id: string): RelationshipCounts | undefined {
    return this.#counts.get(id);
  }
}
