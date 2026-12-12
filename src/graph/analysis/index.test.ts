import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, type Graph } from "../model";
import {
  type Direction,
  shortestPath,
  TraversalIndex,
  twoHopNeighbors,
} from ".";

function graph(
  ids: readonly string[],
  edges: readonly (readonly [string, string, string, string?])[],
): Graph {
  return Effect.runSync(
    decodeGraph({
      nodes: ids.map((id) => ({ id, labels: ["Person"], properties: {} })),
      relationships: edges.map(([id, source, target, type = "FOLLOWS"]) => ({
        id,
        source,
        target,
        type,
        properties: {},
      })),
    }),
  );
}
const diamond = () =>
  graph(
    ["A", "B", "C", "D", "isolated"],
    [
      ["A", "A", "B"],
      ["ab2", "A", "B"],
      ["ac", "A", "C"],
      ["bd", "B", "D"],
      ["cd", "C", "D"],
      ["self", "A", "A"],
    ],
  );
function complete<T>(result: { status: string } & ({ value: T } | object)): T {
  expect(result.status).toBe("complete");
  if (!("value" in result)) throw new Error("Expected complete result");
  return result.value as T;
}

describe("loaded snapshot traversal", () => {
  it("finds D once with two intermediaries using actual directed edge IDs", () => {
    const index = new TraversalIndex(diamond());
    expect(complete(twoHopNeighbors(index, "A"))).toEqual([
      {
        nodeId: "D",
        distance: 2,
        intermediaryCount: 2,
        path: { nodeIds: ["A", "B", "D"], relationshipIds: ["A", "bd"] },
      },
    ]);
    expect(
      complete(twoHopNeighbors(index, "A", "within-two")).map((n) => n.nodeId),
    ).toEqual(["B", "C", "D"]);
    expect(complete(shortestPath(index, "A", "D"))).toEqual({
      kind: "connected",
      distance: 2,
      path: { nodeIds: ["A", "B", "D"], relationshipIds: ["A", "bd"] },
    });
    const original = diamond();
    const direct = graph(
      original.nodes.map((n) => n.id),
      [
        ...original.relationships.map(
          (e) => [e.id, e.source, e.target, e.type] as const,
        ),
        ["ad", "A", "D"],
      ],
    );
    expect(complete(twoHopNeighbors(new TraversalIndex(direct), "A"))).toEqual(
      [],
    );
  });

  it("handles reverse edges, cycles, self loops, opaque IDs and exact filters", () => {
    const snapshot = graph(
      ["", "__proto__", "9007199254740993", "x"],
      [
        ["", "__proto__", ""],
        ["r", "9007199254740993", "__proto__"],
        ["back", "", "__proto__", "OTHER"],
        ["cycle", "9007199254740993", ""],
        ["loop", "", ""],
      ],
    );
    const index = new TraversalIndex(snapshot);
    const incoming = complete(
      shortestPath(index, "", "9007199254740993", {
        direction: "incoming",
        relationshipTypes: ["FOLLOWS"],
      }),
    );
    expect(incoming).toMatchObject({ kind: "connected", distance: 1 });
    expect(
      complete(
        shortestPath(index, "", "9007199254740993", {
          direction: "either",
          relationshipTypes: [],
        }),
      ),
    ).toEqual({ kind: "disconnected" });
    expect(
      complete(
        shortestPath(index, "", "__proto__", {
          relationshipTypes: ["FOLLOWS"],
        }),
      ),
    ).toEqual({ kind: "disconnected" });
    expect(
      complete(
        twoHopNeighbors(index, "", "exactly-two", { direction: "incoming" }),
      ),
    ).toEqual([]);
    expect(complete(shortestPath(index, "", ""))).toEqual({
      kind: "self",
      distance: 0,
      path: { nodeIds: [""], relationshipIds: [] },
    });
  });

  it("distinguishes missing, disconnected, invalid and interrupted outcomes", () => {
    const index = new TraversalIndex(diamond());
    expect(shortestPath(index, "missing", "D")).toMatchObject({
      status: "missing-input",
      nodeIds: ["missing"],
    });
    expect(
      shortestPath(index, "A", undefined as unknown as string),
    ).toMatchObject({ status: "missing-input" });
    expect(complete(shortestPath(index, "A", "isolated"))).toEqual({
      kind: "disconnected",
    });
    expect(shortestPath(index, "A", "D", { maxNodes: -1 }).status).toBe(
      "invalid-options",
    );
    expect(
      shortestPath(index, "A", "D", { direction: "bad" as Direction }).status,
    ).toBe("invalid-options");
    for (const [options, status] of [
      [{ maxNodes: 0 }, "node-limit"],
      [{ maxNodes: 2 }, "node-limit"],
      [{ maxEdges: 0 }, "edge-limit"],
      [{ maxEdges: 4 }, "edge-limit"],
      [{ maxDepth: 1 }, "depth-limit"],
      [{ isCancelled: () => true }, "cancelled"],
    ] as const) {
      for (const result of [
        shortestPath(index, "A", "D", options),
        twoHopNeighbors(index, "A", "exactly-two", options),
      ]) {
        expect(result.status).toBe(status);
        expect(result).not.toHaveProperty("value");
        expect(result.scope).toBe("loaded-snapshot");
      }
    }
    let ticks = 0;
    expect(
      twoHopNeighbors(index, "A", "exactly-two", {
        isCancelled: () => ++ticks > 5,
      }).status,
    ).toBe("cancelled");
    expect(
      complete(shortestPath(index, "isolated", "D", { maxDepth: 0 })),
    ).toEqual({ kind: "disconnected" });
    expect(
      complete(
        twoHopNeighbors(index, "A", "exactly-two", {
          maxNodes: 4,
          maxEdges: 6,
        }),
      ).length,
    ).toBe(1);
  });

  it("is deterministic across input permutations and never mutates input", () => {
    const snapshot = diamond();
    const before = JSON.stringify(snapshot);
    const permuted = {
      nodes: [...snapshot.nodes].reverse(),
      relationships: [...snapshot.relationships].reverse(),
    };
    const first = new TraversalIndex(snapshot);
    const second = new TraversalIndex(permuted);
    expect(twoHopNeighbors(first, "A")).toEqual(twoHopNeighbors(second, "A"));
    expect(shortestPath(first, "A", "D")).toEqual(
      shortestPath(second, "A", "D"),
    );
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(Object.isFrozen(first.arcs("A", "outgoing"))).toBe(true);
  });
});

