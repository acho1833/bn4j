import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { compareNodes } from "../../../src/graph/inspector/comparison";
import { decodeGraph, type Graph } from "../../../src/graph/model";
import { projectLoadedGraph } from "../../../src/graph/model/projection";
import { generateFinanceWorkload } from "./generate";

const generate = (seed: number) =>
  Effect.runSync(generateFinanceWorkload({ seed }));

// Independent record scan: no generator constants, traversal or comparison helper.
function accounts(graph: Graph, supplier: string) {
  const records = graph.relationships.filter(
    (r) => r.type === "USES_ACCOUNT" && r.source === supplier,
  );
  return { records, targets: new Set(records.map((r) => r.target)) };
}

describe("finance-v1", () => {
  it("has exact counts, unique identities, valid labels, typed endpoints and checksum", () => {
    const { graph, metadata } = generate(42);
    expect(graph.nodes).toHaveLength(20000);
    expect(graph.relationships).toHaveLength(40000);
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    expect(nodes.size).toBe(20000);
    expect(new Set(graph.relationships.map((r) => r.id)).size).toBe(40000);
    const counts: Record<string, number> = {};
    for (const n of graph.nodes) {
      expect(n.id).toMatch(/^[SAP]-\d{3,5}$/);
      expect(n.properties.key).toBe(n.id);
      expect(n.properties.synthetic).toBe(true);
      expect(n.labels).toHaveLength(1);
      counts[n.labels[0]] = (counts[n.labels[0]] ?? 0) + 1;
      if (n.labels[0] === "Payment") {
        expect(n.properties.amountCents).toBeGreaterThanOrEqual(100);
        expect(n.properties.amountCents).toBeLessThanOrEqual(1000000);
        expect(Number.isInteger(n.properties.amountCents)).toBe(true);
        expect(n.properties.date).toMatch(/^2024-\d{2}-\d{2}$/);
        expect(
          new Date(`${n.properties.date}T00:00:00.000Z`)
            .toISOString()
            .slice(0, 10),
        ).toBe(n.properties.date);
      }
    }
    expect(counts).toEqual({ Supplier: 10000, Account: 4000, Payment: 6000 });
    const signatures: Record<string, readonly string[]> = {
      USES_ACCOUNT: ["Supplier", "Account"],
      MAKES_PAYMENT: ["Supplier", "Payment"],
      PAID_TO: ["Payment", "Account"],
      RELATED_TO: ["Supplier", "Supplier"],
    };
    const types: Record<string, number> = {};
    for (const r of graph.relationships) {
      expect(r.id).toMatch(/^R-\d{3,5}$/);
      expect(r.properties.key).toBe(r.id);
      expect(nodes.has(r.source) && nodes.has(r.target)).toBe(true);
      expect([
        nodes.get(r.source)?.labels[0],
        nodes.get(r.target)?.labels[0],
      ]).toEqual(signatures[r.type]);
      types[r.type] = (types[r.type] ?? 0) + 1;
    }
    expect(types).toEqual({
      USES_ACCOUNT: 20000,
      MAKES_PAYMENT: 12000,
      PAID_TO: 7997,
      RELATED_TO: 3,
    });
    expect(metadata.relationshipTypes).toEqual(types);
    expect(metadata.totals).toEqual({
      suppliers: 10000,
      accounts: 4000,
      payments: 6000,
      nodes: 20000,
      relationships: 40000,
    });
    expect(metadata.version).toBe("finance-v1");
    expect(metadata.seed).toBe(42);
    expect(metadata.checksum).toBe(
      createHash("sha256").update(JSON.stringify(graph), "utf8").digest("hex"),
    );
  });

  it.each([0, 42, 4294967295])(
    "keeps independent reserved answers and witnesses for seed %i",
    (seed) => {
      const { graph } = generate(seed);
      const reserved = new Set(["S-001", "S-002", "A-007", "A-008"]);
      const incident = graph.relationships.filter(
        (r) => reserved.has(r.source) || reserved.has(r.target),
      );
      expect(
        incident.map(({ id, source, target, type }) => [
          id,
          source,
          target,
          type,
        ]),
      ).toEqual([
        ["R-001", "S-001", "A-007", "USES_ACCOUNT"],
        ["R-002", "S-001", "A-007", "USES_ACCOUNT"],
        ["R-003", "S-001", "A-008", "USES_ACCOUNT"],
        ["R-004", "S-002", "A-007", "USES_ACCOUNT"],
      ]);
      const a = accounts(graph, "S-001");
      const b = accounts(graph, "S-002");
      expect([...a.targets]).toEqual(["A-007", "A-008"]);
      expect([...b.targets]).toEqual(["A-007"]);
      const shared = [...a.targets].filter((id) => b.targets.has(id));
      expect(shared).toEqual(["A-007"]);
      expect(shared.length / new Set([...a.targets, ...b.targets]).size).toBe(
        0.5,
      );
      expect(a.records).toHaveLength(3);
      expect(b.records).toHaveLength(1);
      expect(
        graph.nodes.find((n) => n.id === "S-001")?.properties.caption,
      ).toBe(graph.nodes.find((n) => n.id === "S-002")?.properties.caption);
      expect(
        graph.relationships.filter(
          (r) => r.target === "S-001" || r.target === "S-002",
        ),
      ).toEqual([]);
      expect(
        graph.relationships.filter((r) => r.target === "A-007"),
      ).toHaveLength(3);
      expect(
        graph.relationships.some(
          (r) => r.source === "S-10000" || r.target === "S-10000",
        ),
      ).toBe(false);
      expect(accounts(graph, "S-003").targets.size).toBeGreaterThanOrEqual(500);
      for (const [source, target] of [
        ["S-004", "S-005"],
        ["S-005", "S-004"],
        ["S-006", "S-006"],
      ])
        expect(
          graph.relationships.some(
            (r) =>
              r.source === source &&
              r.target === target &&
              r.type === "RELATED_TO",
          ),
        ).toBe(true);
    },
  );

  it("reproduces the full output without shared state and varies seeded background", () => {
    const first = generate(42);
    const different = generate(43);
    expect(generate(42)).toEqual(first);
    expect(different.metadata.checksum).not.toBe(first.metadata.checksum);
    expect(different.graph.relationships.slice(0, 504)).toEqual(
      first.graph.relationships.slice(0, 504),
    );
    expect(different.graph.relationships.slice(504, 20000)).not.toEqual(
      first.graph.relationships.slice(504, 20000),
    );
    expect(
      different.graph.nodes.filter((n) => n.labels[0] === "Payment"),
    ).not.toEqual(first.graph.nodes.filter((n) => n.labels[0] === "Payment"));
  });

  it("preserves both parallel identities through the current workspace model and projection", () => {
    const graph = Effect.runSync(decodeGraph(generate(42).graph));
    expect(graph.relationships).toHaveLength(40000);
    const projected = projectLoadedGraph(
      { graph, scope: "synthetic-finance" },
      { sourceId: "S-001", relationshipType: "USES_ACCOUNT" },
    );
    expect(projected.counts.visible).toEqual({
      nodes: 3,
      relationshipRecords: 3,
      distinctTargets: 2,
    });
    expect(
      projected.links.find((link) => link.target === "A-007")?.recordIds,
    ).toEqual(["R-001", "R-002"]);
    const comparison = compareNodes(graph, "S-001", "S-002", {
      direction: "outgoing",
      relationshipTypes: ["USES_ACCOUNT"],
    });
    expect(comparison.status).toBe("complete");
    if (comparison.status !== "complete")
      throw new Error("Comparison unavailable");
    expect(comparison.value.neighbors).toEqual({
      common: [
        {
          nodeId: "A-007",
          aRelationshipIds: ["R-001", "R-002"],
          bRelationshipIds: ["R-004"],
        },
      ],
      aOnly: [
        { nodeId: "A-008", aRelationshipIds: ["R-003"], bRelationshipIds: [] },
      ],
      bOnly: [],
      aCount: 2,
      bCount: 1,
      aRelationshipCount: 3,
      bRelationshipCount: 1,
    });
  });

  it.each([
    null,
    {},
    { seed: "42" },
    { seed: -1 },
    { seed: 0.5 },
    { seed: 4294967296 },
    { seed: NaN },
    { seed: Infinity },
    { seed: 1, extra: true },
  ])("rejects invalid boundary input %#", (input) => {
    expect(Effect.runSyncExit(generateFinanceWorkload(input))._tag).toBe(
      "Failure",
    );
  });

  it("runs the example without a file destination and rejects malformed CLI seeds", () => {
    const result = spawnSync(
      process.execPath,
      ["benchmarks/fixtures/finance/cli.ts", "42"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      version: "finance-v1",
      seed: 42,
      totals: { nodes: 20000, relationships: 40000 },
    });
    expect(JSON.parse(result.stderr).generationMs).toBeGreaterThan(0);
    const invalid = spawnSync(
      process.execPath,
      ["benchmarks/fixtures/finance/cli.ts", "0x2a"],
      { encoding: "utf8" },
    );
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe("");
  });
});
