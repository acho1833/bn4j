import { expect, it } from "vitest";
import type { Graph } from "../model";
import { nodeCaption } from "./caption";

it("keeps readable duplicate captions distinct without shortening exact IDs", () => {
  const graph: Graph = {
    nodes: [
      { id: "001", labels: [], properties: { name: "Ada" } },
      { id: "1", labels: [], properties: { name: "Ada" } },
      { id: "long:exact:id", labels: [], properties: {} },
    ],
    relationships: [],
  };
  expect(nodeCaption(graph, "001")).toBe("Ada (1 of 2)");
  expect(nodeCaption(graph, "1")).toBe("Ada (2 of 2)");
  expect(nodeCaption(graph, "long:exact:id")).toBe('"long:exact:id"');
  expect(graph.nodes[0]?.id).toBe("001");
});
