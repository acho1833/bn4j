import { Schema } from "effect";
import type { PositionedNode, Viewport } from "../geometry";
import type { Graph } from "../model";
import { initialPositions } from "./scene";

const Scope = Schema.Struct({
  investigationId: Schema.String,
  sourceId: Schema.String,
  graphId: Schema.String,
});
const Camera = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  scale: Schema.Finite.check(
    Schema.makeFilter<number>((n) => n >= 0.2 && n <= 4),
  ),
});
const Placement = Schema.Struct({
  id: Schema.String,
  // Bound restored geometry to avoid overflow in downstream curve arithmetic.
  x: Schema.Finite.check(Schema.makeFilter<number>((n) => Math.abs(n) <= 1e9)),
  y: Schema.Finite.check(Schema.makeFilter<number>((n) => Math.abs(n) <= 1e9)),
  pinned: Schema.Boolean,
});
const Snapshot = Schema.Struct({
  scope: Scope,
  camera: Camera,
  positions: Schema.Array(Placement),
});

export type SceneScope = typeof Scope.Type;
export type SceneSnapshot = typeof Snapshot.Type;

/** Initial restore only; change scope/React key to begin a new scene session. */
export interface SceneStateBinding {
  readonly scope: SceneScope;
  readonly initialState?: unknown;
  /** Scoped payloads let the owner reject results after switching investigations. */
  readonly onChange: (snapshot: SceneSnapshot, origin?: "initial-fit") => void;
}

export function sceneScopeKey(scope: SceneScope): string {
  return JSON.stringify([scope.investigationId, scope.sourceId, scope.graphId]);
}

export function restoreScene(graph: Graph, scope: SceneScope, input: unknown) {
  const positions = initialPositions(graph);
  if (
    !Schema.is(Snapshot)(input) ||
    sceneScopeKey(input.scope) !== sceneScopeKey(scope)
  )
    return { positions, camera: null };
  const saved = new Map(input.positions.map((node) => [node.id, node]));
  // Only canonical loaded IDs are accepted; callers pass the full graph, not its
  // filtered evidence projection. Radius always comes from scene geometry.
  return {
    positions: positions.map((node) => {
      const value = saved.get(node.id);
      return value
        ? { ...node, x: value.x, y: value.y, pinned: value.pinned }
        : node;
    }),
    camera: { ...input.camera } as Viewport | null,
  };
}

/** Project once per placement change, never once per camera frame. */
export function snapshotPositions(
  positions: readonly PositionedNode[],
): SceneSnapshot["positions"] {
  return positions.map(({ id, x, y, pinned }) => ({
    id,
    x,
    y,
    pinned: pinned === true,
  }));
}
