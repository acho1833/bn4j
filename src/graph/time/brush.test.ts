import { describe, expect, it } from "vitest";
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
