import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, type Graph, type GraphRelationship } from "../model";
import { representativeQuery } from "../model/fixture";
import {
  buildTimeModel,
  classifyRelationship,
  classifyTime,
  type TimeModel,
} from "./model";

const ms = (date: string) =>
  Date.parse(date.length === 11 ? `${date.slice(0, -1)}T00:00:00Z` : date);
function ready(result: ReturnType<typeof buildTimeModel>): TimeModel {
  if (result.kind !== "ready") throw Error(result.kind);
  return result;
}
function graphWith(values: readonly unknown[]): Graph {
  return {
    nodes: ["001", "1"].map((id) => ({ id, labels: [], properties: {} })),
    relationships: values.map((value, index) => ({
      id: String(index),
      source: "001",
      target: index === 2 ? "001" : "1",
      type: "KNOWS",
      properties: { date: value },
    })) as GraphRelationship[],
  };
}

describe("relationship event precision", () => {
  it("keeps year-only since=2020 and unknown representative records separate", () => {
    const graph = Effect.runSync(decodeGraph(representativeQuery));
    const model = ready(
      buildTimeModel(graph, {
        field: "since",
        granularity: "year",
        range: { start: ms("2020-01-01Z"), end: ms("2021-01-01Z") },
      }),
    );
    expect(model.matching.recordIds).toEqual(["parallel"]);
    expect(model.matching.uniqueNodes).toBe(2);
    expect(model.unknown.recordIds).toEqual(["001", "loop"]);
    expect(model.buckets).toHaveLength(1);
    expect(model.buckets[0].recordIds).toEqual(["parallel"]);
    expect(model.supportedGranularities).toEqual(["year"]);
    const fine = ready(
      buildTimeModel(graph, {
        field: "since",
        granularity: "month",
        range: model.range,
      }),
    );
    expect(fine.range).toEqual(model.range);
    expect(fine.buckets).toEqual([]);
    expect(fine.lowerPrecision.recordIds).toEqual(["parallel"]);
    expect(fine.matching.relationshipRecords).toBe(0);
    expect(fine.emptyBucketsImplyNoConnection).toBe(false);
    expect(
      ready(buildTimeModel(graph, { field: "since", granularity: "year" }))
        .matching.recordIds,
    ).toEqual(["001", "loop", "parallel"]);
  });

  it.each([undefined, null, ""])(
    "classifies missing %s as unknown",
    (value) => {
      expect(classifyTime(value)).toEqual({ kind: "unknown" });
    },
  );

  it.each([
    "2023-02-29",
    "2024-02-30",
    "2024-04-31",
    "2024-13",
    "0000",
    "2020-00-01",
    "2024-01-01T00:00:00",
    "2024-01-01T24:00:00Z",
    "2024-01-01T00:00:60Z",
    "2024-01-01T00:00:00-00:00",
    "2024-01-01T00:00:00+24:00",
    "2024-01-01T00:00:00+01:60",
    "2024-01-01T00:00:00.0001Z",
    " 2020",
    "2020 ",
    0,
    2020.5,
    1700000000000,
    NaN,
    true,
    [],
    {},
    new Date(),
  ])("rejects invalid or ambiguous value %s", (value) => {
    expect(classifyTime(value)).toEqual({ kind: "invalid" });
  });

  it("validates leap years and preserves source precision", () => {
    expect(classifyTime("2024-02-29")).toMatchObject({
      kind: "known",
      precision: "day",
      envelope: { start: ms("2024-02-29Z"), end: ms("2024-03-01Z") },
    });
    expect(classifyTime("1900-02-29").kind).toBe("invalid");
    expect(classifyTime("2000-02-29").kind).toBe("known");
    expect(classifyTime("0099-01-01")).toMatchObject({
      kind: "known",
      envelope: { start: ms("0099-01-01Z") },
    });
    expect(classifyTime("2024-02")).toMatchObject({
      precision: "month",
      envelope: { start: ms("2024-02-01Z"), end: ms("2024-03-01Z") },
    });
    expect(classifyTime(2020)).toEqual(classifyTime("2020"));
  });

  it("uses only own relationship properties, including unusual field names", () => {
    const record = {
      id: "r",
      source: "n",
      target: "n",
      type: "T",
      properties: Object.create({ date: "2024-01-01" }),
    };
    expect(classifyRelationship(record, "date").kind).toBe("unknown");
    expect(
      classifyRelationship(
        { ...record, properties: { ["__proto__"]: "2020" } },
        "__proto__",
      ),
    ).toMatchObject({ kind: "known", precision: "year" });
    expect(classifyRelationship(record, "toString").kind).toBe("unknown");
  });
});

