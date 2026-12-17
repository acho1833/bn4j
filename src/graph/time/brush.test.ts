import { describe, expect, it } from "vitest";
import { loadedTimeEvidence } from "../evidence/state";
import {
  brushPoint,
  brushRange,
  floorBoundary,
  keyboardRange,
  nextBoundary,
} from "./brush";
import { emptyTimeControls, updateTimeControls } from "./controls-state";

const at = (text: string) => Date.parse(`${text}T00:00:00Z`);
const range = (start: string, end: string) => ({
  start: at(start),
  end: at(end),
});
const extent = range("2020-01-01", "2021-01-01");

describe("calendar brush", () => {
  it("moves padded month grips from the contained day without a tiny-movement jump (seed 7164291)", () => {
    const limits = range("2024-01-01", "2024-05-01");
    for (const [start, end, down, drop, expected, key] of [
      ["2024-03-31", "2024-04-01", 915, 595, "2024-02-29", "ArrowLeft"],
      ["2024-03-01", "2024-03-02", 595, 915, "2024-04-01", "ArrowRight"],
    ] as const) {
      const original = range(start, end);
      const anchor = brushPoint(down, 0, 1210, limits);
      expect(anchor < original.start || anchor >= original.end).toBe(true);
      for (const dx of [-1, 0, 1])
        expect(
          brushRange(
            "move",
            original,
            anchor,
            brushPoint(down + dx, 0, 1210, limits),
            limits,
            "month",
          ),
        ).toEqual(original);
      const moved = brushRange(
        "move",
        original,
        anchor,
        brushPoint(drop, 0, 1210, limits),
        limits,
        "month",
      );
      expect(moved.start).toBe(at(expected));
      expect(moved.end - moved.start).toBe(86_400_000);
      expect(moved).toEqual(
        keyboardRange("move", original, key, limits, "month"),
      );
    }
  });
  it("rebases padded year grips while retaining displacement across year rollover", () => {
    const limits = range("2022-01-01", "2027-01-01");
    const width = (limits.end - limits.start) / 86_400_000;
    for (const [start, end, anchorDate, dropDate, expected, key] of [
      [
        "2024-12-31",
        "2025-01-01",
        "2025-01-02",
        "2024-01-02",
        "2023-12-31",
        "ArrowLeft",
      ],
      [
        "2024-01-01",
        "2024-01-02",
        "2023-12-31",
        "2024-12-31",
        "2025-01-01",
        "ArrowRight",
      ],
    ] as const) {
      const original = range(start, end);
      const x = (date: string) => (at(date) - limits.start) / 86_400_000;
      const anchor = brushPoint(x(anchorDate), 0, width, limits);
      expect(
        brushRange(
          "move",
          original,
          anchor,
          original.start + 43_200_000,
          limits,
          "year",
        ),
      ).toEqual(original);
      for (const dx of [-0.01, 0, 0.01])
        expect(
          brushRange(
            "move",
            original,
            anchor,
            brushPoint(x(anchorDate) + dx, 0, width, limits),
            limits,
            "year",
          ),
        ).toEqual(original);
      const moved = brushRange(
        "move",
        original,
        anchor,
        brushPoint(x(dropDate), 0, width, limits),
        limits,
        "year",
      );
      expect(moved).toEqual({
        start: at(expected),
        end: at(expected) + 86_400_000,
      });
      expect(moved).toEqual(
        keyboardRange("move", original, key, limits, "year"),
      );
    }
  });
  it("drags March 31 to February 29 with keyboard parity (seed 7164286)", () => {
    const limits = range("2024-01-01", "2024-05-01");
    const original = range("2024-03-31", "2024-04-01");
    const anchor = brushPoint(905, 0, 1210, limits);
    const point = brushPoint(595, 0, 1210, limits);
    expect(anchor).toBe(at("2024-03-31") + 43_200_000);
    expect(point).toBe(at("2024-02-29") + 43_200_000);
    const moved = brushRange("move", original, anchor, point, limits, "month");
    expect(moved).toEqual(range("2024-02-29", "2024-03-01"));
    expect(moved.end - moved.start).toBe(86_400_000);
    expect(moved).toEqual(
      keyboardRange("move", original, "ArrowLeft", limits, "month"),
    );
  });
  it("moves March 31 into February rather than remaining in March (seed 7164285)", () => {
    expect(
      keyboardRange(
        "move",
        range("2024-03-31", "2024-04-01"),
        "ArrowLeft",
        range("2024-01-01", "2024-05-01"),
        "month",
      ),
    ).toEqual(range("2024-02-29", "2024-03-01"));
  });
  it.each([
    ["2023-03-31", "2023-02-28", "month", "2023-02-28"],
    ["2024-01-31", "2024-02-29", "month", "2024-02-29"],
    ["2024-02-29", "2024-03-31", "month", "2024-03-29"],
    ["2024-03-15", "2024-02-20", "month", "2024-02-15"],
    ["2024-03-15", "2024-03-31", "month", "2024-03-15"],
    ["2024-02-29", "2025-02-28", "year", "2025-02-28"],
    ["2024-02-29", "2023-02-28", "year", "2023-02-28"],
    ["2024-03-31", "2024-03-24", "week", "2024-03-24"],
    ["2024-03-31", "2024-04-01", "day", "2024-04-01"],
  ] as const)(
    "drags a one-day range from %s into %s at %s grain to %s",
    (start, destination, size, expected) => {
      const original = { start: at(start), end: at(start) + 86_400_000 };
      const limits = range("2022-01-01", "2026-01-01");
      expect(
        brushRange(
          "move",
          original,
          original.start + 43_200_000,
          at(destination) + 43_200_000,
          limits,
          size,
        ),
      ).toEqual({ start: at(expected), end: at(expected) + 86_400_000 });
    },
  );
  it("clamps calendar pointer movement to both extent edges", () => {
    const original = range("2024-03-31", "2024-04-01");
    const limits = range("2024-03-15", "2024-04-15");
    for (const [point, expected] of [
      [limits.start, range("2024-03-31", "2024-04-01")],
      [limits.end, range("2024-04-14", "2024-04-15")],
    ] as const)
      expect(
        brushRange("move", original, original.start, point, limits, "month"),
      ).toEqual(expected);
    expect(
      brushRange(
        "move",
        original,
        original.start,
        at("2024-02-29"),
        limits,
        "month",
      ),
    ).toEqual(range("2024-03-15", "2024-03-16"));
  });
  it.each([
    ["2023-03-31", "ArrowLeft", "month", "2023-02-28"],
    ["2024-01-31", "ArrowRight", "month", "2024-02-29"],
    ["2023-01-31", "ArrowUp", "month", "2023-02-28"],
    ["2024-05-31", "ArrowDown", "month", "2024-04-30"],
    ["2024-02-29", "ArrowRight", "year", "2025-02-28"],
    ["2024-02-29", "ArrowLeft", "year", "2023-02-28"],
    ["2024-12-31", "ArrowRight", "month", "2025-01-31"],
    ["2024-01-31", "ArrowLeft", "month", "2023-12-31"],
    ["2024-03-15", "ArrowLeft", "month", "2024-02-15"],
    ["2024-01-15", "ArrowRight", "month", "2024-02-15"],
    ["2024-03-31", "ArrowLeft", "week", "2024-03-24"],
    ["2024-03-31", "ArrowRight", "day", "2024-04-01"],
  ] as const)(
    "moves %s %s by %s to %s while retaining duration",
    (start, key, size, expected) => {
      const original = { start: at(start), end: at(start) + 3 * 86_400_000 };
      expect(
        keyboardRange(
          "move",
          original,
          key,
          range("2022-01-01", "2026-01-01"),
          size,
        ),
      ).toEqual({
        start: at(expected),
        end: at(expected) + 3 * 86_400_000,
      });
    },
  );
  it("limits calendar movement by both extents and retains Home/End width", () => {
    const original = range("2024-03-31", "2024-04-03");
    const limits = range("2024-03-15", "2024-04-15");
    for (const key of ["ArrowLeft", "Home"])
      expect(keyboardRange("move", original, key, limits, "month")).toEqual(
        range("2024-03-15", "2024-03-18"),
      );
    for (const key of ["ArrowRight", "End"])
      expect(keyboardRange("move", original, key, limits, "month")).toEqual(
        range("2024-04-12", "2024-04-15"),
      );
  });
  it("rechecks QA fixture membership after the original March 31 ArrowLeft", () => {
    const graph = {
      nodes: ["A", "B", "C"].map((id) => ({
        id,
        labels: ["Person"],
        properties: { name: id + 7164285 },
      })),
      relationships: [
        ["a", "B", "2024-03-31"],
        ["b", "B", "2024-02-29"],
        ["c", "C", "2024-03-02"],
        ["d", "A", "2024-01-31"],
        ["e", "B", "2024-04-10"],
      ].map(([id, target, since]) => ({
        id,
        source: "A",
        target,
        type: "KNOWS",
        properties: { since },
      })),
    };
    const original = range("2024-03-31", "2024-04-01");
    const moved = keyboardRange(
      "move",
      original,
      "ArrowLeft",
      range("2024-01-01", "2024-05-01"),
      "month",
    );
    expect(moved).toEqual(range("2024-02-29", "2024-03-01"));
    const dragged = brushRange(
      "move",
      original,
      brushPoint(905, 0, 1210, range("2024-01-01", "2024-05-01")),
      brushPoint(595, 0, 1210, range("2024-01-01", "2024-05-01")),
      range("2024-01-01", "2024-05-01"),
      "month",
    );
    const padded = brushRange(
      "move",
      original,
      brushPoint(915, 0, 1210, range("2024-01-01", "2024-05-01")),
      brushPoint(595, 0, 1210, range("2024-01-01", "2024-05-01")),
      range("2024-01-01", "2024-05-01"),
      "month",
    );
    expect(padded).toEqual(range("2024-02-29", "2024-03-01"));
    expect(padded.end - padded.start).toBe(86_400_000);
    for (const [selectedRange, ids, state] of [
      [original, ["a"], "visible"],
      [moved, ["b"], "filtered-out"],
      [dragged, ["b"], "filtered-out"],
      [padded, ["b"], "filtered-out"],
    ] as const) {
      const result = loadedTimeEvidence(
        graph,
        "synthetic",
        { sourceId: "A", direction: "outgoing", relationshipType: "KNOWS" },
        { field: "since", granularity: "month", range: selectedRange },
        { kind: "relationship", id: "a" },
      );
      if (result.kind !== "ready") throw new Error("Expected ready");
      expect(result.projection.representedRecordIds).toEqual(ids);
      expect(
        result.projection.relationships.map((record) => record.id),
      ).toEqual(ids);
      expect(result.time.rangeResults.recordIds).toEqual(ids);
      expect(result.projection.selection.state).toBe(state);
      if (!("entity" in result.projection.selection))
        throw new Error("Expected canonical selection");
      expect(result.projection.selection.entity).toBe(graph.relationships[0]);
      expect(result.time.buckets.map((bucket) => bucket.recordIds)).toEqual([
        ["d"],
        ["b"],
        ["a", "c"],
        ["e"],
      ]);
    }
  });
  it("resizes from the original boundary for grips on either side in both directions", () => {
    const pixel = (extent.end - extent.start) / 400;
    for (const original of [
      range("2020-02-01", "2020-03-01"),
      range("2020-02-13", "2020-06-19"),
    ])
      for (const size of ["day", "month"] as const)
        for (const part of ["start", "end"] as const)
          for (const offset of [-8, 8])
            for (const direction of [-1, 1]) {
              const anchor = original[part] + offset * pixel;
              const result = brushRange(
                part,
                original,
                anchor,
                anchor + direction * pixel,
                extent,
                size,
              );
              const centered = brushRange(
                part,
                original,
                original[part],
                original[part] + direction * pixel,
                extent,
                size,
              );
              expect(result).toEqual(centered);
              expect(
                direction * (result[part] - original[part]),
              ).toBeGreaterThanOrEqual(0);
              expect(result[part === "start" ? "end" : "start"]).toBe(
                original[part === "start" ? "end" : "start"],
              );
            }
  });
  it("preserves manual month offsets and clamps displaced edges", () => {
    const original = range("2020-02-13", "2020-03-19");
    for (const part of ["start", "end"] as const) {
      const anchor = at("2020-06-10");
      expect(
        brushRange(part, original, anchor, anchor, extent, "month"),
      ).toEqual(original);
      const result = brushRange(
        part,
        original,
        anchor,
        anchor + 31 * 86_400_000,
        extent,
        "month",
      );
      expect(result[part === "start" ? "end" : "start"]).toBe(
        original[part === "start" ? "end" : "start"],
      );
    }
    expect(
      brushRange(
        "start",
        original,
        at("2020-02-20"),
        extent.start,
        extent,
        "day",
      ).start,
    ).toBe(extent.start);
    expect(
      brushRange("end", original, at("2020-03-10"), extent.end, extent, "day")
        .end,
    ).toBe(extent.end);
  });
  it("retains arbitrary bounds when an edge is grabbed without moving", () => {
    const original = range("2020-02-13", "2020-03-19");
    for (const part of ["start", "end"] as const) {
      expect(
        brushRange(
          part,
          original,
          original[part],
          original[part],
          extent,
          "month",
        ),
      ).toEqual(original);
    }
  });
  it("creates identical forward and reversed leap-day intervals", () => {
    const a = at("2020-02-29");
    const b = at("2020-03-02");
    expect(brushRange("create", extent, a, b, extent, "day")).toEqual(
      range("2020-02-29", "2020-03-03"),
    );
    expect(brushRange("create", extent, b, a, extent, "day")).toEqual(
      brushRange("create", extent, a, b, extent, "day"),
    );
  });
  it("uses UTC Mondays and real month/year boundaries", () => {
    expect(floorBoundary(at("2020-03-01"), "week")).toBe(at("2020-02-24"));
    expect(nextBoundary(at("2020-02-29"), "month")).toBe(at("2020-03-01"));
    expect(nextBoundary(at("2020-06-01"), "year")).toBe(at("2021-01-01"));
  });
  it("creates a nonempty interval at the exact right edge of a single bucket", () => {
    const single = range("2020-02-29", "2020-03-01");
    expect(
      brushRange("create", single, single.end, single.end, single, "day"),
    ).toEqual(single);
  });
  it("moves arbitrary manual bounds without silently snapping them", () => {
    const original = range("2020-02-13", "2020-03-19");
    expect(
      brushRange(
        "move",
        original,
        at("2020-03-10"),
        at("2020-04-10"),
        extent,
        "month",
      ),
    ).toEqual(range("2020-03-15", "2020-04-19"));
    expect(
      keyboardRange("move", original, "ArrowRight", extent, "month"),
    ).toEqual(
      brushRange(
        "move",
        original,
        at("2020-02-01"),
        at("2020-03-01"),
        extent,
        "month",
      ),
    );
  });
  it("clamps movement and crossing handles while retaining positive intervals", () => {
    const original = range("2020-02-01", "2020-03-01");
    expect(
      brushRange("start", original, 0, at("2020-12-01"), extent, "month"),
    ).toEqual(range("2020-02-29", "2020-03-01"));
    expect(
      brushRange("end", original, 0, at("2020-01-01"), extent, "month"),
    ).toEqual(range("2020-02-01", "2020-02-02"));
    expect(keyboardRange("move", original, "End", extent, "year")).toEqual(
      range("2020-12-03", "2021-01-01"),
    );
    expect(keyboardRange("start", original, "End", extent, "day")?.start).toBe(
      at("2020-02-29"),
    );
    expect(keyboardRange("end", original, "Home", extent, "day")?.end).toBe(
      at("2020-02-02"),
    );
  });
  it("maps sparse millennia in constant space and clamps pointer coordinates", () => {
    const sparse = range("0001-01-01", "9999-12-31");
    expect(brushPoint(-50, 0, 100, sparse)).toBe(sparse.start);
    expect(brushPoint(150, 0, 100, sparse)).toBe(sparse.end);
    expect(brushPoint(50, 0, 0, sparse)).toBe(sparse.start);
    expect(keyboardRange("move", extent, "Tab", sparse, "day")).toBeNull();
  });
});

