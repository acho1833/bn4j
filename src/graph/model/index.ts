import { Data, Effect, Schema } from "effect";

/** Plain decoded values; encode integers outside JS's safe range as strings. */
export type PropertyValue =
  | null
  | boolean
  | number
  | string
  | readonly PropertyValue[]
  | { readonly [key: string]: PropertyValue };

export const PropertyValueSchema: Schema.Codec<PropertyValue> = Schema.suspend(
  () =>
    Schema.Union([
      Schema.Null,
      Schema.Boolean,
      Schema.String,
      Schema.Finite.check(
        Schema.makeFilter<number>(
          (n) => !Number.isInteger(n) || Number.isSafeInteger(n),
        ),
      ),
      Schema.Array(PropertyValueSchema),
      Schema.Record(Schema.String, PropertyValueSchema),
    ]),
);

export const NodeSchema = Schema.Struct({
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  properties: Schema.Record(Schema.String, PropertyValueSchema),
});

export const RelationshipSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  source: Schema.String,
  target: Schema.String,
  properties: Schema.Record(Schema.String, PropertyValueSchema),
});

/** Endpoint references may resolve against either this batch or previous graph. */
export const GraphSchema = Schema.Struct({
  nodes: Schema.Array(NodeSchema),
  relationships: Schema.Array(RelationshipSchema),
});

export type GraphNode = typeof NodeSchema.Type;
export type GraphRelationship = typeof RelationshipSchema.Type;
export type Graph = typeof GraphSchema.Type;
export type QueryGraph = Graph;

export class InvalidGraphInput extends Data.TaggedError("InvalidGraphInput")<{
  readonly cause: Schema.SchemaError;
}> {}

export class ConflictingDuplicate extends Data.TaggedError(
  "ConflictingDuplicate",
)<{
  readonly kind: "node" | "relationship";
  readonly id: string;
  readonly field: string;
}> {}

export class MissingEndpoint extends Data.TaggedError("MissingEndpoint")<{
  readonly relationshipId: string;
  readonly endpoint: "source" | "target";
  readonly nodeId: string;
}> {}

export type GraphError =
  | InvalidGraphInput
  | ConflictingDuplicate
  | MissingEndpoint;

export const emptyGraph: Graph = Object.freeze({
  nodes: Object.freeze([]),
  relationships: Object.freeze([]),
});

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Record decoders accept class instances as records. Guard the original values
// before decoding so Dates, driver objects and cycles cannot become empty data.
function isPlainDecoded(
  value: unknown,
  ancestors = new Set<object>(),
): boolean {
  if (value === null) return true;
  if (typeof value !== "object") {
    return ["string", "boolean", "number"].includes(typeof value);
  }
  if (ancestors.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  )
    return false;
  ancestors.add(value);
  const valid = Object.values(value).every((item) =>
    isPlainDecoded(item, ancestors),
  );
  ancestors.delete(value);
  return valid;
}

const PlainDecodedSchema = Schema.Unknown.check(
  Schema.makeFilter((value) => isPlainDecoded(value)),
);

/** Copy, sort and freeze nested values without coercing strings or property keys. */
function canonical(value: PropertyValue): PropertyValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(canonical));
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => compare(a, b))
        .map(([key, item]) => [key, canonical(item)]),
    ),
  );
}

function mergeProperties(
  kind: "node" | "relationship",
  id: string,
  left: GraphNode["properties"],
  right: GraphNode["properties"],
) {
  return Effect.gen(function* () {
    for (const key of Object.keys(right).sort(compare)) {
      if (
        Object.hasOwn(left, key) &&
        JSON.stringify(canonical(left[key])) !==
          JSON.stringify(canonical(right[key]))
      ) {
        return yield* Effect.fail(
          new ConflictingDuplicate({ kind, id, field: `properties.${key}` }),
        );
      }
    }
    return canonical({ ...left, ...right }) as GraphNode["properties"];
  });
}

/**
 * Validate both boundaries, then merge by (kind, opaque ID). Labels and disjoint
 * properties accumulate; incompatible values or relationship topology fail.
 * Output is deeply frozen and sorted by UTF-16 ID order. Inputs stay untouched.
 * No coercion, driver values, partial success or implicit endpoint creation.
 */
export function mergeGraph(
  previous: unknown,
  incoming: unknown,
): Effect.Effect<Graph, GraphError> {
  return Effect.gen(function* () {
    const checkPlain = Schema.decodeUnknownEffect(PlainDecodedSchema);
    for (const input of [previous, incoming]) {
      yield* checkPlain(input).pipe(
        Effect.mapError((cause) => new InvalidGraphInput({ cause })),
      );
    }
    const decode = Schema.decodeUnknownEffect(GraphSchema, {
      onExcessProperty: "error",
    });
    const left = yield* decode(previous).pipe(
      Effect.mapError((cause) => new InvalidGraphInput({ cause })),
    );
    const right = yield* decode(incoming).pipe(
      Effect.mapError((cause) => new InvalidGraphInput({ cause })),
    );
    const nodes = new Map<string, GraphNode>();
    const relationships = new Map<string, GraphRelationship>();
    for (const node of [...left.nodes, ...right.nodes]) {
      const existing = nodes.get(node.id);
      const properties = yield* mergeProperties(
        "node",
        node.id,
        existing?.properties ?? {},
        node.properties,
      );
      nodes.set(
        node.id,
        Object.freeze({
          id: node.id,
          labels: Object.freeze(
            [...new Set([...(existing?.labels ?? []), ...node.labels])].sort(
              compare,
            ),
          ),
          properties,
        }),
      );
    }
    for (const relationship of [
      ...left.relationships,
      ...right.relationships,
    ]) {
      const existing = relationships.get(relationship.id);
      for (const field of ["source", "target", "type"] as const) {
        if (existing && existing[field] !== relationship[field]) {
          return yield* Effect.fail(
            new ConflictingDuplicate({
              kind: "relationship",
              id: relationship.id,
              field,
            }),
          );
        }
      }
      const properties = yield* mergeProperties(
        "relationship",
        relationship.id,
        existing?.properties ?? {},
        relationship.properties,
      );
      relationships.set(
        relationship.id,
        Object.freeze({ ...relationship, properties }),
      );
    }
    const sortedRelationships = [...relationships.values()].sort((a, b) =>
      compare(a.id, b.id),
    );
    for (const relationship of sortedRelationships) {
      for (const endpoint of ["source", "target"] as const) {
        if (!nodes.has(relationship[endpoint])) {
          return yield* Effect.fail(
            new MissingEndpoint({
              relationshipId: relationship.id,
              endpoint,
              nodeId: relationship[endpoint],
            }),
          );
        }
      }
    }
    return Object.freeze({
      nodes: Object.freeze(
        [...nodes.values()].sort((a, b) => compare(a.id, b.id)),
      ),
      relationships: Object.freeze(sortedRelationships),
    });
  });
}

export function decodeGraph(input: unknown): Effect.Effect<Graph, GraphError> {
  return mergeGraph(emptyGraph, input);
}
