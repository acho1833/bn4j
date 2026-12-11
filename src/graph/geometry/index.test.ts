import { describe, expect, it } from "vitest";
import {
  expandNeighborhood,
  fitViewport,
  GeometryInputError,
  type PositionedNode,
  screenToWorld,
  worldToScreen,
  zoomAt,
} from "./index";

const limits = { minScale: 0.1, maxScale: 8 };

describe("viewport geometry", () => {
  it("round trips translated world and screen coordinates across scales", () => {
    for (const scale of [0.001, 0.1, 1, 8, 100]) {
      const viewport = { x: -142, y: 302, scale };
      const point = { x: -123.5, y: 77.25 };
      const roundTrip = screenToWorld(worldToScreen(point, viewport), viewport);
      expect(roundTrip.x).toBeCloseTo(point.x, 7);
      expect(roundTrip.y).toBeCloseTo(point.y, 7);
      const screen = worldToScreen(screenToWorld(point, viewport), viewport);
      expect(screen.x).toBeCloseTo(point.x, 7);
      expect(screen.y).toBeCloseTo(point.y, 7);
    }
  });

  it("preserves cursor anchor at ordinary zoom and both limits", () => {
    const viewport = { x: -30, y: 70, scale: 2 };
    const cursor = { x: 341, y: 219 };
    const anchor = screenToWorld(cursor, viewport);
    for (const [factor, scale] of [
      [1.25, 2.5],
      [100, 8],
      [0.0001, 0.1],
    ]) {
      const result = zoomAt(viewport, cursor, factor, limits);
      expect(result.scale).toBe(scale);
      expect(worldToScreen(anchor, result).x).toBeCloseTo(cursor.x);
      expect(worldToScreen(anchor, result).y).toBeCloseTo(cursor.y);
    }
  });

  it("fits circle extents inside screen padding", () => {
    const circles = [
      { x: -200, y: 50, radius: 20 },
      { x: 300, y: -100, radius: 70 },
    ];
    const result = fitViewport(circles, {
      ...limits,
      width: 800,
      height: 500,
      padding: 40,
    });
    expect(result.fits).toBe(true);
    for (const circle of circles) {
      const point = worldToScreen(circle, result.viewport);
      const radius = circle.radius * result.viewport.scale;
      expect(point.x - radius).toBeGreaterThanOrEqual(40 - 1e-9);
      expect(point.y - radius).toBeGreaterThanOrEqual(40 - 1e-9);
      expect(point.x + radius).toBeLessThanOrEqual(760 + 1e-9);
      expect(point.y + radius).toBeLessThanOrEqual(460 + 1e-9);
    }
  });

  it("keeps empty, point and single circle views finite and reports limited fit", () => {
    const options = { ...limits, width: 400, height: 200, padding: 20 };
    expect(fitViewport([], options).viewport).toEqual({
      x: 200,
      y: 100,
      scale: 1,
    });
    for (const radius of [0, 25]) {
      const result = fitViewport([{ x: 100, y: -70, radius }], options);
      expect(Object.values(result.viewport).every(Number.isFinite)).toBe(true);
      expect(worldToScreen({ x: 100, y: -70 }, result.viewport)).toEqual({
        x: 200,
        y: 100,
      });
      expect(result.fits).toBe(true);
    }
    const result = fitViewport([{ x: 0, y: 0, radius: 10000 }], options);
    expect(result.viewport.scale).toBe(limits.minScale);
    expect(result.fits).toBe(false);
  });

  it("rejects invalid inputs and numeric overflow explicitly", () => {
    expect(() =>
      screenToWorld({ x: 0, y: 0 }, { x: 0, y: 0, scale: 0 }),
    ).toThrow(GeometryInputError);
    expect(() =>
      zoomAt({ x: 0, y: 0, scale: 1 }, { x: 0, y: 0 }, -1, limits),
    ).toThrow(GeometryInputError);
    expect(() =>
      fitViewport([], { ...limits, width: 100, height: 100, padding: 50 }),
    ).toThrow(GeometryInputError);
    expect(() =>
      fitViewport([], {
        ...limits,
        minScale: 10,
        width: 100,
        height: 100,
        padding: 0,
      }),
    ).toThrow(GeometryInputError);
    expect(() =>
      worldToScreen({ x: Number.MAX_VALUE, y: 0 }, { x: 0, y: 0, scale: 2 }),
    ).toThrow(GeometryInputError);
    expect(() =>
      fitViewport([{ x: Number.MAX_VALUE, y: 0, radius: Number.MAX_VALUE }], {
        ...limits,
        width: 100,
        height: 100,
        padding: 0,
      }),
    ).toThrow(GeometryInputError);
  });
});

function assertClearance(
  nodes: readonly PositionedNode[],
  clearance: number,
): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(
        Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y),
      ).toBeGreaterThanOrEqual(nodes[i].radius + nodes[j].radius + clearance);
    }
  }
}

