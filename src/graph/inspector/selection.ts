import type { Graph } from "../model";

export type EntitySelection = {
  readonly kind: "node" | "relationship";
  readonly id: string;
};

/** IDs are opaque and scoped to their entity kind. */
export function resolveSelection(
  graph: Graph,
  selection: EntitySelection | null,
) {
  if (!selection) return null;
  if (selection.kind === "node") {
    const entity = graph.nodes.find((node) => node.id === selection.id);
    return entity ? { kind: "node" as const, entity } : null;
  }
  const entity = graph.relationships.find((edge) => edge.id === selection.id);
  return entity ? { kind: "relationship" as const, entity } : null;
}
