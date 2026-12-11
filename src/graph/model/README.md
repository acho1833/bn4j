# Query graph model

Import from `src/graph/model/index.ts`. No driver, renderer or database services are required.

`decodeGraph(input: unknown)` and `mergeGraph(previous: unknown, incoming: unknown)` return `Effect<Graph, GraphError>`. A query batch has `nodes` and `relationships` arrays; see `fixture.ts` for a representative `QueryGraph`. Every record requires its properties object, even when empty. Relationships carry `source` and `target` node IDs and a `type` string. IDs are opaque strings, including empty strings, with separate node and relationship namespaces.

Merging combines labels and disjoint property keys. Repeated property values must agree structurally, including array order; objects compare independently of key order. Nested property objects are whole values, not partial patches. Conflicting values or relationship topology return `ConflictingDuplicate` with kind, ID and field. A relationship endpoint must exist in the combined graph or `MissingEndpoint` identifies it. An incoming expansion may reference existing nodes without repeating them.

Inputs pass Effect Schema validation. Unknown record fields, non-plain objects, cycles, undefined, bigint, non-finite numbers and unsafe integer numbers return `InvalidGraphInput`, retaining the Schema error. Represent integers beyond JavaScript's safe range as strings; these are never parsed or rounded. Values support null, booleans, strings, finite numbers, arrays and plain objects.

Successful output is deeply copied and frozen. Entity IDs, labels and property keys use deterministic UTF-16 ordering. Compatible merges are idempotent and independent of input order, preserving direction, parallel edges and self-loops. Inputs remain unchanged, including after errors. No partial graph is returned on failure. Conflicting batches have no winner; the first detected conflict is reported.

Public integration types: `PropertyValue`, `GraphNode`, `GraphRelationship`, `Graph`, `QueryGraph`, `GraphError`. Public schemas: `PropertyValueSchema`, `NodeSchema`, `RelationshipSchema`, `GraphSchema`. Use `decodeGraph` or `mergeGraph` for the complete validation contract, including plain-object checks and endpoint integrity; structural schemas alone do not enforce graph integrity.
