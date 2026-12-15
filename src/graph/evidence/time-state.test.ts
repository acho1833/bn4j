import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, type Graph } from "../model";
import { projectLoadedGraph } from "../model/projection";
import { evidenceRows, loadedEvidence, loadedTimeEvidence } from "./state";

const graph = Effect.runSync(
  decodeGraph({
    nodes: ["a", "b", "c", "isolated"].map((id) => ({
      id,
      labels: [],
      properties: {},
    })),
    relationships: [
      ["year", "a", "b", 2020],
      ["start", "a", "b", "2020-01-01"],
      ["parallel", "a", "b", "2020-06-15"],
      ["loop", "a", "a", "2020-12-31"],
      ["end", "a", "c", "2021-01-01"],
      ["before", "a", "c", "2019-12-31"],
      ["unknown", "a", "c", null],
      ["invalid", "a", "c", "2020-02-30"],
      ["incoming", "c", "a", "2020-06-15"],
    ].map(([id, source, target, since]) => ({
      id,
      source,
      target,
      type: "KNOWS",
      properties: { since },
    })),
  }),
);
const withOther = Effect.runSync(
  decodeGraph({
    nodes: graph.nodes,
    relationships: [
      ...graph.relationships,
      {
        id: "other",
        source: "a",
        target: "c",
        type: "OTHER",
        properties: { since: "2020-01-01" },
      },
    ],
  }),
);
const filter = {
  sourceId: "a",
  direction: "outgoing",
  relationshipType: "KNOWS",
} as const;
const range = { start: Date.UTC(2020, 0, 1), end: Date.UTC(2021, 0, 1) };
const options = { field: "since", granularity: "day", range } as const;
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

