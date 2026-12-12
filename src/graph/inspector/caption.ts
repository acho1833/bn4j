import type { Graph } from "../model";

/** Stable within the displayed graph; exact identity remains available separately. */
export function nodeCaption(graph: Graph, id: string): string {
  const name = graph.nodes.find((node) => node.id === id)?.properties.name;
  if (typeof name !== "string" || !name) return JSON.stringify(id);
  const matches = graph.nodes.filter((node) => node.properties.name === name);
  return matches.length > 1
    ? `${name} (${matches.findIndex((node) => node.id === id) + 1} of ${matches.length})`
    : name;
}
