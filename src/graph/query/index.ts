import type { TRPCClient } from "@trpc/client";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { Effect, Schema } from "effect";
import type { AppRouter } from "../../server/router";
import { emptyGraph, type Graph, GraphSchema, mergeGraph } from "../model";

type Inputs = inferRouterInputs<AppRouter>;
export type ReadPage = inferRouterOutputs<AppRouter>["initial"];
export type NeighborhoodScope = Omit<
  Inputs["neighborhood"],
  "cursor" | "limit"
>;
export type ReadClient = {
  [K in "initial" | "neighborhood"]: {
    query(
      ...args: Parameters<TRPCClient<AppRouter>[K]["query"]>
    ): Promise<inferRouterOutputs<AppRouter>[K]>;
  };
};
export type QueryStatus =
  | "idle"
  | "loading"
  | "success"
  | "cancelled"
  | "error";
export interface QueryState {
  readonly source: "live";
  readonly graph: Graph;
  readonly status: QueryStatus;
  readonly error: "read" | "merge" | "validation" | "decode" | null;
  readonly attempt: {
    readonly startedAt: number;
    readonly finishedAt: number | null;
    readonly requestMs: number | null;
  } | null;
  readonly result: {
    readonly operation: "initial" | "neighborhood";
    readonly empty: boolean;
    readonly noNewNeighbors: boolean;
    readonly addedNeighbors: number;
    readonly relationshipRecords: number;
    readonly partial: boolean;
    readonly exhausted: boolean;
    readonly execution: ReadPage["execution"];
    readonly observedAt: number;
    readonly recordCount: number;
    readonly requestMs: number | null;
    readonly summary: ReadPage["summary"] | null;
  } | null;
}
const keyOf = (scope: NeighborhoodScope) =>
  JSON.stringify([scope.nodeId, scope.direction, scope.relationshipType]);
const validLimit = (limit: number) =>
  Number.isInteger(limit) && limit >= 1 && limit <= 500;
const PageSchema = Schema.Struct({
  graph: GraphSchema,
  recordCount: Schema.Number,
  hasMore: Schema.Boolean,
  summary: Schema.optional(
    Schema.Struct({
      availableAfterMs: Schema.NullOr(
        Schema.Finite.check(Schema.makeFilter<number>((n) => n >= 0)),
      ),
      consumedAfterMs: Schema.NullOr(
        Schema.Finite.check(Schema.makeFilter<number>((n) => n >= 0)),
      ),
    }),
  ),
  execution: Schema.Struct({
    template: Schema.String,
    parameters: Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Finite, Schema.Null]),
    ),
  }),
  paging: Schema.Struct({
    limit: Schema.Number,
    hasMore: Schema.Boolean,
    nextCursor: Schema.NullOr(Schema.String),
  }),
});

