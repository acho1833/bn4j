import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { worldToScreen } from "../../src/graph/geometry/index.ts";
import { generateWorkload } from "../fixtures/generate.ts";
import { camera, pick, scene, stats, triangles } from "./scene.ts";

describe("comparison contract", () => {
  const s = scene(
    Effect.runSync(generateWorkload({ nodeCount: 100, seed: 42 })).graph,
  );
  it("keeps every node visible over the entire replay", () => {
    for (let frame = 0; frame < 120; frame++) {
      const view = camera(s.initial, frame);
      for (const n of s.nodes) {
        const p = worldToScreen(n, view);
        expect(p.x - n.radius * view.scale).toBeGreaterThanOrEqual(0);
        expect(p.x + n.radius * view.scale).toBeLessThanOrEqual(800);
        expect(p.y - n.radius * view.scale).toBeGreaterThanOrEqual(0);
        expect(p.y + n.radius * view.scale).toBeLessThanOrEqual(600);
      }
    }
  });
  it("retains directed edges, parallel identities and loops in shared geometry", () => {
    expect(s.edges).toHaveLength(157);
    expect(s.edges.filter((e) => e.kind === "parallel")).toHaveLength(2);
    expect(s.edges.filter((e) => e.source.id === e.target.id)).toHaveLength(2);
    const mesh = triangles(s, camera(s.initial, 0));
    expect(mesh.nodes).toHaveLength(100 * 16 * 6);
    expect(mesh.edges.length).toBeGreaterThan(157 * 6);
    expect([...mesh.nodes, ...mesh.edges].every(Number.isFinite)).toBe(true);
  });
  it("picks exact transformed node and uses nearest-rank quantiles", () => {
    const view = camera(s.initial, 40);
    expect(pick(s, view, worldToScreen(s.nodes[0], view))).toBe("n0");
    expect(pick(s, view, { x: -100, y: -100 })).toBeUndefined();
    expect(stats([4, 1, 2, 3, 100])).toEqual({ median: 3, p95: 100 });
  });
  it("uses consistent triangle winding so Canvas nonzero fill cannot cancel crossings", () => {
    const mesh = triangles(s, camera(s.initial, 0));
    for (const vertices of [mesh.nodes, mesh.edges]) {
      for (let i = 0; i < vertices.length; i += 6) {
        const [ax, ay, bx, by, cx, cy] = vertices.slice(i, i + 6);
        expect((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)).toBeGreaterThan(
          0,
        );
      }
    }
  });
});
