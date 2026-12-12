import { Buffer } from "node:buffer";
import { Schema } from "effect";

export const MAX_LIMIT = 500;
const boundedString = (max: number) =>
  Schema.String.check(
    Schema.makeFilter<string>(
      (s) =>
        s.length > 0 &&
        s.length <= max &&
        [...s].every((c) => c.charCodeAt(0) >= 32),
    ),
  );
export const PageSize = Schema.Number.check(
  Schema.makeFilter<number>(
    (n) => Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT,
  ),
);
export const InitialInput = Schema.Struct({ limit: PageSize });
export const NeighborhoodInput = Schema.Struct({
  nodeId: boundedString(1024),
  direction: Schema.Literals(["incoming", "outgoing", "both"]),
  relationshipType: Schema.NullOr(boundedString(256)),
  limit: PageSize,
  cursor: Schema.NullOr(boundedString(16384)),
});
export type Neighborhood = typeof NeighborhoodInput.Type;
const Cursor = Schema.Struct({
  version: Schema.Literal(1),
  nodeId: boundedString(1024),
  direction: NeighborhoodInput.fields.direction,
  relationshipType: NeighborhoodInput.fields.relationshipType,
  after: boundedString(1024),
});
export const ReadRequest = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("graphPage"), limit: PageSize }),
  Schema.Struct({
    operation: Schema.Literal("neighborhood"),
    ...NeighborhoodInput.fields,
  }),
]);
export function decodeInput<T>(
  schema: Schema.Codec<T, unknown>,
  input: unknown,
): T {
  return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(input);
}
export function cursorAfter(input: Neighborhood): string | null {
  if (input.cursor === null) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(input.cursor)) throw new Error("Invalid cursor");
  const decoded = decodeInput(
    Cursor,
    JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")),
  );
  if (
    decoded.nodeId !== input.nodeId ||
    decoded.direction !== input.direction ||
    decoded.relationshipType !== input.relationshipType
  )
    throw new Error("Cursor scope mismatch");
  return decoded.after;
}
export function nextCursor(input: Neighborhood, after: string): string {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      nodeId: input.nodeId,
      direction: input.direction,
      relationshipType: input.relationshipType,
      after,
    }),
  ).toString("base64url");
}
const neighborhoodQuery = (pattern: string) =>
  `MATCH (n) WHERE elementId(n) = $nodeId OPTIONAL MATCH ${pattern} WHERE ($relationshipType IS NULL OR type(r) = $relationshipType) AND ($after IS NULL OR elementId(r) > $after) WITH DISTINCT n, r, m RETURN n, r, m ORDER BY elementId(r) LIMIT $fetchLimit`;
export const NEIGHBORHOOD_QUERIES = {
  incoming: neighborhoodQuery("(n)<-[r]-(m)"),
  outgoing: neighborhoodQuery("(n)-[r]->(m)"),
  both: neighborhoodQuery("(n)-[r]-(m)"),
} as const;
