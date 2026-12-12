import { describe, expect, it, vi } from "vitest";
import type { Graph } from "../model";
import { paintScene } from "./canvas";
import { relationshipDetail } from "./relationship-detail";
import { RelationshipGroups } from "./relationship-groups";
import { edgePaths } from "./scene";

describe("shared relationship drawing", () => {
  it("draws counted direction labels without a misleading single arrow and highlights any member", () => {
    const graph: Graph = {
      nodes: ["A", "B"].map((id) => ({ id, labels: [], properties: {} })),
      relationships: [
        { id: "ab1", source: "A", target: "B", type: "KNOWS", properties: {} },
        { id: "ab2", source: "A", target: "B", type: "KNOWS", properties: {} },
        { id: "ba", source: "B", target: "A", type: "KNOWS", properties: {} },
      ],
    };
    const nodes = [
      { id: "A", x: 0, y: 0, radius: 32 },
      { id: "B", x: 500, y: 0, radius: 32 },
    ];
    const grouping = new RelationshipGroups(graph.relationships);
    const paths = relationshipDetail(
      grouping,
      edgePaths(graph, nodes, grouping),
      0.2,
      new Set(),
    ).paths;
    const widths: number[] = [];
    const drawing = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      arc: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 8 }),
      lineWidth: 0,
      stroke: () => widths.push(drawing.lineWidth),
    };
    paintScene(
      drawing as unknown as CanvasRenderingContext2D,
      graph,
      nodes,
      { x: 0, y: 0, scale: 0.2 },
      { kind: "relationship", id: "ba" },
      {
        ink: "black",
        accent: "red",
        surface: "white",
        muted: "gray",
        edges: [],
        font: "sans-serif",
      },
      paths,
    );
    expect(drawing.closePath).not.toHaveBeenCalled();
    expect(drawing.fillText.mock.calls.map((call) => call[0])).toContain(
      "3 loaded records · 1 neighbor",
    );
    expect(drawing.fillText.mock.calls.map((call) => call[0])).toContain(
      '"A" → "B": 2 · "B" → "A": 1',
    );
    expect(widths.slice(0, 2)).toEqual([6, 4]);
  });
});
