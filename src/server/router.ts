import { initTRPC, TRPCError } from "@trpc/server";
import { Effect } from "effect";
import { CatalogInput } from "../graph/catalog/model";
import { createCatalogReader } from "./catalog";
import { createReader, type ReadFailure } from "./neo4j";
import { decodeInput, InitialInput, NeighborhoodInput } from "./neo4j/requests";

export interface ReadContext {
  readonly signal?: AbortSignal;
}
const t = initTRPC.context<ReadContext>().create({
  errorFormatter({ shape }) {
    // Never serialize framework causes, stacks, request fields or driver errors.
    return {
      ...shape,
      message:
        /^Read failed: (validation|configuration|connection|authentication|timeout|cancelled|decode)$/.test(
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
  catalog = createCatalogReader(),
) {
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
export const appRouter = createAppRouter();
export type AppRouter = typeof appRouter;