describe("loaded time evidence consumer", () => {
  it.each(["day", "week", "month", "year"] as const)(
    "shares exact range records at %s granularity",
    (granularity) => {
      const before = JSON.stringify(withOther);
      const result = loadedTimeEvidence(withOther, "partial", filter, {
        ...options,
        granularity,
      });
      expect(result.kind).toBe("ready");
      if (result.kind !== "ready") throw new Error("Expected ready");
      const expected = ["loop", "parallel", "start", "year"];
      const view = result.projection;
      expect(view.representedRecordIds).toEqual(expected);
      expect(ids(view.relationships)).toEqual(expected);
      expect(view.links.flatMap((link) => link.recordIds).sort()).toEqual(
        expected,
      );
      expect(ids(evidenceRows(view.relationships, "records"))).toEqual(
        expected,
      );
      expect(ids(evidenceRows(view.relationships, "targets"))).toEqual(
        expected,
      );
      expect(ids(evidenceRows(view.relationships, "loops"))).toEqual(["loop"]);
      expect(view.counts).toEqual({
        loaded: { nodes: 4, relationshipRecords: 10, distinctTargets: 3 },
        visible: { nodes: 2, relationshipRecords: 4, distinctTargets: 2 },
      });
      expect(result.time.rangeResults.uniqueNodes).toBe(2);
      expect(result.time.range).toEqual(range);
      expect(result.time.unknown.recordIds).toEqual(["unknown"]);
      expect(result.time.invalid.recordIds).toEqual(["invalid"]);
      expect(result.time.lowerPrecision.recordIds).toEqual(
        granularity === "year" ? [] : ["year"],
      );
      expect(result.time.matching.recordIds).toEqual(
        granularity === "year" ? expected : ["loop", "parallel", "start"],
      );
      expect(view.scope).toBe("partial");
      for (const record of view.relationships)
        expect(record).toBe(
          withOther.relationships.find((r) => r.id === record.id),
        );
      expect(JSON.stringify(withOther)).toBe(before);
    },
  );

  it("resolves hidden selections from full graph and restores exact identity on clear", () => {
    for (const selection of [
      { kind: "relationship", id: "unknown" },
      { kind: "node", id: "c" },
    ] as const) {
      const hidden = loadedTimeEvidence(
        withOther,
        "scope",
        filter,
        options,
        selection,
      );
      const clear = loadedTimeEvidence(
        withOther,
        "scope",
        filter,
        { ...options, range: null },
        selection,
      );
      if (hidden.kind !== "ready" || clear.kind !== "ready")
        throw new Error("Expected ready");
      expect(hidden.projection.selection.state).toBe("filtered-out");
      expect(clear.projection).toEqual(
        loadedEvidence(withOther, "scope", filter, selection),
      );
      const entities =
        selection.kind === "node" ? withOther.nodes : withOther.relationships;
      for (const view of [hidden.projection, clear.projection]) {
        if (!("entity" in view.selection))
          throw new Error("Expected canonical entity");
        expect(view.selection.entity).toBe(
          entities.find((e) => e.id === selection.id),
        );
      }
    }
  });

  it("recomputes replacement membership, distinguishes missing, and rejects invalid range", () => {
    const replacement: Graph = { nodes: withOther.nodes, relationships: [] };
    const selection = { kind: "relationship", id: "year" } as const;
    const result = loadedTimeEvidence(
      replacement,
      "new",
      filter,
      options,
      selection,
    );
    if (result.kind !== "ready") throw new Error("Expected ready");
    expect(result.projection.relationships).toEqual([]);
    expect(result.projection.selection.state).toBe("missing");
    expect(result.projection.nodes.map((n) => n.id)).toEqual(["a"]);
    expect(result.projection.counts.loaded.relationshipRecords).toBe(0);
    const redated = Effect.runSync(
      decodeGraph({
        nodes: withOther.nodes,
        relationships: withOther.relationships.map((record) => ({
          ...record,
          properties: { since: "2022-01-01" },
        })),
      }),
    );
    const replaced = loadedTimeEvidence(
      redated,
      "new",
      filter,
      options,
      selection,
    );
    if (replaced.kind !== "ready") throw new Error("Expected ready");
    expect(replaced.projection.representedRecordIds).toEqual([]);
    expect(replaced.projection.selection.state).toBe("filtered-out");
    if (!("entity" in replaced.projection.selection))
      throw new Error("Expected canonical entity");
    expect(replaced.projection.selection.entity).toBe(
      redated.relationships.find((record) => record.id === "year"),
    );
    expect(
      withOther.relationships.find((record) => record.id === "year")?.properties
        .since,
    ).toBe(2020);
    expect(
      loadedTimeEvidence(withOther, "scope", filter, {
        ...options,
        range: { start: range.end, end: range.start },
      }),
    ).toEqual({ kind: "invalid-range" });
  });

  it("keeps isolated nodes, missing source behavior, and the no-time path", () => {
    const result = loadedTimeEvidence(withOther, "scope", {}, options);
    if (result.kind !== "ready") throw new Error("Expected ready");
    expect(ids(result.projection.nodes)).toEqual(["a", "b", "c", "isolated"]);
    const missing = loadedTimeEvidence(
      withOther,
      "scope",
      { sourceId: "absent" },
      options,
    );
    if (missing.kind !== "ready") throw new Error("Expected ready");
    expect(missing.projection.sourceState).toBe("missing");
    expect(missing.projection.nodes).toEqual([]);
    expect(loadedEvidence(withOther, "scope", {})).toEqual(
      projectLoadedGraph({ graph: withOther, scope: "scope" }),
    );
    const boundary = loadedTimeEvidence(withOther, "scope", filter, {
      ...options,
      range: { start: range.end, end: Date.UTC(2021, 0, 2) },
    });
    if (boundary.kind !== "ready") throw new Error("Expected ready");
    expect(boundary.projection.representedRecordIds).toEqual(["end"]);
    expect(boundary.time.rangeResults.uniqueNodes).toBe(2);
    expect(boundary.projection.counts.visible.distinctTargets).toBe(1);
  });

  it("preserves original incoming targets and counts a loop once", () => {
    for (const [direction, expected] of [
      ["incoming", ["incoming", "loop"]],
      ["both", ["incoming", "loop", "parallel", "start", "year"]],
    ] as const) {
      const result = loadedTimeEvidence(
        withOther,
        "scope",
        { ...filter, direction },
        options,
      );
      if (result.kind !== "ready") throw new Error("Expected ready");
      expect(result.projection.representedRecordIds).toEqual(expected);
      expect(result.projection.counts.visible.distinctTargets).toBe(
        direction === "incoming" ? 1 : 2,
      );
      expect(result.time.rangeResults.endpointIds).toEqual(
        direction === "incoming" ? ["a", "c"] : ["a", "b", "c"],
      );
      expect(result.time.rangeResults.uniqueNodes).toBe(
        direction === "incoming" ? 2 : 3,
      );
      expect(
        ids(evidenceRows(result.projection.relationships, "loops")),
      ).toEqual(["loop"]);
    }
  });
});