describe("atomic brush action", () => {
  it("updates both editable dates and shared membership range in one action", () => {
    const state = { ...emptyTimeControls, field: "since" };
    const next = updateTimeControls(state, { type: "range", range: extent });
    expect(next).toMatchObject({
      start: "2020-01-01",
      end: "2021-01-01",
      range: extent,
      error: null,
    });
    expect(
      updateTimeControls(next, { type: "granularity", granularity: "day" })
        .range,
    ).toBe(next.range);
    expect(updateTimeControls(next, { type: "clear" })).toMatchObject({
      start: "",
      end: "",
      range: null,
    });
  });
  it("rejects unordered, invalid, non-day, unsupported and fieldless ranges atomically", () => {
    const state = { ...emptyTimeControls, field: "since" };
    for (const invalid of [
      { start: NaN, end: Infinity },
      { start: 1e20, end: 2e20 },
      { start: extent.end, end: extent.start },
      { start: extent.start + 1, end: extent.end },
      range("9999-01-01", "+010000-01-01"),
    ]) {
      expect(updateTimeControls(state, { type: "range", range: invalid })).toBe(
        state,
      );
    }
    expect(
      updateTimeControls(emptyTimeControls, { type: "range", range: extent }),
    ).toBe(emptyTimeControls);
  });
});
