import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, emptyGraph, type Graph } from "./index";
import {
  type ProjectionDirection,
  type ProjectionFilter,
  projectLoadedGraph,
} from "./projection";

const raw = {
  nodes: [
    { id: "001", labels: ["Person"], properties: { name: "Ada" } },
    { id: "1", labels: ["Person"], properties: { name: "Grace" } },
    { id: "isolated", labels: ["Person"], properties: { name: "Ada" } },
    { id: "", labels: [], properties: { name: "Grace" } },
    { id: "__proto__", labels: [], properties: {} },
  ],
  relationships: [
    {
      id: "001",
      source: "001",
      target: "1",
      type: "KNOWS",
      properties: { year: 2020 },
    },
    {
      id: "2022",
      source: "001",
      target: "1",
      type: "KNOWS",
      properties: { year: 2022 },
    },
    {
      id: "2023",
      source: "1",
      target: "001",
      type: "KNOWS",
      properties: { year: 2023 },
    },
    { id: "self", source: "001", target: "001", type: "SELF", properties: {} },
    {
      id: "mentor",
      source: "1",
      target: "001",
      type: "MENTORS",
      properties: {},
    },
    { id: "", source: "", target: "__proto__", type: "", properties: {} },
  ],
} satisfies Graph;
const graph = Effect.runSync(decodeGraph(raw));
const scope = Object.freeze({
  partial: true,
  cursor: "more",
  request: "initial",
});
const snapshot = { graph, scope };
const ids = (values: readonly { readonly id: string }[]) =>
  values.map(({ id }) => id);

/** Independent raw-record oracle: no projected links, indexes or production helpers. */
function oracle(filter: ProjectionFilter) {
  const records = raw.relationships.filter((record) => {
    if (
      filter.relationshipType !== undefined &&
      filter.relationshipType !== record.type
    )
      return false;
    if (filter.sourceId === undefined) return true;
    if (!raw.nodes.some((node) => node.id === filter.sourceId)) return false;
    switch (filter.direction ?? "outgoing") {
      case "incoming":
        return record.target === filter.sourceId;
      case "both":
        return [record.source, record.target].includes(filter.sourceId);
      case "outgoing":
        return record.source === filter.sourceId;
    }
    return false;
  });
  const nodes = raw.nodes.filter((node) => {
    if (filter.sourceId === undefined && filter.relationshipType === undefined)
      return true;
    return (
      node.id === filter.sourceId ||
      records.some((record) => [record.source, record.target].includes(node.id))
    );
  });
  return {
    nodes: ids(nodes).sort(),
    records: ids(records).sort(),
    targets: [...new Set(records.map((record) => record.target))].sort(),
  };
}

