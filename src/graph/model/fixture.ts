import type { QueryGraph } from "./index";

/** Parallel edges, a self-loop, shared IDs across kinds and an exact integer. */
export const representativeQuery = {
  nodes: [
    {
      id: "001",
      labels: ["Person", "Employee"],
      properties: { name: "Ada", count: "9007199254740993" },
    },
    { id: "1", labels: ["Person"], properties: { name: "Grace" } },
    { id: "001", labels: ["Person"], properties: { active: true } },
  ],
  relationships: [
    { id: "001", source: "001", target: "1", type: "KNOWS", properties: {} },
    {
      id: "parallel",
      source: "001",
      target: "1",
      type: "KNOWS",
      properties: { since: 2020 },
    },
    { id: "loop", source: "001", target: "001", type: "SELF", properties: {} },
  ],
} as const satisfies QueryGraph;
