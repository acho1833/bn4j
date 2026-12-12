import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, type Graph } from "../model";
import { type Direction, rankSimilarNeighbors, TraversalIndex } from ".";
import type { SimilarityResult } from "./similarity";

function graph(
  ids: string[],
  edges: [string, string, string, string?][],
): Graph {
  return Effect.runSync(
    decodeGraph({
      nodes: ids.map((id) => ({ id, labels: ["Person"], properties: {} })),
      relationships: edges.map(([id, source, target, type = "KNOWS"]) => ({
        id,
        source,
        target,
        type,
        properties: {},
      })),
    }),
  );
}
function complete(result: SimilarityResult) {
  expect(result.status).toBe("complete");
  if (result.status !== "complete") throw new Error(result.status);
  return result;
}
const outgoing = { direction: "outgoing" } as const;

describe("single source Jaccard similarity", () => {
  it("keeps analyst Ada/Grace label agreement out of structural scores", () => {
    const g = graph(
      ["Ada", "Grace", "neighbor"],
      [
        ["knows-1", "Ada", "neighbor"],
        ["knows-2", "Ada", "neighbor"],
      ],
    );
    const labeled: Graph = {
      ...g,
      nodes: g.nodes.map((n) => ({
        ...n,
        labels: n.id === "Ada" ? ["Person", "Employee"] : ["Person"],
      })),
    };
    const result = complete(
      rankSimilarNeighbors(new TraversalIndex(labeled), "Ada", ["Grace"], {
        direction: "outgoing",
        relationshipTypes: ["KNOWS"],
      }),
    );
    expect(result.sourceNeighborCount).toBe(1);
    expect(result.matches[0]).toMatchObject({
      nodeId: "Grace",
      score: 0,
      intersectionCount: 0,
      unionCount: 1,
      candidateNeighborCount: 0,
      sharedNeighbors: [],
    });
  });
  it("explains two shared out of three, deduplicates edges and preserves exact IDs", () => {
    const g = graph(
      ["s", "c", "x", "y", "z", "i"],
      [
        ["s", "s", "x"],
        ["duplicate", "s", "x"],
        ["sy", "s", "y"],
        ["cx", "c", "x"],
        ["cy", "c", "y"],
        ["cz", "c", "z"],
        ["ignored", "s", "z", "OTHER"],
      ],
    );
    const result = complete(
      rankSimilarNeighbors(new TraversalIndex(g), "s", ["s", "c", "c", "i"], {
        ...outgoing,
        relationshipTypes: ["KNOWS"],
        topK: 1,
      }),
    );
    expect(result).toMatchObject({
      scope: "loaded-snapshot",
      sourceNeighborCount: 2,
      evaluatedCandidates: 2,
      zeroOverlapCandidates: 1,
      truncated: true,
      omittedCandidates: 1,
      direction: "outgoing",
      relationshipTypes: ["KNOWS"],
    });
    expect(result.matches).toEqual([
      {
        nodeId: "c",
        score: 2 / 3,
        intersectionCount: 2,
        unionCount: 3,
        candidateNeighborCount: 3,
        sharedNeighbors: [
          {
            nodeId: "x",
            sourceRelationshipIds: ["duplicate", "s"],
            candidateRelationshipIds: ["cx"],
          },
          {
            nodeId: "y",
            sourceRelationshipIds: ["sy"],
            candidateRelationshipIds: ["cy"],
          },
        ],
      },
    ]);
  });

  it("handles asymmetry, loops, isolates, empty types and deterministic ties", () => {
    const g = graph(
      ["s", "c", "x", "i", "j"],
      [
        ["loop", "s", "s"],
        ["cs", "c", "s"],
        ["xs", "x", "s"],
      ],
    );
    const index = new TraversalIndex(g);
    const pool = ["x", "j", "s", "i", "c"];
    expect(
      complete(rankSimilarNeighbors(index, "s", pool, outgoing)).matches.map(
        (m) => [m.nodeId, m.score],
      ),
    ).toEqual([
      ["c", 1],
      ["x", 1],
      ["i", 0],
      ["j", 0],
    ]);
    expect(
      complete(
        rankSimilarNeighbors(index, "s", ["c"], { direction: "incoming" }),
      ).matches[0],
    ).toMatchObject({ score: 0, unionCount: 3 });
    expect(
      complete(rankSimilarNeighbors(index, "s", ["c"], { direction: "either" }))
        .matches[0],
    ).toMatchObject({ score: 1 / 3, intersectionCount: 1, unionCount: 3 });
    const empty = complete(rankSimilarNeighbors(index, "i", ["j"], outgoing));
    expect(empty.matches[0]).toMatchObject({
      score: 0,
      intersectionCount: 0,
      unionCount: 0,
    });
    expect(empty.zeroUnionScore).toBe(0);
    expect(
      complete(
        rankSimilarNeighbors(index, "s", ["c"], {
          ...outgoing,
          relationshipTypes: [],
        }),
      ).sourceNeighborCount,
    ).toBe(0);
    const reversed = new TraversalIndex({
      ...g,
      relationships: [...g.relationships].reverse(),
    });
    expect(
      rankSimilarNeighbors(reversed, "s", [...pool].reverse(), outgoing),
    ).toEqual(rankSimilarNeighbors(index, "s", pool, outgoing));
  });

  it("distinguishes empty pool, zero overlap, missing inputs and bounded/cancelled work", () => {
    const index = new TraversalIndex(
      graph(
        ["s", "c", "x"],
        [
          ["sx", "s", "x"],
          ["cx", "c", "x"],
        ],
      ),
    );
    expect(
      complete(rankSimilarNeighbors(index, "s", [], outgoing)),
    ).toMatchObject({ evaluatedCandidates: 0, matches: [], truncated: false });
    expect(
      rankSimilarNeighbors(index, "s", ["absent"], outgoing),
    ).toMatchObject({ status: "missing-input", nodeIds: ["absent"] });
    expect(rankSimilarNeighbors(index, "absent", [], outgoing).status).toBe(
      "missing-input",
    );
    expect(
      rankSimilarNeighbors(index, "s", ["c"], { ...outgoing, maxEdges: 1 }),
    ).toEqual({
      scope: "loaded-snapshot",
      inspectedEdges: 1,
      evaluatedCandidates: 0,
      status: "edge-limit",
    });
    expect(
      rankSimilarNeighbors(index, "s", ["c"], { ...outgoing, maxCandidates: 0 })
        .status,
    ).toBe("candidate-limit");
    for (const topK of [0, -1, 1.5, 1001, Number.NaN])
      expect(
        rankSimilarNeighbors(index, "s", [], { ...outgoing, topK }).status,
      ).toBe("invalid-options");
    expect(
      rankSimilarNeighbors(index, "s", ["c"], {
        ...outgoing,
        isCancelled: () => true,
      }).status,
    ).toBe("cancelled");
    let calls = 0;
    expect(
      rankSimilarNeighbors(index, "s", ["c"], {
        ...outgoing,
        isCancelled: () => ++calls > 4,
      }).status,
    ).toBe("cancelled");
    expect(
      complete(
        rankSimilarNeighbors(index, "s", ["c"], { ...outgoing, maxEdges: 2 }),
      ).matches[0].score,
    ).toBe(1);
  });

  it("matches independent set oracle on seeded multigraphs in every direction", () => {
    let seed = 22022;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 0x100000000) * n);
    };
    for (let run = 0; run < 60; run++) {
      const ids = Array.from({ length: 8 }, (_, i) => String(i));
      const g = graph(
        ids,
        Array.from({ length: 35 }, (_, i) => [
          String(i),
          String(next(8)),
          String(next(8)),
          next(2) ? "KNOWS" : "OTHER",
        ]),
      );
      for (const direction of [
        "incoming",
        "outgoing",
        "either",
      ] as Direction[]) {
        const types =
          run % 3 === 0 ? [] : run % 3 === 1 ? ["KNOWS"] : undefined;
        const neighbors = (id: string) =>
          new Set(
            g.relationships.flatMap((e) => {
              if (types && !types.includes(e.type)) return [];
              const result: string[] = [];
              if (direction !== "incoming" && e.source === id)
                result.push(e.target);
              if (direction !== "outgoing" && e.target === id)
                result.push(e.source);
              return result;
            }),
          );
        const source = ids[next(8)];
        const a = neighbors(source);
        const expected = ids
          .filter((id) => id !== source)
          .map((nodeId) => {
            const b = neighbors(nodeId);
            const shared = [...a].filter((id) => b.has(id)).sort();
            const unionCount = new Set([...a, ...b]).size;
            return {
              nodeId,
              score: unionCount ? shared.length / unionCount : 0,
              intersectionCount: shared.length,
              unionCount,
              shared,
            };
          })
          .sort((a, b) => b.score - a.score || (a.nodeId < b.nodeId ? -1 : 1))
          .slice(0, 3);
        const actual = complete(
          rankSimilarNeighbors(new TraversalIndex(g), source, ids, {
            direction,
            relationshipTypes: types,
            topK: 3,
          }),
        );
        expect(
          actual.matches.map(
            ({
              nodeId,
              score,
              intersectionCount,
              unionCount,
              sharedNeighbors,
            }) => ({
              nodeId,
              score,
              intersectionCount,
              unionCount,
              shared: sharedNeighbors.map((n) => n.nodeId),
            }),
          ),
        ).toEqual(expected);
      }
    }
  });

  it("records sparse and hub query time and observed heap without timing thresholds", () => {
    const ids = Array.from({ length: 10_000 }, (_, i) => String(i));
    for (const workload of ["sparse", "hub-leaf", "hub-source"] as const) {
      const g = graph(
        ids,
        ids
          .slice(1)
          .map((id, i) => [
            String(i),
            workload !== "sparse" ? "0" : String(i),
            id,
          ]),
      );
      const buildStart = performance.now();
      const index = new TraversalIndex(g);
      const buildMs = performance.now() - buildStart;
      const heapBefore = process.memoryUsage().heapUsed;
      const start = performance.now();
      const result = complete(
        rankSimilarNeighbors(index, workload === "hub-leaf" ? "1" : "0", ids, {
          direction: "either",
          topK: 10,
        }),
      );
      const queryMs = performance.now() - start;
      console.info(
        JSON.stringify({
          workload,
          nodes: ids.length,
          edges: g.relationships.length,
          buildMs,
          queryMs,
          heapBefore,
          heapAfter: process.memoryUsage().heapUsed,
          inspectedEdges: result.inspectedEdges,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        }),
      );
      expect(result.evaluatedCandidates).toBe(9_999);
      expect(result.matches.length).toBe(10);
      expect(result.inspectedEdges).toBe(19_998);
      if (workload === "hub-leaf") expect(result.matches[0].score).toBe(1);
      if (workload === "hub-source")
        expect(result.sourceNeighborCount).toBe(9_999);
    }
  });
});