describe("neighborhood expansion", () => {
  it("gives distinct zero-radius nodes distinct centers at zero clearance", () => {
    const result = expandNeighborhood(
      [{ id: "hub", x: 0, y: 0, radius: 0 }],
      [
        { id: "a", radius: 0 },
        { id: "b", radius: 0 },
      ],
      "hub",
      { clearance: 0 },
    );
    expect(result.unsatisfied).toEqual([]);
    expect(
      new Set(result.nodes.map((node) => `${node.x}:${node.y}`)).size,
    ).toBe(3);
  });

  const existing: readonly PositionedNode[] = Object.freeze([
    Object.freeze({ id: "hub", x: 20, y: -30, radius: 25, pinned: true }),
    Object.freeze({ id: "unrelated", x: 180, y: 30, radius: 40, pinned: true }),
    Object.freeze({ id: "other", x: -1000, y: 700, radius: 10 }),
  ]);
  const options = { clearance: 7, maxAttempts: 10000 };

  it("places a seeded mixed-radius hub deterministically and preserves every existing node", () => {
    let seed = 314159;
    const requests = Array.from({ length: 40 }, (_, index) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return { id: `opaque:${index}`, radius: 3 + (seed % 30) };
    });
    const first = expandNeighborhood(existing, requests, "hub", options);
    expect(first.unsatisfied).toEqual([]);
    expect(first.added).toHaveLength(40);
    expect(first.nodes.slice(0, existing.length)).toEqual(existing);
    expect(first.nodes[0]).toBe(existing[0]);
    expect(
      expandNeighborhood(existing, [...requests].reverse(), "hub", options),
    ).toEqual(first);
    assertClearance(first.nodes, options.clearance);

    const second = expandNeighborhood(
      first.nodes,
      [...requests, { id: "second", radius: 45 }],
      "hub",
      options,
    );
    expect(second.unsatisfied).toEqual([]);
    expect(second.added.map((node) => node.id)).toEqual(["second"]);
    expect(second.nodes.slice(0, first.nodes.length)).toEqual(first.nodes);
    assertClearance(second.nodes, options.clearance);
    const repeated = expandNeighborhood(
      second.nodes,
      [...requests, { id: "second", radius: 45 }],
      "hub",
      options,
    );
    expect(repeated.nodes).toEqual(second.nodes);
    expect(repeated.added).toEqual([]);
    expect(repeated.attempts).toBe(0);
    expect(new Set(repeated.nodes.map((node) => node.id)).size).toBe(
      repeated.nodes.length,
    );
  });

  it("honors new pins, reports blocked pins and deduplicates opaque IDs", () => {
    const pinned = {
      id: "9007199254740993",
      radius: 5,
      pin: { x: 700, y: 500 },
    };
    const result = expandNeighborhood(
      existing,
      [pinned, pinned, { id: "blocked", radius: 5, pin: existing[0] }],
      "hub",
      options,
    );
    expect(result.added).toEqual([
      { id: pinned.id, radius: 5, x: 700, y: 500, pinned: true },
    ]);
    expect(result.unsatisfied).toEqual([
      { id: "blocked", reason: "pin-overlap" },
    ]);
    expect(result.nodes.slice(0, existing.length)).toEqual(existing);
  });

  it("bounds candidate and comparison work and exposes every unplaced ID", () => {
    const requests = [
      { id: "a", radius: 10 },
      { id: "b", radius: 20 },
    ];
    const noAttempts = expandNeighborhood(existing, requests, "hub", {
      clearance: 7,
      maxAttempts: 0,
    });
    expect(noAttempts.attempts).toBe(0);
    expect(noAttempts.unsatisfied).toHaveLength(2);
    const bounded = expandNeighborhood(existing, requests, "hub", {
      clearance: 7,
      maxAttempts: 1,
      maxComparisons: 1,
    });
    expect(bounded.attempts).toBeLessThanOrEqual(1);
    expect(bounded.comparisons).toBeLessThanOrEqual(1);
    expect(bounded.unsatisfied).toEqual(
      requests.map(({ id }) => ({ id, reason: "budget-exhausted" })),
    );
    expect(bounded.nodes).toEqual(existing);
  });

  it("rejects conflicts, missing anchors, invalid radii and invalid budgets", () => {
    expect(() => expandNeighborhood(existing, [], "missing", options)).toThrow(
      GeometryInputError,
    );
    expect(() =>
      expandNeighborhood([...existing, existing[0]], [], "hub", options),
    ).toThrow(GeometryInputError);
    expect(() =>
      expandNeighborhood(
        existing,
        [
          { id: "a", radius: 1 },
          { id: "a", radius: 2 },
        ],
        "hub",
        options,
      ),
    ).toThrow(GeometryInputError);
    expect(() =>
      expandNeighborhood(existing, [{ id: "a", radius: NaN }], "hub", options),
    ).toThrow(GeometryInputError);
    expect(() =>
      expandNeighborhood(existing, [], "hub", {
        clearance: 0,
        maxAttempts: Infinity,
      }),
    ).toThrow(GeometryInputError);
  });
});