describe("UTC buckets and range evidence", () => {
  it("retains wholly contained range results across supported granularities", () => {
    const graph: Graph = {
      nodes: [{ id: "n", labels: [], properties: {} }],
      relationships: ["2020", "2020-06-15"].map((date, index) => ({
        id: index === 0 ? "year" : "day",
        source: "n",
        target: "n",
        type: "T",
        properties: { date },
      })),
    };
    const range = { start: ms("2020-01-01Z"), end: ms("2021-01-01Z") };
    for (const granularity of ["year", "month", "week", "day"] as const) {
      const result = ready(
        buildTimeModel(graph, { field: "date", range, granularity }),
      );
      expect(result.supportedGranularities).toContain(granularity);
      expect(result.range).toEqual(range);
      expect(result.rangeResults).toEqual({
        recordIds: ["day", "year"],
        endpointIds: ["n"],
        relationshipRecords: 2,
        uniqueNodes: 1,
      });
      expect(result.matching.recordIds).toEqual(
        granularity === "year" ? ["day", "year"] : ["day"],
      );
      expect(result.lowerPrecision.recordIds).toEqual(
        granularity === "year" ? [] : ["year"],
      );
      expect(
        result.buckets.flatMap((bucket) => bucket.recordIds).sort(),
      ).toEqual(granularity === "year" ? ["day", "year"] : ["day"]);
    }
  });

  it("normalizes known offsets before bucketing and applies exact [start,end)", () => {
    const graph = graphWith([
      "2024-03-01T01:00:00+02:00",
      "2024-02-29T23:00:00Z",
      "2024-03-01T00:00:00Z",
      "2024-02-29T18:00:00-05:00",
    ]);
    const result = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "day",
        range: {
          start: ms("2024-02-29T23:00:00Z"),
          end: ms("2024-03-01T00:00:00Z"),
        },
      }),
    );
    expect(result.matching.recordIds).toEqual(["0", "1", "3"]);
    expect(result.rangeResults.recordIds).toEqual(["0", "1", "3"]);
    expect(result.matching.uniqueNodes).toBe(2);
    expect(result.outside.recordIds).toEqual(["2"]);
    expect(
      result.buckets.map((bucket) => [
        bucket.start,
        bucket.relationshipRecords,
      ]),
    ).toEqual([
      [ms("2024-02-29Z"), 3],
      [ms("2024-03-01Z"), 1],
    ]);
    expect(result.timeZone).toBe("UTC");
  });

  it("starts ISO weeks on Monday across a year boundary", () => {
    const result = ready(
      buildTimeModel(graphWith(["2020-12-31", "2021-01-03", "2021-01-04"]), {
        field: "date",
        granularity: "week",
      }),
    );
    expect(result.weekStartsOn).toBe("Monday");
    expect(
      result.buckets.map((bucket) => [
        bucket.start,
        bucket.end,
        bucket.relationshipRecords,
      ]),
    ).toEqual([
      [ms("2020-12-28Z"), ms("2021-01-04Z"), 2],
      [ms("2021-01-04Z"), ms("2021-01-11Z"), 1],
    ]);
  });

  it("separates partial dates instead of inventing a point or active span", () => {
    const graph = graphWith([
      "2020",
      "2020-02",
      "2020-02-29",
      "2020-02-29T12:00:00Z",
      "bad",
      null,
    ]);
    const result = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "year",
        range: { start: ms("2020-02-29T12:00:00Z"), end: ms("2020-03-01Z") },
      }),
    );
    expect(result.lowerPrecision.recordIds).toEqual(["0", "1", "2"]);
    expect(result.matching.recordIds).toEqual(["3"]);
    expect(result.rangeResults.recordIds).toEqual(["3"]);
    expect(result.invalid.recordIds).toEqual(["4"]);
    expect(result.unknown.recordIds).toEqual(["5"]);
    expect(result.supportedGranularities).toEqual([
      "day",
      "week",
      "month",
      "year",
    ]);
  });

  it("combines existing filters without collapsing parallel edges or loops or editing state", () => {
    const graph = graphWith(["2024-02-29", "2024-02-29", "2024-02-29", null]);
    const before = JSON.stringify(graph);
    const result = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "day",
        filter: { sourceId: "001", direction: "incoming" },
        range: { start: ms("2024-02-29Z"), end: ms("2024-03-01Z") },
      }),
    );
    expect(result.matching).toEqual({
      recordIds: ["2"],
      endpointIds: ["001"],
      relationshipRecords: 1,
      uniqueNodes: 1,
    });
    const all = ready(
      buildTimeModel(graph, { field: "date", granularity: "day" }),
    );
    expect(all.buckets[0].recordIds).toEqual(["0", "1", "2"]);
    expect(all.buckets[0].uniqueNodes).toBe(2);
    expect(JSON.stringify(graph)).toBe(before);
    expect(Object.isFrozen(all)).toBe(true);
    expect(Object.isFrozen(all.buckets[0].recordIds)).toBe(true);
    expect(Object.isFrozen(all.matching)).toBe(true);
    expect(
      ready(
        buildTimeModel(graph, {
          field: "date",
          granularity: "day",
          filter: { sourceId: "missing" },
        }),
      ).candidates.relationshipRecords,
    ).toBe(0);
    expect(
      ready(
        buildTimeModel(graph, {
          field: "date",
          granularity: "day",
          filter: { relationshipType: "OTHER" },
        }),
      ).buckets,
    ).toEqual([]);
  });

  it("partitions range evidence and keeps month precision separate from weeks", () => {
    const graph = graphWith([
      "2019",
      "2020",
      "2020-02",
      "2020-02-29",
      "2021",
      null,
      "invalid",
    ]);
    const result = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "week",
        range: { start: ms("2020-01-01Z"), end: ms("2021-01-01Z") },
      }),
    );
    expect(result.outside.recordIds).toEqual(["0", "4"]);
    expect(result.lowerPrecision.recordIds).toEqual(["1", "2"]);
    expect(result.matching.recordIds).toEqual(["3"]);
    expect(result.rangeResults.recordIds).toEqual(["1", "2", "3"]);
    const ids = [
      result.outside,
      result.lowerPrecision,
      result.matching,
      result.unknown,
      result.invalid,
    ].flatMap((group) => group.recordIds);
    expect(ids.sort()).toEqual(result.candidates.recordIds);
    expect(new Set(ids).size).toBe(ids.length);
    const months = ready(
      buildTimeModel(graphWith(["2020-02"]), {
        field: "date",
        granularity: "month",
      }),
    );
    expect(months.supportedGranularities).toEqual(["month", "year"]);
    expect(months.buckets[0]).toMatchObject({
      start: ms("2020-02-01Z"),
      end: ms("2020-03-01Z"),
      relationshipRecords: 1,
    });
  });

  it("keeps partial and touching envelopes out of shared range results at every granularity", () => {
    const graph = graphWith([
      "2020",
      "2020-02",
      "2020-03",
      "2020-03-01",
      "2020-04",
    ]);
    const range = { start: ms("2020-03-01Z"), end: ms("2020-04-01Z") };
    for (const granularity of ["day", "week", "month", "year"] as const) {
      const result = ready(
        buildTimeModel(graph, { field: "date", range, granularity }),
      );
      expect(result.rangeResults.recordIds).toEqual(["2", "3"]);
      expect(result.lowerPrecision.recordIds).toContain("0");
      expect(result.outside.recordIds).toEqual(["1", "4"]);
      const ids = [
        result.matching,
        result.lowerPrecision,
        result.outside,
        result.unknown,
        result.invalid,
      ].flatMap((group) => group.recordIds);
      expect(ids.sort()).toEqual(result.candidates.recordIds);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("shares filtered parallel IDs and loop endpoints and restores unknown and invalid on clear", () => {
    const graph = graphWith([
      "2020",
      "2020-06-15",
      "2020",
      null,
      "bad",
      "2019",
    ]);
    const filter = {
      sourceId: "001",
      direction: "outgoing",
      relationshipType: "KNOWS",
    } as const;
    const range = { start: ms("2020-01-01Z"), end: ms("2021-01-01Z") };
    const result = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "day",
        range,
        filter,
      }),
    );
    expect(result.rangeResults).toEqual({
      recordIds: ["0", "1", "2"],
      endpointIds: ["001", "1"],
      relationshipRecords: 3,
      uniqueNodes: 2,
    });
    expect(result.matching.recordIds).toEqual(["1"]);
    expect(result.lowerPrecision.recordIds).toEqual(["0", "2"]);
    expect(result.unknown.recordIds).toEqual(["3"]);
    expect(result.invalid.recordIds).toEqual(["4"]);
    expect(result.outside.recordIds).toEqual(["5"]);
    expect(result.buckets.flatMap((bucket) => bucket.recordIds)).toEqual(["1"]);
    expect(Object.isFrozen(result.rangeResults)).toBe(true);
    expect(Object.isFrozen(result.rangeResults.recordIds)).toBe(true);
    expect(Object.isFrozen(result.rangeResults.endpointIds)).toBe(true);
    const loop = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "day",
        range,
        filter: { ...filter, direction: "incoming" },
      }),
    );
    expect(loop.rangeResults).toEqual({
      recordIds: ["2"],
      endpointIds: ["001"],
      relationshipRecords: 1,
      uniqueNodes: 1,
    });
    const cleared = ready(
      buildTimeModel(graph, {
        field: "date",
        granularity: "day",
        range: null,
        filter,
      }),
    );
    expect(cleared.rangeResults).toEqual(cleared.candidates);
    expect(cleared.rangeResults.recordIds).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
    expect(cleared.unknown.recordIds).toEqual(["3"]);
    expect(cleared.invalid.recordIds).toEqual(["4"]);
    expect(cleared.lowerPrecision.recordIds).toEqual(["0", "2", "5"]);
    expect(
      ready(
        buildTimeModel(graph, {
          field: "date",
          granularity: "year",
          range,
          filter: { ...filter, relationshipType: "OTHER" },
        }),
      ).rangeResults.relationshipRecords,
    ).toBe(0);
    expect(
      ready(
        buildTimeModel(graph, {
          field: "date",
          granularity: "year",
          range,
          filter: { ...filter, sourceId: "missing" },
        }),
      ).rangeResults.relationshipRecords,
    ).toBe(0);
    expect(
      ready(
        buildTimeModel(graph, { field: "date", granularity: "day", filter }),
      ).rangeResults,
    ).toEqual(cleared.rangeResults);
  });

  it.each([
    { start: 1, end: 1 },
    { start: 2, end: 1 },
    { start: NaN, end: 3 },
    { start: 0, end: Infinity },
    { start: 0.1, end: 3 },
    { start: 0, end: 8.64e15 + 1 },
  ])("rejects invalid ranges %s", (range) => {
    expect(
      buildTimeModel(graphWith([]), {
        field: "date",
        granularity: "day",
        range,
      }),
    ).toEqual({ kind: "invalid-range" });
  });
});
