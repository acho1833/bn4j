import { TRPCError } from "@trpc/server";
import { Effect, Schema } from "effect";
import type { openWorkspaceStore, WorkspaceStore } from ".";
import {
  boundedJson,
  decode,
  Id,
  Name,
  validateState,
  WorkspaceFailure,
} from "./state";

export type OpenWorkspaceStore = typeof openWorkspaceStore;
const Revision = Schema.Number.check(
  Schema.makeFilter<number>(
    (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER,
  ),
);
const Create = Schema.Struct({ name: Name });
const Load = Schema.Struct({ id: Id });
const Save = Schema.Struct({
  id: Id,
  expectedRevision: Revision,
  name: Name,
  state: Schema.Unknown,
  approveLiveSnapshot: Schema.Boolean,
});
const Layout = Schema.Struct({
  expectedRevision: Revision,
  ids: Schema.Array(Id),
  activeId: Schema.NullOr(Id),
});
export function workspaceError(error: unknown): never {
  const kind = error instanceof WorkspaceFailure ? error.kind : "storage";
  throw new TRPCError({
    code:
      kind === "conflict"
        ? "CONFLICT"
        : kind === "missing"
          ? "NOT_FOUND"
          : kind === "validation" || kind === "limit" || kind === "version"
            ? "BAD_REQUEST"
            : "INTERNAL_SERVER_ERROR",
    message: `Workspace failed: ${kind}`,
  });
}
function input<T>(schema: Schema.Codec<T, unknown>, value: unknown): T {
  try {
    // Check descriptors before Schema can inspect fields or invoke accessors.
    boundedJson(value);
    return decode(schema, value);
  } catch (error) {
    return workspaceError(error);
  }
}
export const workspaceInput = {
  create: (value: unknown) => input(Create, value),
  load: (value: unknown) => input(Load, value),
  layout: (value: unknown) => input(Layout, value),
  save: (value: unknown) => {
    const request = input(Save, value);
    try {
      const state = validateState(request.state);
      if (state.sourceMode === "user-snapshot" && !request.approveLiveSnapshot)
        throw new WorkspaceFailure({ kind: "validation" });
      return { ...request, state };
    } catch (error) {
      return workspaceError(error);
    }
  },
};

/** One owned handle per operation: unrelated procedures never open persistence. */
export async function withWorkspaceStore<T>(
  open: OpenWorkspaceStore,
  operation: (store: WorkspaceStore) => Effect.Effect<T, WorkspaceFailure>,
): Promise<T> {
  const result = await Effect.runPromise(
    Effect.acquireUseRelease(open(), operation, (store) =>
      store.close().pipe(Effect.orDie),
    ).pipe(
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (error) => ({ ok: false as const, error }),
      }),
    ),
  ).catch(() => workspaceError(new WorkspaceFailure({ kind: "storage" })));
  if (!result.ok) return workspaceError(result.error);
  return result.value;
}
