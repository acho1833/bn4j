import { describe, expect, it } from "vitest";
import type { GraphRelationship } from "../model";
import { RelationshipGroups } from "./relationship-groups";

const edge = (id: string, source: string, target: string, type = "ANY") =>
  Object.freeze({
    id,
    source,
    target,
    type,
    properties: Object.freeze({ arbitrary: ["payload"] }),
  });

// Deliberately slow, independent oracle: no canonical keys or index maps.
function verify(records: readonly GraphRelationship[]) {
  const index = new RelationshipGroups(records);
  const remaining = new Set(records);
  const firsts: GraphRelationship[] = [];
  for (const record of records) {
    if (!remaining.has(record)) continue;
    firsts.push(record);
    const expected = records.filter(
      (other) =>
        (record.source === other.source && record.target === other.target) ||
        (record.source === other.target && record.target === other.source),
    );
    const group = index.pair(record.source, record.target);
    expect(group).toBe(index.pair(record.target, record.source));
    expect(group?.relationships).toEqual(expected);
    expect(group?.relationshipCount).toBe(expected.length);
    expect(group).toBe(index.groups[firsts.length - 1]);
    const [a, b] = group?.endpoints ?? [];
    expect(group?.forwardCount).toBe(
      expected.filter((r) => a !== b && r.source === a).length,
    );
    expect(group?.reverseCount).toBe(
      expected.filter((r) => a !== b && r.source === b).length,
    );
    expect(group?.loopCount).toBe(
      expected.filter((r) => r.source === r.target).length,
    );
    expected.forEach((r, ordinal) => {
      expect(remaining.delete(r)).toBe(true);
      const location = index.relationship(r.id);
      expect(location?.group).toBe(group);
      expect(location?.ordinal).toBe(ordinal);
      expect(group?.relationships[ordinal]).toBe(r);
      expect(index.relationship(r.id)).toBe(location);
    });
  }
  expect(remaining.size).toBe(0);
  expect(index.groups.length).toBe(firsts.length);
  expect(
    index.groups.reduce((sum, group) => sum + group.relationshipCount, 0),
  ).toBe(records.length);
  for (const id of new Set(records.flatMap((r) => [r.source, r.target]))) {
    const incident = records.filter((r) => r.source === id || r.target === id);
    const neighbors = new Set(
      incident.map((r) => (r.source === id ? r.target : r.source)),
    );
    expect(index.counts(id)).toEqual({
      relationshipCount: incident.length,
      incomingCount: records.filter((r) => r.target === id).length,
      outgoingCount: records.filter((r) => r.source === id).length,
      loopCount: records.filter((r) => r.source === id && r.target === id)
        .length,
      neighborCount: neighbors.size,
    });
    expect(index.counts(id)).toBe(index.counts(id));
  }
  return index;
}

describe("RelationshipGroups", () => {
  it("handles empty input, single edges, and absent lookups", () => {
    const empty = verify([]);
    expect(empty.relationship("absent")).toBeUndefined();
    expect(empty.pair("", "")).toBeUndefined();
    expect(empty.counts("isolate")).toBeUndefined();
    verify([edge("single", "z", "a")]);
    verify([edge("loop", "", "")]);
  });

  it("retains mixed types, opposite directions, loops and interleaved order", () => {
    const records = Object.freeze([
      edge("z", "b", "a", "TYPE 1"),
      edge("loop2", "a", "a", "OTHER"),
      edge("a", "a", "b", "TYPE 2"),
      edge("other", "c", "b"),
      edge("loop1", "a", "a", "TYPE 1"),
      edge("m", "b", "a", "TYPE 1"),
    ]);
    const index = verify(records);
    expect(index.pair("a", "b")?.relationships.map((r) => r.id)).toEqual([
      "z",
      "a",
      "m",
    ]);
    expect(index.counts("a")).toEqual({
      relationshipCount: 5,
      incomingCount: 4,
      outgoingCount: 3,
      loopCount: 2,
      neighborCount: 2,
    });
    expect(Object.isFrozen(index.groups)).toBe(true);
    for (const group of index.groups) {
      expect(Object.isFrozen(group)).toBe(true);
      expect(Object.isFrozen(group.endpoints)).toBe(true);
      expect(Object.isFrozen(group.relationships)).toBe(true);
    }
    expect(records[0].properties.arbitrary).toEqual(["payload"]);
  });

  it("uses exact opaque IDs without delimiter, normalization or prototype collisions", () => {
    const ids = [
      "",
      "a|b",
      "b|c",
      "a",
      "c",
      "__proto__",
      "constructor",
      '"[,]\\\u0000',
      "é",
      "e\u0301",
      "🪨",
      "\ud800",
    ];
    verify(
      ids.flatMap((source, i) =>
        ids.flatMap((target, j) => [
          edge(`${i}:${j}:first`, source, target),
          edge(`${i}:${j}:second`, source, target, "different"),
        ]),
      ),
    );
  });

  it("agrees with independent oracle across deterministic small multigraphs", () => {
    let seed = 47;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let sample = 0; sample < 40; sample++) {
      verify(
        Array.from({ length: next() % 30 }, (_, i) =>
          edge(`${i}`, `${next() % 5}`, `${next() % 5}`, `${next() % 3}`),
        ),
      );
    }
  });

  it("returns shared groups and direct ordinals for 10,000 parallel records", () => {
    const records = Array.from({ length: 10_000 }, (_, i) =>
      edge(`${i}`, i % 2 ? "a" : "b", i % 2 ? "b" : "a"),
    );
    const index = new RelationshipGroups(records);
    expect(index.groups).toHaveLength(1);
    const group = index.groups[0];
    records.forEach((r, ordinal) => {
      expect(index.relationship(r.id)?.group).toBe(group);
      expect(index.relationship(r.id)?.ordinal).toBe(ordinal);
      expect(group.relationships[ordinal]).toBe(r);
    });
    expect(index.counts("a")?.relationshipCount).toBe(10_000);
    expect(index.counts("a")?.neighborCount).toBe(1);
  });

  it("counts 10,000 distinct neighbors and keeps old snapshots independent", () => {
    const records = Array.from({ length: 10_000 }, (_, i) =>
      edge(`${i}`, "hub", `neighbor:${i}`),
    );
    const before = new RelationshipGroups(records);
    const after = new RelationshipGroups([
      ...records,
      edge("new", "hub", "hub"),
    ]);
    expect(before.groups).toHaveLength(10_000);
    expect(before.counts("hub")?.neighborCount).toBe(10_000);
    expect(before.relationship("new")).toBeUndefined();
    expect(after.counts("hub")?.relationshipCount).toBe(10_001);
    expect(after.counts("hub")?.neighborCount).toBe(10_001);
    for (const r of records) {
      expect(before.relationship(r.id)?.ordinal).toBe(0);
      expect(before.pair(r.source, r.target)?.relationships[0]).toBe(r);
    }
  });
});