/** Explicit live reads only. Owns data, never camera, pins, selection or sample data. */
export function createLiveQuery(
  client: ReadClient,
  clock = { now: () => performance.now(), observedAt: () => Date.now() },
) {
  let state: QueryState = {
    source: "live",
    graph: emptyGraph,
    status: "idle",
    error: null,
    attempt: null,
    result: null,
  };
  let generation = 0;
  let scopeKey: string | null = null;
  const cursors = new Map<string, string | null>();
  let active: {
    key: string;
    controller: AbortController;
    promise: Promise<void>;
  } | null = null;

  function cancel() {
    generation++;
    const previous = active;
    active = null;
    previous?.controller.abort();
    if (state.status === "loading")
      state = {
        ...state,
        status: "cancelled",
        attempt: state.attempt
          ? { ...state.attempt, finishedAt: clock.observedAt() }
          : null,
      };
  }
  function setScope(scope: NeighborhoodScope | null) {
    const key = scope ? keyOf(scope) : null;
    if (key !== scopeKey) {
      cancel();
      cursors.clear();
      scopeKey = key;
    }
  }
  function run(
    key: string,
    operation: "initial" | "neighborhood",
    read: (signal: AbortSignal) => Promise<ReadPage>,
    signal?: AbortSignal,
    cursorKey?: string,
  ): Promise<void> {
    if (active?.key === key) return active.promise;
    cancel();
    const token = generation;
    const controller = new AbortController();
    const abort = () => {
      if (token === generation) cancel();
    };
    signal?.addEventListener("abort", abort, { once: true });
    const started = clock.now();
    let requestMs: number | null = null;
    const duration = () => {
      const elapsed = clock.now() - started;
      return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
    };
    state = {
      ...state,
      status: "loading",
      error: null,
      attempt: {
        startedAt: clock.observedAt(),
        finishedAt: null,
        requestMs: null,
      },
    };
    // Defer execution so active is installed before synchronous failures/aborts.
    const promise = Promise.resolve()
      .then(async () => {
        if (signal?.aborted) abort();
        if (controller.signal.aborted) return;
        let stop = () => {};
        const interrupted = new Promise<never>((_, reject) => {
          stop = () => reject(new Error("cancelled"));
          controller.signal.addEventListener("abort", stop, { once: true });
        });
        const response = await Effect.runPromise(
          Effect.tryPromise({
            try: async () => {
              try {
                return await Promise.race([
                  read(controller.signal),
                  interrupted,
                ]);
              } finally {
                if (!controller.signal.aborted) requestMs = duration();
              }
            },
            catch: () => "read" as const,
          }).pipe(
            Effect.flatMap((page) =>
              Schema.decodeUnknownEffect(PageSchema, {
                onExcessProperty: "error",
              })(page).pipe(Effect.mapError(() => "decode" as const)),
            ),
            Effect.match({
              onSuccess: (page) => ({ page }),
              onFailure: (error) => ({ error }),
            }),
          ),
        );
        controller.signal.removeEventListener("abort", stop);
        if (token !== generation) return;
        const attempt = state.attempt
          ? {
              ...state.attempt,
              finishedAt: clock.observedAt(),
              requestMs,
            }
          : null;
        if ("error" in response) {
          state = { ...state, attempt, status: "error", error: response.error };
          return;
        }
        const page = response.page;
        const merged = Effect.runSync(
          mergeGraph(
            operation === "initial" ? emptyGraph : state.graph,
            page.graph,
          ).pipe(
            Effect.match({
              onSuccess: (graph) => ({ graph }),
              onFailure: () => ({ error: "merge" as const }),
            }),
          ),
        );
        if ("error" in merged) {
          state = { ...state, attempt, status: "error", error: merged.error };
          return;
        }
        const noNewNeighbors =
          operation === "neighborhood" &&
          merged.graph.nodes.length === state.graph.nodes.length &&
          merged.graph.relationships.length ===
            state.graph.relationships.length;
        const previousIds = new Set(state.graph.nodes.map((node) => node.id));
        const addedNeighbors = page.graph.nodes.filter(
          (node) => !previousIds.has(node.id),
        ).length;
        if (operation === "initial") {
          cursors.clear();
          scopeKey = null;
        }
        if (cursorKey) cursors.set(cursorKey, page.paging.nextCursor);
        state = {
          source: "live",
          graph: merged.graph,
          status: "success",
          error: null,
          attempt,
          result: {
            operation,
            empty: merged.graph.nodes.length === 0,
            noNewNeighbors,
            addedNeighbors,
            relationshipRecords: page.graph.relationships.length,
            partial: page.hasMore,
            exhausted: !page.paging.hasMore,
            execution: page.execution,
            observedAt: clock.observedAt(),
            recordCount: page.recordCount,
            requestMs,
            summary: page.summary ?? null,
          },
        };
      })
      .finally(() => {
        signal?.removeEventListener("abort", abort);
        if (token === generation) active = null;
      });
    active = { key, controller, promise };
    return promise;
  }
  function invalid() {
    cancel();
    state = { ...state, status: "error", error: "validation", attempt: null };
    return Promise.resolve();
  }
  return {
    getState: (): QueryState => state,
    cancel,
    setScope,
    initial(input: Inputs["initial"], signal?: AbortSignal) {
      if (!validLimit(input.limit)) return invalid();
      const request = { limit: input.limit };
      return run(
        `initial:${input.limit}`,
        "initial",
        (signal) => client.initial.query(request, { signal }),
        signal,
      );
    },
    neighborhood(
      scope: NeighborhoodScope,
      limit: number,
      signal?: AbortSignal,
    ) {
      if (
        !validLimit(limit) ||
        !state.graph.nodes.some((node) => node.id === scope.nodeId)
      )
        return invalid();
      setScope(scope);
      const key = keyOf(scope);
      if (cursors.has(key) && cursors.get(key) === null)
        return Promise.resolve();
      const input = { ...scope, limit, cursor: cursors.get(key) ?? null };
      return run(
        `neighborhood:${key}:${limit}`,
        "neighborhood",
        (signal) => client.neighborhood.query(input, { signal }),
        signal,
        key,
      );
    },
  };
}
