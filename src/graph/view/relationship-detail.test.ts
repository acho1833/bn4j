import { describe, expect, it } from "vitest";
import type { Graph } from "../model";
import {
  groupCaption,
  relationshipDetail,
  scopeCaption,
} from "./relationship-detail";
import { RelationshipGroups } from "./relationship-groups";
import { edgePaths, hitEdge } from "./scene";

const graph: Graph = {
  nodes: ["A", "B"].map((id) => ({ id, labels: [], properties: {} })),
  relationships: [
    {
      id: "001",
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: { since: 2020 },
    },
    {
      id: "1",
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: { since: 2022 },
    },
    {
      id: "reverse",
      source: "B",
      target: "A",
      type: "MENTORS",
      properties: {},
    },
  ],
};
const nodes = [
  { id: "A", x: 0, y: 0, radius: 32 },
  { id: "B", x: 500, y: 0, radius: 32 },
];
function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("Missing fixture");
  return value;
}

describe("relationship detail policy", () => {
  it("distinguishes filters, partial results and unknown totals without inferring completeness", () => {
    expect(scopeCaption()).toBe(
      "Filter scope unspecified. Completeness unspecified. Database total unknown.",
    );
    expect(scopeCaption({ filtered: true, partial: true })).toBe(
      "Filtered loaded view. Partial results. Database total unknown.",
    );
    expect(scopeCaption({ filtered: false, partial: false, total: 0 })).toBe(
      "Unfiltered loaded view. Complete loaded result. Reported total: 0.",
    );
  });
  it("counts 2/1 as three records and one neighbor, preserving exact represented records", () => {
    const grouping = new RelationshipGroups(graph.relationships);
    const geometry = edgePaths(graph, nodes, grouping);
    const low = relationshipDetail(grouping, geometry, 0.2, new Set());
    expect(low.paths).toHaveLength(1);
    expect(low.paths[0]?.records).toBe(grouping.groups[0]?.relationships);
    expect(low.paths[0]?.records.map((record) => record.id)).toEqual([
      "001",
      "1",
      "reverse",
    ]);
    expect(low.paths[0]?.caption).toContain("3 loaded records · 1 neighbor");
    expect(low.paths[0]?.caption).toContain('"A" → "B": 2 · "B" → "A": 1');
    expect(low.paths[0]?.caption).toContain('"MENTORS": 1');
    expect(grouping.counts("A")?.neighborCount).toBe(1);
  });

  it("splits into separately hittable exact directional records without replacing grouping", () => {
    const grouping = new RelationshipGroups(graph.relationships);
    const geometry = edgePaths(graph, nodes, grouping);
    const high = relationshipDetail(grouping, geometry, 2, new Set());
    expect(high.paths).toHaveLength(3);
    for (const [index, path] of high.paths.entries()) {
      expect(path.records).toEqual([graph.relationships[index]]);
      expect(path.records[0]).toBe(graph.relationships[index]);
      expect(hitEdge(high.paths, path.label, 12 / 2)).toBe(path.id);
    }
    const low = relationshipDetail(grouping, geometry, 0.2, high.expanded);
    expect(low.paths).toHaveLength(1);
    expect(low.paths[0]?.records).toContain(graph.relationships[1]);
  });

  it("uses hysteresis and collapses colliding central hit targets", () => {
    const grouping = new RelationshipGroups(graph.relationships);
    const geometry = edgePaths(graph, nodes, grouping);
    const expanded = relationshipDetail(grouping, geometry, 2, new Set());
    expect(
      relationshipDetail(grouping, geometry, 0.8, expanded.expanded).paths,
    ).toHaveLength(3);
    expect(
      relationshipDetail(grouping, geometry, 0.8, new Set()).paths,
    ).toHaveLength(1);
    const coincident = geometry.map((path) => ({
      ...path,
      points: required(geometry[0]).points,
      label: required(geometry[0]).label,
    }));
    expect(
      relationshipDetail(grouping, coincident, 4, expanded.expanded).paths,
    ).toHaveLength(1);
  });

  it("counts loops once and never mixes filtered records into the represented set", () => {
    const loop = {
      id: "loop",
      source: "A",
      target: "A",
      type: "SELF",
      properties: {},
    };
    const grouping = new RelationshipGroups([loop, { ...loop, id: "loop2" }]);
    expect(groupCaption(required(grouping.groups[0]))).toContain(
      "2 loaded records · 2 self-loops",
    );
    const filtered = new RelationshipGroups([required(graph.relationships[2])]);
    expect(groupCaption(required(filtered.groups[0]))).toContain(
      '"A" → "B": 0 · "B" → "A": 1',
    );
    expect(filtered.groups[0]?.relationships).toEqual([graph.relationships[2]]);
  });

  it("keeps dense pairs counted with bounded collision work", () => {
    const relationships = Array.from({ length: 33 }, (_, index) => ({
      ...required(graph.relationships[0]),
      id: String(index),
    }));
    const dense = { ...graph, relationships };
    const grouping = new RelationshipGroups(relationships);
    expect(
      relationshipDetail(
        grouping,
        edgePaths(dense, nodes, grouping),
        4,
        new Set(),
      ).paths,
    ).toHaveLength(1);
  });
});