describe("loaded graph projection", () => {
  it("shares KNOWS evidence, loaded counts and distinct original targets across source and clear", () => {
    const all = projectLoadedGraph(snapshot, { relationshipType: "KNOWS" });
    expect(all.representedRecordIds).toEqual(["001", "2022", "2023"]);
    expect(all.distinctTargetIds).toEqual(["001", "1"]);
    expect(all.counts).toEqual({
      loaded: { nodes: 5, relationshipRecords: 6, distinctTargets: 3 },
      visible: { nodes: 2, relationshipRecords: 3, distinctTargets: 2 },
    });
    const ada = projectLoadedGraph(snapshot, {
      sourceId: "001",
      direction: "outgoing",
      relationshipType: "KNOWS",
    });
    expect(ada.representedRecordIds).toEqual(["001", "2022"]);
    expect(ada.distinctTargetIds).toEqual(["1"]);
    expect(ada.counts.visible).toEqual({
      nodes: 2,
      relationshipRecords: 2,
      distinctTargets: 1,
    });
    expect(projectLoadedGraph(snapshot, { relationshipType: "KNOWS" })).toEqual(
      all,
    );
  });

  it("keeps reverse links separate and all parallel supporting records with their years", () => {
    const view = projectLoadedGraph(snapshot, { relationshipType: "KNOWS" });
    expect(view.links).toHaveLength(2);
    expect(
      view.links.map(({ source, target, type, recordIds }) => ({
        source,
        target,
        type,
        recordIds,
      })),
    ).toEqual([
      { source: "001", target: "1", type: "KNOWS", recordIds: ["001", "2022"] },
      { source: "1", target: "001", type: "KNOWS", recordIds: ["2023"] },
    ]);
    expect(
      view.links[0].records.map((record) => record.properties.year),
    ).toEqual([2020, 2022]);
    for (const link of view.links) {
      for (const record of link.records) {
        expect(record).toBe(
          graph.relationships.find(({ id }) => id === record.id),
        );
        expect(record.source).toBe(link.source);
        expect(record.target).toBe(link.target);
      }
    }
  });

  it.each(["outgoing", "incoming", "both"] as const)(
    "counts a SELF loop once for %s and keeps MENTORS separate",
    (direction) => {
      const self = projectLoadedGraph(snapshot, {
        sourceId: "001",
        direction,
        relationshipType: "SELF",
      });
      expect(self.representedRecordIds).toEqual(["self"]);
      expect(self.distinctTargetIds).toEqual(["001"]);
      expect(self.counts.visible).toEqual({
        nodes: 1,
        relationshipRecords: 1,
        distinctTargets: 1,
      });
      expect(
        projectLoadedGraph(snapshot, { relationshipType: "MENTORS" })
          .representedRecordIds,
      ).toEqual(["mentor"]);
    },
  );

  it("matches incoming and both without rewriting direction or interpreting targets as neighbors", () => {
    const incoming = projectLoadedGraph(snapshot, {
      sourceId: "001",
      direction: "incoming",
      relationshipType: "KNOWS",
    });
    expect(incoming.representedRecordIds).toEqual(["2023"]);
    expect(incoming.distinctTargetIds).toEqual(["001"]);
    expect(incoming.relationships[0].source).toBe("1");
    expect(
      projectLoadedGraph(snapshot, { sourceId: "001", direction: "both" })
        .representedRecordIds,
    ).toEqual(["001", "2022", "2023", "mentor", "self"]);
  });

  it("defines isolated, unmatched, absent and missing focus behavior", () => {
    expect(ids(projectLoadedGraph(snapshot).nodes)).toContain("isolated");
    const isolated = projectLoadedGraph(snapshot, { sourceId: "isolated" });
    expect(ids(isolated.nodes)).toEqual(["isolated"]);
    expect(isolated.relationships).toEqual([]);
    expect(isolated.sourceState).toBe("loaded");
    expect(
      ids(
        projectLoadedGraph(snapshot, {
          sourceId: "001",
          relationshipType: "unknown",
        }).nodes,
      ),
    ).toEqual(["001"]);
    const noMatches = projectLoadedGraph(snapshot, {
      relationshipType: "knows",
    });
    expect(noMatches.nodes).toEqual([]);
    expect(noMatches.counts.visible).toEqual({
      nodes: 0,
      relationshipRecords: 0,
      distinctTargets: 0,
    });
    const missing = projectLoadedGraph(snapshot, {
      sourceId: "Ada",
      direction: "both",
    });
    expect(missing.sourceState).toBe("missing");
    expect(missing.nodes).toEqual([]);
    expect(missing.relationships).toEqual([]);
    expect(projectLoadedGraph(snapshot, { direction: "incoming" })).toEqual(
      projectLoadedGraph(snapshot),
    );
    expect(
      projectLoadedGraph({ graph: emptyGraph, scope: undefined }).counts.loaded,
    ).toEqual({ nodes: 0, relationshipRecords: 0, distinctTargets: 0 });
  });

  it("uses exact opaque IDs and types, independent of repeated names or kind", () => {
    const view = projectLoadedGraph(snapshot, {
      sourceId: "",
      relationshipType: "",
    });
    expect(view.representedRecordIds).toEqual([""]);
    expect(ids(view.nodes)).toEqual(["", "__proto__"]);
    expect(
      projectLoadedGraph(snapshot, { sourceId: "1", relationshipType: "KNOWS" })
        .representedRecordIds,
    ).toEqual(["2023"]);
    expect(
      projectLoadedGraph(snapshot, { relationshipType: " KNOWS" })
        .relationships,
    ).toEqual([]);
  });

  it.each(["node", "relationship"] as const)(
    "retains a filtered-out %s selection, restores on clear, and distinguishes missing",
    (kind) => {
      const selection = { kind, id: "001" };
      const hidden = projectLoadedGraph(
        snapshot,
        { sourceId: "isolated" },
        selection,
      );
      expect(hidden.selection).toMatchObject({
        state: "filtered-out",
        selection,
      });
      expect(
        "selection" in hidden.selection && hidden.selection.selection,
      ).toBe(selection);
      const restored = projectLoadedGraph(snapshot, {}, selection);
      expect(restored.selection).toMatchObject({ state: "visible", selection });
      if (restored.selection.state === "visible") {
        expect(restored.selection.entity).toBe(
          (kind === "node" ? graph.nodes : graph.relationships).find(
            ({ id }) => id === "001",
          ),
        );
      }
      expect(
        projectLoadedGraph(snapshot, {}, { kind, id: "missing" }).selection
          .state,
      ).toBe("missing");
    },
  );

  it("preserves partial scope and input identities without mutating or freezing caller data", () => {
    const mutable = structuredClone(snapshot);
    const before = structuredClone(mutable);
    const view = projectLoadedGraph(mutable);
    expect(mutable).toEqual(before);
    expect(view.scope).toBe(mutable.scope);
    expect(view.basis).toBe("loaded-snapshot");
    expect(Object.isFrozen(mutable.scope)).toBe(false);
    expect(Object.isFrozen(mutable.graph.nodes[0])).toBe(false);
    for (const node of view.nodes)
      expect(node).toBe(mutable.graph.nodes.find(({ id }) => id === node.id));
    expect(Object.isFrozen(view.relationships)).toBe(true);
    expect(Object.isFrozen(view.links[0].records)).toBe(true);
    expect(Object.isFrozen(view.counts.visible)).toBe(true);
    expect(
      projectLoadedGraph({ graph, scope: { partial: false } }).scope,
    ).toEqual({ partial: false });
  });

  it("agrees with independent raw-record oracle across reordered input and filter combinations", () => {
    const directions: ProjectionDirection[] = ["outgoing", "incoming", "both"];
    for (let rotation = 0; rotation < graph.relationships.length; rotation++) {
      const reordered = {
        nodes: [...graph.nodes].reverse(),
        relationships: [
          ...graph.relationships.slice(rotation),
          ...graph.relationships.slice(0, rotation),
        ].reverse(),
      };
      for (const sourceId of [
        undefined,
        "001",
        "1",
        "isolated",
        "",
        "__proto__",
        "missing",
      ]) {
        for (const direction of directions) {
          for (const relationshipType of [
            undefined,
            "KNOWS",
            "SELF",
            "MENTORS",
            "",
            "knows",
          ]) {
            const filter = { sourceId, direction, relationshipType };
            const expected = oracle(filter);
            const view = projectLoadedGraph(
              { graph: reordered, scope },
              filter,
            );
            expect(ids(view.nodes)).toEqual(expected.nodes);
            expect(view.representedRecordIds).toEqual(expected.records);
            expect(view.distinctTargetIds).toEqual(expected.targets);
            expect(view.counts.visible).toEqual({
              nodes: expected.nodes.length,
              relationshipRecords: expected.records.length,
              distinctTargets: expected.targets.length,
            });
            expect(view.links.flatMap((link) => link.recordIds).sort()).toEqual(
              expected.records,
            );
            expect(view).toEqual(projectLoadedGraph(snapshot, filter));
          }
        }
      }
    }
  });
});
