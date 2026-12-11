import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { representativeQuery } from "./fixture";
import {
  ConflictingDuplicate,
  decodeGraph,
  emptyGraph,
  type Graph,
  InvalidGraphInput,
  MissingEndpoint,
  mergeGraph,
} from "./index";

const run = Effect.runSync;
const node = (id: string, properties = {}) => ({ id, labels: [], properties });
const edge = (id: string, source = "a", target = "b") => ({
  id,
  source,
  target,
  type: "LINK",
  properties: {},
});
const batch = (
  nodes: Graph["nodes"],
  relationships: Graph["relationships"] = [],
) => ({ nodes, relationships }) satisfies Graph;

describe("query graph identity", () => {
  it("preserves opaque IDs, all labels/properties, direction, parallel edges and self-loops", () => {
    const graph = run(decodeGraph(representativeQuery));
    expect(graph.nodes).toEqual([
      {
        id: "001",
        labels: ["Employee", "Person"],
        properties: { active: true, count: "9007199254740993", name: "Ada" },
      },
      { id: "1", labels: ["Person"], properties: { name: "Grace" } },
    ]);
    expect(graph.relationships).toHaveLength(3);
    expect(graph.relationships[0]).toEqual(
      representativeQuery.relationships[0],
    );
    expect(graph.relationships[1]).toEqual(
      representativeQuery.relationships[2],
    );
    expect(graph.relationships[2]).toEqual(
      representativeQuery.relationships[1],
    );
  });

  it("merges overlaps deterministically, commutatively and idempotently", () => {
    const a = batch(
      [
        {
          id: "a",
          labels: ["Z"],
          properties: { nested: { z: [1, null], a: true } },
        },
        node("b"),
      ],
      [edge("r")],
    );
    const b = batch(
      [
        {
          id: "a",
          labels: ["A", "Z"],
          properties: { nested: { a: true, z: [1, null] }, extra: "x" },
        },
        node("c"),
      ],
      [edge("r"), edge("s", "b", "c")],
    );
    const before = structuredClone({ a, b });
    const merged = run(mergeGraph(a, b));
    expect(merged).toEqual(run(mergeGraph(b, a)));
    expect(JSON.stringify(merged)).toBe(JSON.stringify(run(mergeGraph(b, a))));
    expect(run(mergeGraph(merged, b))).toEqual(merged);
    expect(run(mergeGraph(merged, merged))).toEqual(merged);
    expect({ a, b }).toEqual(before);
    expect(Object.isFrozen(merged.nodes[0].properties.nested)).toBe(true);
    expect(Object.isFrozen(a)).toBe(false);
  });

  it("resolves expansion endpoints against previous nodes and copies nested values", () => {
    const original = batch([node("a", { nested: [1, { name: "old" }] })]);
    const previous = run(decodeGraph(original));
    const expanded = run(mergeGraph(previous, batch([node("b")], [edge("r")])));
    expect(expanded.nodes).toHaveLength(2);
    expect(previous.nodes).toHaveLength(1);
    expect(run(mergeGraph(expanded, batch([], [edge("r")])))).toEqual(expanded);
    expect(expanded.nodes[0].properties.nested).not.toBe(
      original.nodes[0].properties.nested,
    );
  });

  it("deduplicates relationships while accumulating disjoint properties", () => {
    const base = batch([node("a"), node("b")], [edge("r")]);
    const graph = run(
      mergeGraph(
        base,
        batch(
          [],
          [
            { ...edge("r"), properties: { weight: 1 } },
            { ...edge("r"), properties: { name: "x" } },
          ],
        ),
      ),
    );
    expect(graph.relationships).toEqual([
      { ...edge("r"), properties: { name: "x", weight: 1 } },
    ]);
  });

  it.each(["source", "target"] as const)(
    "reports missing %s endpoint",
    (endpoint) => {
      const input = batch(
        [node(endpoint === "source" ? "b" : "a")],
        [edge("r")],
      );
      expect(run(Effect.flip(decodeGraph(input)))).toEqual(
        new MissingEndpoint({
          relationshipId: "r",
          endpoint,
          nodeId: endpoint === "source" ? "a" : "b",
        }),
      );
    },
  );

  it("rejects conflicting node and relationship properties", () => {
    expect(
      run(
        Effect.flip(
          decodeGraph(batch([node("a", { x: 1 }), node("a", { x: "1" })])),
        ),
      ),
    ).toEqual(
      new ConflictingDuplicate({
        kind: "node",
        id: "a",
        field: "properties.x",
      }),
    );
    const input = batch(
      [node("a"), node("b")],
      [
        { ...edge("r"), properties: { x: [1, 2] } },
        { ...edge("r"), properties: { x: [2, 1] } },
      ],
    );
    expect(run(Effect.flip(decodeGraph(input)))).toEqual(
      new ConflictingDuplicate({
        kind: "relationship",
        id: "r",
        field: "properties.x",
      }),
    );
  });

  it.each(["source", "target", "type"] as const)(
    "rejects conflicting relationship %s",
    (field) => {
      const input = batch(
        [node("a"), node("b")],
        [edge("r"), { ...edge("r"), [field]: "other" }],
      );
      expect(run(Effect.flip(decodeGraph(input)))).toEqual(
        new ConflictingDuplicate({ kind: "relationship", id: "r", field }),
      );
    },
  );

  it.each([
    null,
    {},
    batch([{ ...node("a"), id: 1 } as unknown as Graph["nodes"][number]]),
    {
      nodes: [node("a")],
      relationships: [{ id: "r", source: "a", type: "R", properties: {} }],
    },
    { ...emptyGraph, unexpected: true },
    { nodes: [{ ...node("a"), extra: "no silent drop" }], relationships: [] },
    ...[undefined, Number.NaN, Infinity, 9007199254740992, 1n, new Date()].map(
      (value) => batch([node("a", { value })]),
    ),
  ])("returns typed Schema failures for invalid input %#", (input) => {
    expect(run(Effect.flip(decodeGraph(input)))).toBeInstanceOf(
      InvalidGraphInput,
    );
  });

  it("validates previous input too and preserves prototype-like keys and empty IDs", () => {
    expect(run(Effect.flip(mergeGraph({}, emptyGraph)))).toBeInstanceOf(
      InvalidGraphInput,
    );
    const properties = JSON.parse('{"__proto__":{"x":1},"constructor":"kept"}');
    const graph = run(
      decodeGraph(batch([node("", properties), node("__proto__")])),
    );
    expect(graph.nodes[0].properties).toEqual(properties);
    expect(Object.hasOwn(graph.nodes[0].properties, "__proto__")).toBe(true);
    expect(run(decodeGraph(emptyGraph))).toEqual(emptyGraph);
  });

  it("rejects cyclic values and class instances without dropping their content", () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    class DriverValue {
      value = "9007199254740993";
    }
    for (const value of [cycle, new DriverValue()]) {
      expect(
        run(Effect.flip(decodeGraph(batch([node("a", { value })])))),
      ).toBeInstanceOf(InvalidGraphInput);
    }
  });

  it("supports repeated expansion from frozen inputs and associative batch grouping", () => {
    const a = run(decodeGraph(batch([node("a")])));
    const b = batch([node("b")], [edge("ab")]);
    const c = batch([node("c")], [edge("bc", "b", "c")]);
    const expanded = run(mergeGraph(run(mergeGraph(a, b)), c));
    // Merge partial query batches only when the union resolves every endpoint.
    const bc = run(
      mergeGraph(
        batch([node("a")]),
        batch(
          [...b.nodes, ...c.nodes],
          [...b.relationships, ...c.relationships],
        ),
      ),
    );
    expect(expanded).toEqual(bc);
    for (let i = 0; i < 10; i++) {
      expect(run(mergeGraph(expanded, b))).toEqual(expanded);
    }
    expect(a.nodes).toEqual([node("a")]);
    expect(Object.isFrozen(expanded.relationships)).toBe(true);
    expect(Object.isFrozen(expanded.nodes[0])).toBe(true);
  });
});
