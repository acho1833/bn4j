import type { Graph } from "../model";

/** Separate synthetic snapshot: no connection or database state participates. */
export const explorationExample: Graph = {
  nodes: ["A", "B", "C", "D", "isolate"].map((id) => ({
    id,
    labels: ["Example"],
    properties: { name: id === "isolate" ? "Isolated node" : id },
  })),
  relationships: [
    ["ab", "A", "B", "ROUTE"],
    ["ab-parallel", "A", "B", "ROUTE"],
    ["ac", "A", "C", "ROUTE"],
    ["bd", "B", "D", "ROUTE"],
    ["cd", "C", "D", "ROUTE"],
    ["shortcut", "A", "D", "SHORTCUT"],
    ["reverse", "D", "A", "RETURN"],
  ].map(([id, source, target, type]) => ({
    id,
    source,
    target,
    type,
    properties: { synthetic: true },
  })),
};
