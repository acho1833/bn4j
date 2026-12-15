import { Data, Schema } from "effect";
import type { Layout, Workspace } from "../../server/workspaces";
import type { WorkspaceState } from "../../server/workspaces/state";
import { GraphSchema } from "../model";

// Type-only server imports keep SQLite, Buffer and transport out of the client.
export type { Layout, Workspace, WorkspaceState };

const text = (max: number) =>
  Schema.String.check(
    Schema.makeFilter<string>((s) => s.length > 0 && s.length <= max),
  );
const id = text(1024);
const revision = Schema.Number.check(
  Schema.makeFilter<number>(
    (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER,
  ),
);
const point = { x: Schema.Finite, y: Schema.Finite };
const ids = Schema.Array(id);
const limit = Schema.Int.check(
  Schema.makeFilter<number>((n) => n >= 1 && n <= 500),
);
const stateSchema = Schema.Struct({
  version: Schema.Literal(1),
  savedAt: Schema.optional(
    Schema.Number.check(
      Schema.makeFilter<number>(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000,
      ),
    ),
  ),
  sourceMode: Schema.Literals(["synthetic", "user-snapshot", "empty"]),
  exploreProjection: Schema.optional(
    Schema.Struct({
      sourceId: Schema.optional(id),
      direction: Schema.optional(
        Schema.Literals(["incoming", "outgoing", "both"]),
      ),
      relationshipType: Schema.optional(text(256)),
    }),
  ),
  filters: Schema.Struct({
    nodeLabels: Schema.Array(text(256)),
    relationshipTypes: Schema.Array(text(256)),
    hiddenNodeIds: ids,
    hiddenRelationshipIds: ids,
  }),
  lastSuccessfulRead: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ operation: Schema.Literal("graphPage"), limit }),
      Schema.Struct({
        operation: Schema.Literal("neighborhood"),
        nodeId: id,
        direction: Schema.Literals(["incoming", "outgoing", "both"]),
        relationshipType: Schema.NullOr(text(256)),
        limit,
      }),
    ]),
  ),
  camera: Schema.Struct({
    ...point,
    zoom: Schema.Finite.check(
      Schema.makeFilter<number>((n) => n > 0 && n <= 1000),
    ),
  }),
  pins: ids,
  positions: Schema.Array(Schema.Struct({ id, ...point })),
  selection: Schema.NullOr(
    Schema.Struct({ kind: Schema.Literals(["node", "relationship"]), id }),
  ),
  snapshot: Schema.NullOr(GraphSchema),
});
const tab = { id, name: text(200), revision };
export const layoutSchema = Schema.Struct({
  revision,
  activeId: Schema.NullOr(id),
  tabs: Schema.Array(Schema.Struct(tab)),
});
export const workspaceSchema = Schema.Struct({ ...tab, state: stateSchema });
export class TabFailure extends Data.TaggedError("TabFailure")<{
  readonly kind:
    | "validation"
    | "unavailable"
    | "conflict"
    | "approval"
    | "busy";
}> {}

/** Reject executable objects before Schema inspects untrusted fields. */
export function plainCopy(input: unknown): unknown {
  let count = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++count > 200_000 || depth > 32)
      throw new TabFailure({ kind: "validation" });
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return;
    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    )
      return;
    if (typeof value !== "object" || value === null || seen.has(value))
      throw new TabFailure({ kind: "validation" });
    if (
      !Array.isArray(value) &&
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    )
      throw new TabFailure({ kind: "validation" });
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" ||
        !descriptor?.enumerable ||
        !("value" in descriptor)
      )
        throw new TabFailure({ kind: "validation" });
      visit(descriptor.value, depth + 1);
    }
    seen.delete(value);
  }
  visit(input, 0);
  const json = JSON.stringify(input);
  if (new TextEncoder().encode(json).length > 2 * 1024 * 1024)
    throw new TabFailure({ kind: "validation" });
  return JSON.parse(json);
}
export function decode<T>(schema: Schema.Codec<T, unknown>, input: unknown): T {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(
      plainCopy(input),
    );
  } catch {
    throw new TabFailure({ kind: "validation" });
  }
}
export function decodeState(input: unknown): WorkspaceState {
  const state = decode(stateSchema, input);
  const graph = state.snapshot;
  const nodes = new Set(graph?.nodes.map((n) => decode(id, n.id)));
  const edges = new Set(graph?.relationships.map((r) => decode(id, r.id)));
  const projection = state.exploreProjection;
  if (
    projection &&
    (state.sourceMode !== "synthetic" ||
      !graph ||
      state.lastSuccessfulRead !== null ||
      Object.values(state.filters).some((values) => values.length > 0) ||
      (projection.sourceId !== undefined && !nodes.has(projection.sourceId)) ||
      (projection.relationshipType !== undefined &&
        !graph.relationships.some(
          (r) => r.type === projection.relationshipType,
        )))
  )
    throw new TabFailure({ kind: "validation" });
  const unique = (values: readonly string[]) =>
    new Set(values).size === values.length;
  if (
    (graph &&
      (graph.nodes.length > 10_000 ||
        graph.relationships.length > 20_000 ||
        nodes.size !== graph.nodes.length ||
        edges.size !== graph.relationships.length)) ||
    (state.sourceMode === "empty" && graph !== null) ||
    graph?.relationships.some(
      (r) => !nodes.has(r.source) || !nodes.has(r.target),
    ) ||
    !unique(state.pins) ||
    !unique(state.positions.map((p) => p.id)) ||
    [...state.pins, ...state.positions.map((p) => p.id)].some(
      (key) => !nodes.has(key),
    ) ||
    (state.selection &&
      !(state.selection.kind === "node" ? nodes : edges).has(
        state.selection.id,
      ))
  )
    throw new TabFailure({ kind: "validation" });
  return state;
}
export function decodeLayout(input: unknown): Layout {
  const layout = decode(layoutSchema, input);
  if (
    layout.tabs.length > 32 ||
    new Set(layout.tabs.map((t) => t.id)).size !== layout.tabs.length ||
    (layout.tabs.length
      ? !layout.tabs.some((t) => t.id === layout.activeId)
      : layout.activeId !== null)
  )
    throw new TabFailure({ kind: "validation" });
  return layout;
}
export function decodeWorkspace(input: unknown): Workspace {
  const workspace = decode(workspaceSchema, input);
  return { ...workspace, state: decodeState(workspace.state) };
}

/** These request DTOs match #115; no graph query or deletion capability. */
export interface WorkspaceOperations {
  list(): Promise<unknown>;
  load(input: { id: string }): Promise<unknown>;
  create(input: { name: string }): Promise<unknown>;
  save(input: {
    id: string;
    expectedRevision: number;
    name: string;
    state: WorkspaceState;
    approveLiveSnapshot: boolean;
  }): Promise<unknown>;
  setLayout(input: {
    expectedRevision: number;
    ids: readonly string[];
    activeId: string | null;
  }): Promise<unknown>;
}
