import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { generateWorkload, NODE_COUNTS } from "./generate.ts";

describe("mixed-v1 fixtures", () => {
  it("repeats byte-for-byte and varies community topology with seed", () => {
    const fixture = (seed: number) =>
      JSON.stringify(
        Effect.runSync(generateWorkload({ nodeCount: 100, seed })),
      );
    expect(fixture(42)).toBe(fixture(42));
    expect(fixture(42)).not.toBe(fixture(43));
    expect(fixture(0)).toBe(fixture(0));
    expect(fixture(4294967295)).toBe(fixture(4294967295));
  });

  // Large sizes are covered here once; no timing assertions depend on machine load.
  it.each(NODE_COUNTS)(
    "preserves counts, topology and endpoints at %i nodes",
    (nodeCount) => {
      const { graph, metadata } = Effect.runSync(
        generateWorkload({ nodeCount, seed: 42 }),
      );
      const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
      expect(nodes.size).toBe(nodeCount);
      expect(new Set(graph.edges.map((edge) => edge.id)).size).toBe(
        graph.edges.length,
      );
      expect(metadata).toMatchObject({
        version: 1,
        seed: 42,
        distribution: "mixed-v1",
        nodeCount,
        edgeCount: nodeCount * 1.6 - 3,
        edgeBudget: nodeCount * 2,
        componentCount: 7,
      });
      expect(graph.nodes.length).toBe(metadata.nodeCount);
      expect(graph.edges.length).toBe(metadata.edgeCount);
      expect(graph.edges.length).toBeLessThanOrEqual(metadata.edgeBudget);
      expect(metadata.payloadBytes).toBe(
        new TextEncoder().encode(JSON.stringify(graph)).byteLength,
      );
      const counts = { community: 0, hub: 0, chain: 0, parallel: 0, self: 0 };
      const parent = new Map(graph.nodes.map((node) => [node.id, node.id]));
      const root = (id: string): string => {
        let current = id;
        while (parent.get(current) !== current) {
          const next = parent.get(current);
          if (next === undefined) throw new Error("Unresolved endpoint");
          current = next;
        }
        return current;
      };
      const pairs = new Set<string>();
      let parallelCount = 0;
      for (const edge of graph.edges) {
        const source = nodes.get(edge.source);
        const target = nodes.get(edge.target);
        if (!source || !target) throw new Error(`Unresolved edge ${edge.id}`);
        if (source.component !== target.component)
          throw new Error("Components connected");
        const pair = `${edge.source}:${edge.target}`;
        if (pairs.has(pair)) parallelCount++;
        pairs.add(pair);
        counts[edge.kind]++;
        parent.set(root(edge.target), root(edge.source));
        if (edge.kind === "self" && edge.source !== edge.target)
          throw new Error("Invalid loop");
        if (
          edge.kind === "chain" &&
          Number(edge.target.slice(1)) !== Number(edge.source.slice(1)) + 1
        ) {
          throw new Error("Chain direction broken");
        }
      }
      expect(counts).toEqual(metadata.edgeKinds);
      expect(Object.values(counts).every((count) => count > 0)).toBe(true);
      expect(counts.self).toBe(2);
      expect(parallelCount).toBeGreaterThanOrEqual(2);
      expect(new Set(graph.nodes.map((node) => root(node.id))).size).toBe(7);
      expect(graph.edges.filter((edge) => edge.kind === "hub")).toHaveLength(
        nodeCount * 0.2 - 1,
      );
      const isolated = graph.nodes.filter((node) => node.role === "isolated");
      expect(isolated).toHaveLength(1);
      expect(
        graph.edges.some(
          (edge) =>
            edge.source === isolated[0].id || edge.target === isolated[0].id,
        ),
      ).toBe(false);
    },
  );

  it.each([
    null,
    {},
    { nodeCount: 101, seed: 42 },
    { nodeCount: "100", seed: 42 },
    ...[-1, 0.5, 4294967296, Number.NaN, Infinity, "42"].map((seed) => ({
      nodeCount: 100,
      seed,
    })),
  ])("rejects invalid boundary input %#", (input) => {
    expect(Effect.runSyncExit(generateWorkload(input))._tag).toBe("Failure");
  });
});
