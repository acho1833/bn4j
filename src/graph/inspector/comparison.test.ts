import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { Direction } from "../analysis";
import { decodeGraph, type Graph, type PropertyValue } from "../model";
import { representativeQuery } from "../model/fixture";
import { type ComparisonOptions, compareNodes } from "./comparison";

const node = (
  id: string,
  properties: Record<string, PropertyValue> = {},
  labels = ["Person"],
) => ({ id, labels, properties });
const edge = (id: string, source: string, target: string, type = "KNOWS") => ({
  id,
  source,
  target,
  type,
  properties: {},
});
const complete = (
  graph: Graph,
  a = "a",
  b = "b",
  options: ComparisonOptions = { direction: "outgoing" },
) => {
  const result = compareNodes(graph, a, b, options);
  expect(result.scope).toBe("loaded-snapshot");
  if (result.status !== "complete") throw new Error(result.status);
  return result.value;
};

describe("loaded node comparison", () => {
  it("matches Ada/Grace with opaque IDs, parallel KNOWS records and excluded SELF", () => {
    const graph = Effect.runSync(decodeGraph(representativeQuery));
    const value = complete(graph, "001", "1", {
      direction: "outgoing",
      relationshipTypes: ["KNOWS"],
    });
    expect(value.labels).toEqual([
      { label: "Employee", a: true, b: false, status: "a-only" },
      { label: "Person", a: true, b: true, status: "same" },
    ]);
    expect(value.neighbors).toEqual({
      common: [],
      aOnly: [
        {
          nodeId: "1",
          aRelationshipIds: ["001", "parallel"],
          bRelationshipIds: [],
        },
      ],
      bOnly: [],
      aCount: 1,
      bCount: 0,
      aRelationshipCount: 2,
      bRelationshipCount: 0,
    });
    expect(value.properties.find((row) => row.key === "count")).toEqual({
      key: "count",
      status: "a-only",
      a: { kind: "present", value: "9007199254740993" },
      b: { kind: "missing" },
    });
  });

  it("aligns exact typed values, nested records, null and missing without caption identity", () => {
    const graph = Effect.runSync(
      decodeGraph({
        nodes: [
          node(
            "a",
            {
              name: "Same",
              nullOnly: null,
              nil: null,
              typed: 1,
              bool: false,
              array: [1, "2"],
              object: { x: 1, y: [null] },
              ordered: [1, 2],
              shape: [],
            },
            ["Person", "A"],
          ),
          node(
            "b",
            {
              name: "Same",
              nil: null,
              typed: "1",
              bool: "false",
              array: [1, "2"],
              object: { y: [null], x: 1 },
              ordered: [2, 1],
              shape: {},
              bOnly: true,
            },
            ["B", "Person"],
          ),
        ],
        relationships: [],
      }),
    );
    const value = complete(graph);
    expect(
      Object.fromEntries(value.properties.map((row) => [row.key, row.status])),
    ).toEqual({
      name: "same",
      nullOnly: "a-only",
      nil: "same",
      typed: "changed",
      bool: "changed",
      array: "same",
      object: "same",
      ordered: "changed",
      shape: "changed",
      bOnly: "b-only",
    });
    expect(value.properties.find((row) => row.key === "nullOnly")?.a).toEqual({
      kind: "present",
      value: null,
    });
    expect(value.neighbors.aCount).toBe(0);
    const swapped = complete(graph, "b", "a");
    for (const [i, row] of value.properties.entries()) {
      expect(swapped.properties[i]).toEqual({
        key: row.key,
        a: row.b,
        b: row.a,
        status:
          row.status === "a-only"
            ? "b-only"
            : row.status === "b-only"
              ? "a-only"
              : row.status,
      });
    }
    expect(
      complete(graph, "a", "a").properties.every(
        (row) => row.status === "same",
      ),
    ).toBe(true);
  });

  const topology: Graph = {
    nodes: [
      node("a", { name: "duplicate" }),
      node("b", { name: "duplicate" }),
      node("x"),
      node("y"),
      node("z"),
    ],
    relationships: [
      edge("ax2", "a", "x"),
      edge("ax1", "a", "x"),
      edge("xa", "x", "a"),
      edge("bx", "b", "x"),
      edge("yb", "y", "b"),
      edge("az", "a", "z", "WORKS"),
      edge("aa", "a", "a"),
      edge("bb", "b", "b"),
      edge("ab", "a", "b"),
    ],
  };

  it("retains common/side evidence and swaps all side-specific counts and IDs", () => {
    const value = complete(topology, "a", "b", {
      direction: "either",
      relationshipTypes: ["KNOWS"],
    });
    expect(value.neighbors).toEqual({
      common: [
        { nodeId: "a", aRelationshipIds: ["aa"], bRelationshipIds: ["ab"] },
        { nodeId: "b", aRelationshipIds: ["ab"], bRelationshipIds: ["bb"] },
        {
          nodeId: "x",
          aRelationshipIds: ["ax1", "ax2", "xa"],
          bRelationshipIds: ["bx"],
        },
      ],
      aOnly: [],
      bOnly: [{ nodeId: "y", aRelationshipIds: [], bRelationshipIds: ["yb"] }],
      aCount: 3,
      bCount: 4,
      aRelationshipCount: 5,
      bRelationshipCount: 4,
    });
    const swap = complete(topology, "b", "a", {
      direction: "either",
      relationshipTypes: ["KNOWS"],
    }).neighbors;
    const flip = (row: (typeof value.neighbors.common)[number]) => ({
      nodeId: row.nodeId,
      aRelationshipIds: row.bRelationshipIds,
      bRelationshipIds: row.aRelationshipIds,
    });
    expect(swap).toEqual({
      common: value.neighbors.common.map(flip),
      aOnly: value.neighbors.bOnly.map(flip),
      bOnly: value.neighbors.aOnly.map(flip),
      aCount: 4,
      bCount: 3,
      aRelationshipCount: 4,
      bRelationshipCount: 5,
    });
  });

  it("counts each self-loop once in every direction, with no extra distinct person", () => {
    const graph = {
      nodes: [node("a"), node("b")],
      relationships: [edge("l2", "a", "a"), edge("l1", "a", "a")],
    };
    for (const direction of ["incoming", "outgoing", "either"] as const) {
      const { neighbors } = complete(graph, "a", "b", { direction });
      expect(neighbors.aCount).toBe(1);
      expect(neighbors.aRelationshipCount).toBe(2);
      expect(neighbors.aOnly).toEqual([
        { nodeId: "a", aRelationshipIds: ["l1", "l2"], bRelationshipIds: [] },
      ]);
    }
  });

  it("agrees with an independent raw-record oracle for every direction and exact type filter", () => {
    // Intentionally scans raw records per endpoint; does not use TraversalIndex.
    const oracle = (
      graph: Graph,
      source: string,
      direction: Direction,
      types?: readonly string[],
    ) => {
      const rows = new Map<string, string[]>();
      for (const record of graph.relationships) {
        if (types && !types.includes(record.type)) continue;
        let other: string | undefined;
        if (direction !== "incoming" && record.source === source)
          other = record.target;
        if (direction !== "outgoing" && record.target === source)
          other = record.source;
        if (other !== undefined)
          rows.set(other, [...(rows.get(other) ?? []), record.id]);
      }
      return [...rows]
        .map(([id, ids]) => [id, ids.sort()] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    };
    for (let mask = 0; mask < 32; mask++) {
      const graph = {
        ...topology,
        relationships: topology.relationships.filter(
          (_, i) => i >= 5 || (mask & (1 << i)) !== 0,
        ),
      };
      for (const direction of ["incoming", "outgoing", "either"] as const) {
        for (const relationshipTypes of [
          undefined,
          [],
          ["KNOWS"],
          ["WORKS"],
          ["knows"],
          ["WORKS", "KNOWS", "KNOWS"],
        ]) {
          const options = { direction, relationshipTypes };
          const value = complete(graph, "a", "b", options);
          const rows = [
            ...value.neighbors.common,
            ...value.neighbors.aOnly,
            ...value.neighbors.bOnly,
          ];
          for (const side of ["a", "b"] as const) {
            const field =
              side === "a" ? "aRelationshipIds" : "bRelationshipIds";
            const actual = rows
              .filter((row) => row[field].length)
              .map((row) => [row.nodeId, row[field]])
              .sort(([a], [b]) =>
                String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
              );
            expect(actual).toEqual(
              oracle(graph, side, direction, relationshipTypes),
            );
          }
          expect(
            complete(
              {
                nodes: [...graph.nodes].reverse(),
                relationships: [...graph.relationships].reverse(),
              },
              "a",
              "b",
              options,
            ),
          ).toEqual(value);
        }
      }
    }
  });

  it("keeps partial loaded scope honest and handles absent IDs, no types and invalid options", () => {
    const partial = { nodes: [node("a"), node("b")], relationships: [] };
    expect(complete(partial).neighbors.common).toEqual([]);
    expect(
      compareNodes(partial, "unloaded", "b", { direction: "outgoing" }),
    ).toEqual({
      scope: "loaded-snapshot",
      status: "missing-input",
      nodeIds: ["unloaded"],
    });
    expect(
      compareNodes(partial, "missing", "missing", { direction: "outgoing" }),
    ).toEqual({
      scope: "loaded-snapshot",
      status: "missing-input",
      nodeIds: ["missing"],
    });
    expect(
      complete(topology, "a", "b", {
        direction: "either",
        relationshipTypes: [],
      }).neighbors.aRelationshipCount,
    ).toBe(0);
    for (const options of [
      undefined,
      { direction: "both" },
      { direction: "either", relationshipTypes: [1] },
    ]) {
      expect(
        compareNodes(partial, "a", "b", options as ComparisonOptions).status,
      ).toBe("invalid-options");
    }
  });

  it("does not mutate deeply frozen inputs or filter arrays", () => {
    const graph = Effect.runSync(decodeGraph(topology));
    const before = JSON.stringify(graph);
    const options = Object.freeze({
      direction: "either" as const,
      relationshipTypes: Object.freeze(["WORKS", "KNOWS"]),
    });
    complete(graph, "a", "b", options);
    expect(JSON.stringify(graph)).toBe(before);
    expect(options.relationshipTypes).toEqual(["WORKS", "KNOWS"]);
  });
});