function rng(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
/** Intentionally slow reference: scan edge records for every expansion. */
function reference(
  snapshot: Graph,
  source: string,
  direction: Direction,
  types?: readonly string[],
) {
  const adjacent = (id: string) =>
    new Set(
      snapshot.relationships.flatMap((e) => {
        if (types && !types.includes(e.type)) return [];
        return [
          ...(direction !== "incoming" && e.source === id ? [e.target] : []),
          ...(direction !== "outgoing" && e.target === id ? [e.source] : []),
        ];
      }),
    );
  const distance = new Map([[source, 0]]);
  const queue = [source];
  while (queue.length) {
    const node = queue.shift() as string;
    for (const neighbor of adjacent(node))
      if (!distance.has(neighbor)) {
        distance.set(neighbor, (distance.get(node) ?? 0) + 1);
        queue.push(neighbor);
      }
  }
  const counts = new Map<string, number>();
  for (const middle of adjacent(source))
    for (const target of adjacent(middle)) {
      if (distance.get(target) === 2)
        counts.set(target, (counts.get(target) ?? 0) + 1);
    }
  return { distance, counts };
}

it("matches independent reference for seeded small directed multigraphs", () => {
  const random = rng(21021);
  for (let sample = 0; sample < 35; sample++) {
    const ids = Array.from({ length: 8 }, (_, i) => `n${i}`);
    const edges = Array.from(
      { length: 22 },
      (_, i) =>
        [
          `e${i}`,
          ids[Math.floor(random() * ids.length)],
          ids[Math.floor(random() * ids.length)],
          random() < 0.5 ? "X" : "Y",
        ] as const,
    );
    const snapshot = graph(ids, edges);
    const index = new TraversalIndex(snapshot);
    for (const direction of ["incoming", "outgoing", "either"] as const)
      for (const types of [undefined, [], ["X"]]) {
        for (const source of ids) {
          const expected = reference(snapshot, source, direction, types);
          const options = { direction, relationshipTypes: types };
          const actual = complete(
            twoHopNeighbors(index, source, "exactly-two", options),
          );
          expect(actual.map((n) => [n.nodeId, n.intermediaryCount])).toEqual(
            [...expected.distance]
              .filter(([, d]) => d === 2)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([id]) => [id, expected.counts.get(id)]),
          );
          for (const target of ids) {
            const connection = complete(
              shortestPath(index, source, target, options),
            );
            if (connection.kind === "disconnected")
              expect(expected.distance.has(target)).toBe(false);
            else {
              expect(connection.distance).toBe(expected.distance.get(target));
              expect(connection.path.relationshipIds.length).toBe(
                connection.distance,
              );
              connection.path.relationshipIds.forEach((id, i) => {
                const edge = snapshot.relationships.find((e) => e.id === id);
                expect(edge).toBeDefined();
                const from = connection.path.nodeIds[i];
                const to = connection.path.nodeIds[i + 1];
                expect(
                  (direction !== "incoming" &&
                    edge?.source === from &&
                    edge.target === to) ||
                    (direction !== "outgoing" &&
                      edge?.target === from &&
                      edge.source === to),
                ).toBe(true);
                if (types) expect(types).toContain(edge?.type);
              });
            }
          }
        }
      }
  }
});

