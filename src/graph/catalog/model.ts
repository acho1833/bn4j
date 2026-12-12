import { Schema } from "effect";
import type { Graph } from "../model";

export const CatalogInput = Schema.Struct({
  kind: Schema.Literals(["labels", "relationshipTypes", "propertyKeys"]),
  search: Schema.String.check(
    Schema.makeFilter<string>((s) => s.length <= 256),
  ),
  limit: Schema.Number.check(
    Schema.makeFilter<number>((n) => Number.isInteger(n) && n >= 1 && n <= 100),
  ),
});
export type CatalogRequest = typeof CatalogInput.Type;
export const CatalogPage = Schema.Struct({
  kind: CatalogInput.fields.kind,
  search: Schema.String,
  entries: Schema.Array(Schema.String),
  limit: Schema.Number,
  hasMore: Schema.Boolean,
  fetchedAt: Schema.String,
  database: Schema.Literal("neo4j"),
});
export type CatalogResult = typeof CatalogPage.Type;

/** Local evidence only: this never describes database-wide availability. */
export function loadedCatalog(graph: Graph) {
  return {
    labels: [...new Set(graph.nodes.flatMap((node) => node.labels))].sort(),
    relationshipTypes: [
      ...new Set(graph.relationships.map((edge) => edge.type)),
    ].sort(),
    propertyKeys: [
      ...new Set(
        [...graph.nodes, ...graph.relationships].flatMap((entity) =>
          Object.keys(entity.properties),
        ),
      ),
    ].sort(),
  };
}
