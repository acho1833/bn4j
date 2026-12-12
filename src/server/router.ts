import { initTRPC, TRPCError } from "@trpc/server";
import { Effect } from "effect";
import { CatalogInput } from "../graph/catalog/model";
import { createCatalogReader } from "./catalog";
import { createReader, type ReadFailure } from "./neo4j";
import { decodeInput, InitialInput, NeighborhoodInput } from "./neo4j/requests";
import { openWorkspaceStore } from "./workspaces";
import {
  type OpenWorkspaceStore,
  withWorkspaceStore,
  workspaceInput,
} from "./workspaces/api";

export interface ReadContext {
  readonly signal?: AbortSignal;
  readonly trustedLocalWorkspace?: boolean;
}
const t = initTRPC.context<ReadContext>().create({
  errorFormatter({ shape }) {
    // Never serialize framework causes, stacks, request fields or driver errors.
    return {
      ...shape,
      message:
        /^(Read failed: (validation|configuration|connection|authentication|timeout|cancelled|decode)|Workspace failed: (validation|limit|version|conflict|missing|storage|closed|configuration))$/.test(
          shape.message,
        )
          ? shape.message
          : "Request failed",
      data: { code: shape.data.code, httpStatus: shape.data.httpStatus },
    };
  },
});
const codes = {
  validation: "BAD_REQUEST",
  configuration: "INTERNAL_SERVER_ERROR",
  connection: "SERVICE_UNAVAILABLE",
  authentication: "UNAUTHORIZED",
  timeout: "TIMEOUT",
  cancelled: "CLIENT_CLOSED_REQUEST",
  decode: "INTERNAL_SERVER_ERROR",
} as const;
function failure(error: ReadFailure): never {
  throw new TRPCError({
    code: codes[error.kind],
    message: `Read failed: ${error.kind}`,
  });
}
function parser<T>(parse: (input: unknown) => T) {
  return (input: unknown): T => {
    try {
      return parse(input);
    } catch {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Read failed: validation",
      });
    }
  };
}
export function createAppRouter(
  read = createReader(),
  open: OpenWorkspaceStore = openWorkspaceStore,
  catalog = createCatalogReader(),
) {
  const local = t.procedure.use(({ ctx, next }) => {
    if (ctx.trustedLocalWorkspace !== true)
      throw new TRPCError({ code: "FORBIDDEN", message: "Request failed" });
    return next();
  });
  const execute = async (input: unknown, signal?: AbortSignal) => {
    const result = await Effect.runPromise(
      read(input, signal).pipe(
        Effect.match({
          onSuccess: (page) => ({ ok: true as const, page }),
          onFailure: (error) => ({ ok: false as const, error }),
        }),
      ),
    );
    if (!result.ok) return failure(result.error);
    return result.page;
  };
  return t.router({
    catalog: t.procedure
      .input(parser((input) => decodeInput(CatalogInput, input)))
      .query(async ({ input, ctx, signal }) => {
        const result = await Effect.runPromise(
          catalog(input, combinedSignal(ctx.signal, signal)).pipe(
            Effect.match({
              onSuccess: (page) => ({ ok: true as const, page }),
              onFailure: (error) => ({ ok: false as const, error }),
            }),
          ),
        );
        if (!result.ok) return failure(result.error);
        return result.page;
      }),
    workspaces: t.router({
      list: local.query(() =>
        withWorkspaceStore(open, (store) => store.list()),
      ),
      load: local
        .input(workspaceInput.load)
        .query(({ input }) =>
          withWorkspaceStore(open, (store) => store.load(input.id)),
        ),
      create: local
        .input(workspaceInput.create)
        .mutation(({ input }) =>
          withWorkspaceStore(open, (store) => store.create(input.name)),
        ),
      save: local.input(workspaceInput.save).mutation(({ input }) =>
        withWorkspaceStore(open, (store) =>
          store.save(input.id, input.expectedRevision, {
            name: input.name,
            state: input.state,
          }),
        ),
      ),
      setLayout: local
        .input(workspaceInput.layout)
        .mutation(({ input }) =>
          withWorkspaceStore(open, (store) =>
            store.setLayout(input.expectedRevision, input.ids, input.activeId),
          ),
        ),
    }),
    initial: t.procedure
      .input(parser((input) => decodeInput(InitialInput, input)))
      .query(({ input, ctx, signal }) =>
        execute(
          { operation: "graphPage", ...input },
          combinedSignal(ctx.signal, signal),
        ),
      ),
    neighborhood: t.procedure
      .input(parser((input) => decodeInput(NeighborhoodInput, input)))
      .query(({ input, ctx, signal }) =>
        execute(
          { operation: "neighborhood", ...input },
          combinedSignal(ctx.signal, signal),
        ),
      ),
  });
}
function combinedSignal(a?: AbortSignal, b?: AbortSignal) {
  return a && b ? AbortSignal.any([a, b]) : (a ?? b);
}
export const appRouter = createAppRouter(undefined, () =>
  openWorkspaceStore({ directory: process.env.BN4J_WORKSPACE_DIRECTORY }),
);
export type AppRouter = typeof appRouter;
