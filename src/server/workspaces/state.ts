import { Buffer } from "node:buffer";
import { Data, Schema } from "effect";
import { GraphSchema } from "../../graph/model";

export const LIMITS = Object.freeze({
  workspaces: 32,
  bytes: 2 * 1024 * 1024,
  nodes: 10_000,
  relationships: 20_000,
  depth: 32,
  values: 200_000,
  databaseBytes: 64 * 1024 * 1024,
});
export class WorkspaceFailure extends Data.TaggedError("WorkspaceFailure")<{
  readonly kind:
    | "validation"
    | "limit"
    | "version"
    | "conflict"
    | "missing"
    | "storage"
    | "closed"
    | "configuration";
}> {}
const text = (max: number) =>
  Schema.String.check(
    Schema.makeFilter<string>((s) => s.length > 0 && s.length <= max),
  );
const coordinate = Schema.Finite;
const Point = Schema.Struct({ x: coordinate, y: coordinate });
export const Name = text(200);
export const Id = text(1024);
const Ids = Schema.Array(Id);
const Scope = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("graphPage"), limit: Schema.Int }),
  Schema.Struct({
    operation: Schema.Literal("neighborhood"),
    nodeId: Id,
    direction: Schema.Literals(["incoming", "outgoing", "both"]),
    relationshipType: Schema.NullOr(text(256)),
    limit: Schema.Int,
  }),
]);
export const StateSchema = Schema.Struct({
  version: Schema.Literal(1),
  // Local device clock at explicit save; absent on legacy v1 records.
  savedAt: Schema.optional(
    Schema.Number.check(
      Schema.makeFilter<number>(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000,
      ),
    ),
  ),
  sourceMode: Schema.Literals(["synthetic", "user-snapshot", "empty"]),
  exploreProjection: Schema.optional(
    Schema.Struct({
      sourceId: Schema.optional(Id),
      direction: Schema.optional(
        Schema.Literals(["incoming", "outgoing", "both"]),
      ),
      relationshipType: Schema.optional(text(256)),
    }),
  ),
  filters: Schema.Struct({
    nodeLabels: Schema.Array(text(256)),
    relationshipTypes: Schema.Array(text(256)),
    hiddenNodeIds: Ids,
    hiddenRelationshipIds: Ids,
  }),
  lastSuccessfulRead: Schema.NullOr(Scope),
  camera: Schema.Struct({
    ...Point.fields,
    zoom: Schema.Finite.check(
      Schema.makeFilter<number>((n) => n > 0 && n <= 1000),
    ),
  }),
  pins: Ids,
  positions: Schema.Array(Schema.Struct({ id: Id, ...Point.fields })),
  selection: Schema.NullOr(
    Schema.Struct({ kind: Schema.Literals(["node", "relationship"]), id: Id }),
  ),
  snapshot: Schema.NullOr(GraphSchema),
});
export type WorkspaceState = typeof StateSchema.Type;
export const emptyState: WorkspaceState = {
  version: 1,
  sourceMode: "empty",
  filters: {
    nodeLabels: [],
    relationshipTypes: [],
    hiddenNodeIds: [],
    hiddenRelationshipIds: [],
  },
  lastSuccessfulRead: null,
  camera: { x: 0, y: 0, zoom: 1 },
  pins: [],
  positions: [],
  selection: null,
  snapshot: null,
};
export function decode<T>(schema: Schema.Codec<T, unknown>, input: unknown): T {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(
      input,
    );
  } catch {
    throw new WorkspaceFailure({ kind: "validation" });
  }
}

// Inspect before JSON encoding: never invoke accessors/toJSON or coerce driver values.
export function boundedJson(input: unknown): string {
  let count = 0;
  const ancestors = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++count > LIMITS.values || depth > LIMITS.depth)
      throw new WorkspaceFailure({ kind: "limit" });
    if (
      value === null ||
      typeof value === "boolean" ||
      typeof value === "string"
    )
      return;
    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    )
      return;
    if (typeof value !== "object" || value === null || ancestors.has(value))
      throw new WorkspaceFailure({ kind: "validation" });
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
      throw new WorkspaceFailure({ kind: "validation" });
    ancestors.add(value);
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" ||
        !descriptor ||
        !descriptor.enumerable ||
        !("value" in descriptor)
      )
        throw new WorkspaceFailure({ kind: "validation" });
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(value);
  }
  visit(input, 0);
  const json = JSON.stringify(input);
  if (Buffer.byteLength(json) > LIMITS.bytes)
    throw new WorkspaceFailure({ kind: "limit" });
  return json;
}
function unique(ids: readonly string[]): Set<string> {
  const set = new Set(ids);
  if (set.size !== ids.length)
    throw new WorkspaceFailure({ kind: "validation" });
  return set;
}
export function validateState(input: unknown): WorkspaceState {
  const json = boundedJson(input);
  const plain = JSON.parse(json);
  if (
    plain &&
    typeof plain === "object" &&
    "version" in plain &&
    plain.version !== 1
  )
    throw new WorkspaceFailure({ kind: "version" });
  const state = decode(StateSchema, plain);
  if (
    state.lastSuccessfulRead &&
    (state.lastSuccessfulRead.limit < 1 || state.lastSuccessfulRead.limit > 500)
  )
    throw new WorkspaceFailure({ kind: "validation" });
  const graph = state.snapshot;
  if (
    graph &&
    (graph.nodes.length > LIMITS.nodes ||
      graph.relationships.length > LIMITS.relationships)
  )
    throw new WorkspaceFailure({ kind: "limit" });
  if (state.sourceMode === "empty" && graph !== null)
    throw new WorkspaceFailure({ kind: "validation" });
  const nodes = unique(graph?.nodes.map((n) => decode(Id, n.id)) ?? []);
  const edges = unique(graph?.relationships.map((r) => decode(Id, r.id)) ?? []);
  const projection = state.exploreProjection;
  if (
    projection &&
    (state.sourceMode !== "synthetic" ||
      !graph ||
      state.lastSuccessfulRead !== null ||
      Object.values(state.filters).some((values) => values.length > 0) ||
      (projection.sourceId !== undefined && !nodes.has(projection.sourceId)) ||
      (projection.relationshipType !== undefined &&
        !graph.relationships.some(
          (r) => r.type === projection.relationshipType,
        )))
  )
    throw new WorkspaceFailure({ kind: "validation" });
  for (const r of graph?.relationships ?? [])
    if (!nodes.has(r.source) || !nodes.has(r.target))
      throw new WorkspaceFailure({ kind: "validation" });
  for (const id of [
    ...unique(state.pins),
    ...unique(state.positions.map((p) => p.id)),
  ])
    if (!nodes.has(id)) throw new WorkspaceFailure({ kind: "validation" });
  if (
    state.selection &&
    !(state.selection.kind === "node" ? nodes : edges).has(state.selection.id)
  )
    throw new WorkspaceFailure({ kind: "validation" });
  return state;
}
