import { createLiveQuery, type NeighborhoodScope, type ReadClient } from ".";
import type { createSessionHistory, HistoryContext } from "./history";

type Session = ReturnType<typeof createSessionHistory>;
type Outcome = "success" | "partial" | "error" | "cancelled";

// Copy only opaque identities; caller mutation cannot redirect a pending event.
const copyContext = (context: HistoryContext): HistoryContext => ({
  tab: context.tab,
  source:
    context.source.kind === "live"
      ? {
          kind: "live",
          connection: context.source.connection,
          database: context.source.database,
        }
      : { kind: "offline", snapshot: context.source.snapshot },
});
const sameContext = (a: HistoryContext | null, b: HistoryContext | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.tab === b.tab &&
    (a.source.kind === "live" && b.source.kind === "live"
      ? a.source.connection === b.source.connection &&
        a.source.database === b.source.database
      : a.source.kind === "offline" &&
        b.source.kind === "offline" &&
        a.source.snapshot === b.source.snapshot));

export type WorkspaceRequest =
  | { operation: "initial"; limit: number }
  | { operation: "neighborhood"; scope: NeighborhoodScope; limit: number };
export const scopeIdentity = (scope: NeighborhoodScope) =>
  JSON.stringify([scope.nodeId, scope.direction, scope.relationshipType]);

/** UI provenance belongs to the request that actually produced the retained data. */
export function createWorkspaceQuery(
  client: ReadClient,
  history?: { session: Session; context: HistoryContext },
) {
  const session = history?.session;
  let context = history ? copyContext(history.context) : null;
  let active: {
    key: string;
    operation: WorkspaceRequest["operation"];
    context: HistoryContext | null;
    rows?: number;
    recorded: boolean;
    complete: () => void;
    promise: Promise<void>;
  } | null = null;
  // Observe only the count. Query text, inputs and execution parameters never
  // enter the history path. Counts are used only after live validation succeeds.
  const observe = <
    Args extends unknown[],
    Page extends { recordCount: number },
  >(
    read: (...args: Args) => Promise<Page>,
  ) => ({
    async query(...args: Args) {
      const pending = active;
      const page = await read(...args);
      if (
        pending &&
        Number.isSafeInteger(page?.recordCount) &&
        page.recordCount >= 0
      )
        pending.rows = page.recordCount;
      return page;
    },
  });
  const live = createLiveQuery({
    initial: observe(client.initial.query.bind(client.initial)),
    neighborhood: observe(client.neighborhood.query.bind(client.neighborhood)),
  });
  function record(pending: NonNullable<typeof active>, status: Outcome) {
    if (pending.recorded) return;
    pending.recorded = true;
    if (pending.context && session)
      session.record(pending.context, {
        operation: pending.operation,
        status,
        at: Date.now(),
        ...((status === "success" || status === "partial") &&
        pending.rows !== undefined
          ? { rows: pending.rows }
          : {}),
      });
  }
  function cancel() {
    if (active) {
      if (live.getState().status === "loading") record(active, "cancelled");
      else active.complete();
    }
    active = null;
    generation++;
    live.cancel();
  }
  let request: WorkspaceRequest | null = null;
  let successful: WorkspaceRequest | null = null;
  let pageScope: string | null = null;
  let currentScope: string | null = null;
  let generation = 0;
  function setScope(scope: NeighborhoodScope | null) {
    const key = scope ? scopeIdentity(scope) : null;
    if (key !== currentScope) {
      cancel();
      pageScope = null;
      currentScope = key;
      live.setScope(scope);
    }
  }
  return {
    getState: () => ({ ...live.getState(), request, successful, pageScope }),
    setScope,
    /** A tab/source switch invalidates pending work without starting a read. */
    setContext(next: HistoryContext | null) {
      const copied = next ? copyContext(next) : null;
      if (sameContext(context, copied)) return;
      cancel();
      context = copied;
      pageScope = null;
      currentScope = null;
      live.setScope(null);
    },
    cancel,
    run(next: WorkspaceRequest): Promise<void> {
      const key = JSON.stringify([
        next.operation,
        next.limit,
        next.operation === "neighborhood" ? scopeIdentity(next.scope) : null,
      ]);
      if (active?.key === key) return active.promise;
      cancel();
      if (next.operation === "neighborhood") setScope(next.scope);
      const token = ++generation;
      request = next;
      const prior = live.getState().result;
      const pending: NonNullable<typeof active> = {
        key,
        operation: next.operation,
        context,
        recorded: false,
        complete: () => {
          const state = live.getState();
          if (state.status === "success" && state.result !== prior) {
            record(pending, state.result?.partial ? "partial" : "success");
            successful = next;
            pageScope =
              next.operation === "neighborhood"
                ? scopeIdentity(next.scope)
                : null;
            if (next.operation === "initial") currentScope = null;
          }
          if (state.status === "error") record(pending, "error");
        },
        promise: Promise.resolve(),
      };
      active = pending;
      pending.promise = (
        next.operation === "initial"
          ? live.initial({ limit: next.limit })
          : live.neighborhood(next.scope, next.limit)
      ).then(() => {
        if (token !== generation) return;
        pending.complete();
        active = null;
      });
      return pending.promise;
    },
  };
}
