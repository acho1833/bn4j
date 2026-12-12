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

it("reserves literal names against generated and unnamed captions", () => {
  const names = [
    "Ada",
    "Ada",
    "Ada (1 of 2)",
    undefined,
    '"blank"',
    "   ",
    "Ada (1 of 2) [1]",
  ];
  const graph: Graph = {
    nodes: names.map((name, index): Graph["nodes"][number] => ({
      id: index === 3 ? "blank" : `id:${index}`,
      labels: [],
      properties: name === undefined ? {} : { name },
    })),
    relationships: [],
  };
  const captions = graph.nodes.map((node) => nodeCaption(graph, node.id));
  expect(new Set(captions).size).toBe(graph.nodes.length);
  expect(captions.every((caption) => caption.trim().length > 0)).toBe(true);
  expect(nodeCaption(graph, "id:5")).toBe('"id:5"');
  expect(nodeCaption(graph, "id:2")).toBe("Ada (1 of 2)");
  expect(nodeCaption(graph, "id:0")).toBe("Ada (1 of 2) [2]");
  expect(nodeCaption(graph, "blank")).not.toBe(nodeCaption(graph, "id:4"));
});

it("uses readable exact-ID fallbacks for empty and non-string names", () => {
  const graph: Graph = {
    nodes: ["", "\t\n", null, 42].map((name, index) => ({
      id: `001:${index}`,
      labels: [],
      properties: { name },
    })),
    relationships: [],
  };
  for (const node of graph.nodes) {
    expect(nodeCaption(graph, node.id)).toBe(JSON.stringify(node.id));
  }
});

it("keeps duplicate identities and directed endpoints stable after reorder and replacement", () => {
  const graph: Graph = {
    nodes: ["001", "1"].map((id) => ({
      id,
      labels: [],
      properties: { name: "Ada" },
    })),
    relationships: [
      { id: "edge", source: "1", target: "001", type: "KNOWS", properties: {} },
    ],
  };
  const reordered: Graph = { ...graph, nodes: [...graph.nodes].reverse() };
  for (const node of graph.nodes) {
    expect(nodeCaption(reordered, node.id)).toBe(nodeCaption(graph, node.id));
  }
  const edge = graph.relationships[0];
  if (!edge) throw new Error("Missing directed fixture edge");
  expect([
    nodeCaption(reordered, edge.source),
    nodeCaption(reordered, edge.target),
  ]).toEqual(["Ada (2 of 2)", "Ada (1 of 2)"]);
  const replacement: Graph = {
    nodes: [{ id: "001", labels: [], properties: { name: "Grace" } }],
    relationships: [],
  };
  expect(nodeCaption(replacement, "001")).toBe("Grace");
  expect(nodeCaption(replacement, "1")).toBe('"1"');
  expect(nodeCaption(graph, "001")).toBe("Ada (1 of 2)");
  expect(edge).toMatchObject({ source: "1", target: "001" });
});

it.each([500, 1000])(
  "bounds name reads for a %i-node star and repeated selection renders",
  (size) => {
    let reads = 0;
    const graph: Graph = {
      nodes: Array.from({ length: size }, (_, index) => ({
        id: `node:${index}`,
        labels: [],
        properties: {
          get name() {
            reads += 1;
            return `Name ${index}`;
          },
        },
      })),
      relationships: Array.from({ length: size - 1 }, (_, index) => ({
        id: `edge:${index}`,
        source: "node:0",
        target: `node:${index + 1}`,
        type: "LINK",
        properties: {},
      })),
    };
    function renderCaptions() {
      for (const node of graph.nodes)
        expect(nodeCaption(graph, node.id)).toBe(`Name ${node.id.slice(5)}`);
      for (const edge of graph.relationships) {
        expect(nodeCaption(graph, edge.source)).toBe("Name 0");
        expect(nodeCaption(graph, edge.target)).toBe(
          `Name ${edge.target.slice(5)}`,
        );
      }
    }
    renderCaptions();
    console.info(`star ${size}: ${reads} name reads`);
    expect(reads).toBeLessThanOrEqual(size);
    const snapshotReads = reads;
    renderCaptions();
    expect(reads).toBe(snapshotReads);
  },
);