it("traverses a long chain without recursion or per-vertex path copies", () => {
  const count = 12_000;
  const snapshot: Graph = {
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `${i}`,
      labels: [],
      properties: {},
    })),
    relationships: Array.from({ length: count - 1 }, (_, i) => ({
      id: `r${i}`,
      source: `${i}`,
      target: `${i + 1}`,
      type: "NEXT",
      properties: {},
    })),
  };
  const index = new TraversalIndex(snapshot);
  expect(shortestPath(index, "0", `${count - 1}`).status).toBe("depth-limit");
  const result = shortestPath(index, "0", `${count - 1}`, {
    maxDepth: count,
    maxNodes: count,
    maxEdges: count - 1,
  });
  expect(result.visitedNodes).toBe(count);
  expect(result.inspectedEdges).toBe(count - 1);
  const connection = complete(result);
  expect(connection).toMatchObject({ kind: "connected", distance: count - 1 });
  if (connection.kind !== "disconnected") {
    expect(connection.path.nodeIds.length).toBe(count);
    expect(connection.path.relationshipIds[0]).toBe("r0");
    expect(connection.path.relationshipIds.at(-1)).toBe(`r${count - 2}`);
  }
});

it("measures index and queries separately on seeded sparse topology", () => {
  const random = rng(21022);
  const ids = Array.from({ length: 10_000 }, (_, i) => `p${i}`);
  const snapshot: Graph = {
    nodes: ids.map((id) => ({ id, labels: ["Person"], properties: {} })),
    relationships: Array.from({ length: 30_000 }, (_, i) => ({
      id: `r${i}`,
      source: ids[Math.floor(random() * ids.length)],
      target: ids[Math.floor(random() * ids.length)],
      type: "FOLLOWS",
      properties: {},
    })),
  };
  const start = performance.now();
  const index = new TraversalIndex(snapshot);
  const indexed = performance.now();
  let inspected = 0;
  for (let i = 0; i < 100; i++) {
    const result = twoHopNeighbors(index, ids[i]);
    expect(result.status).toBe("complete");
    inspected += result.inspectedEdges;
  }
  const finished = performance.now();
  console.info(
    JSON.stringify({
      seed: 21022,
      nodes: 10_000,
      edges: 30_000,
      queries: 100,
      indexMs: indexed - start,
      queryMs: finished - indexed,
      inspected,
    }),
  );
  expect(inspected).toBeLessThan(30_000);
});
