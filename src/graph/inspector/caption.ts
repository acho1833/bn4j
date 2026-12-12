import type { Graph } from "../model";

// Graphs are immutable snapshots. Weak keys allow replaced graphs to be collected;
// cached values contain only strings, never graph or node references.
const snapshots = new WeakMap<Graph, ReadonlyMap<string, string>>();
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function captionsFor(graph: Graph): ReadonlyMap<string, string> {
  const cached = snapshots.get(graph);
  if (cached) return cached;

  const groups = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const name = node.properties.name;
    const base =
      typeof name === "string" && name.trim()
        ? name.trim()
        : JSON.stringify(node.id);
    const ids = groups.get(base);
    if (ids) ids.push(node.id);
    else groups.set(base, [node.id]);
  }

  // Reserve every literal/fallback before generating labels. A literal such as
  // "Ada (1 of 2)" must not be claimed by another node's duplicate-name suffix.
  const reserved = new Set(groups.keys());
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  const captions = new Map<string, string>();
  for (const [base, ids] of [...groups].sort(([a], [b]) => compare(a, b))) {
    ids.sort(compare);
    for (const [index, id] of ids.entries()) {
      const preferred =
        ids.length > 1 ? `${base} (${index + 1} of ${ids.length})` : base;
      let caption = preferred;
      if (used.has(caption) || (caption !== base && reserved.has(caption))) {
        let suffix = nextSuffix.get(preferred) ?? 1;
        do {
          caption = `${preferred} [${suffix++}]`;
        } while (used.has(caption) || reserved.has(caption));
        nextSuffix.set(preferred, suffix);
      }
      used.add(caption);
      captions.set(id, caption);
    }
  }
  snapshots.set(graph, captions);
  return captions;
}

/** Stable within the displayed graph; exact identity remains available separately. */
export function nodeCaption(graph: Graph, id: string): string {
  return captionsFor(graph).get(id) ?? JSON.stringify(id);
}
