import { Effect, Schema } from "effect";
import {
  CatalogInput,
  CatalogPage,
  type CatalogRequest,
  type CatalogResult,
} from "./model";

export interface CatalogClient {
  query(
    input: CatalogRequest,
    options: { signal: AbortSignal },
  ): Promise<unknown>;
}
export interface CatalogState {
  source: string;
  status: "idle" | "loading" | "ready" | "unavailable";
  page: CatalogResult | null;
}
/** Independent metadata state: no graph, selection, layout or draft ownership. */
export function createCatalogController(client: CatalogClient) {
  let state: CatalogState = { source: "", status: "idle", page: null };
  let generation = 0;
  let active: AbortController | null = null;
  function cancel() {
    generation++;
    active?.abort();
    active = null;
  }
  return {
    getState: () => state,
    cancel,
    setSource(source: string) {
      if (source === state.source) return;
      cancel();
      state = { source, status: "idle", page: null };
    },
    async search(input: CatalogRequest) {
      cancel();
      const token = generation;
      const controller = new AbortController();
      active = controller;
      state = { ...state, status: "loading" };
      const response = await Effect.runPromise(
        Effect.tryPromise({
          try: async () => {
            const request = Schema.decodeUnknownSync(CatalogInput, {
              onExcessProperty: "error",
            })(input);
            let stop = () => {};
            const interrupted = new Promise<never>((_, reject) => {
              stop = () => reject(new Error("cancelled"));
              controller.signal.addEventListener("abort", stop, { once: true });
              if (controller.signal.aborted) stop();
            });
            let raw: unknown;
            try {
              raw = await Promise.race([
                client.query(request, { signal: controller.signal }),
                interrupted,
              ]);
            } finally {
              controller.signal.removeEventListener("abort", stop);
            }
            const page = Schema.decodeUnknownSync(CatalogPage, {
              onExcessProperty: "error",
            })(raw);
            if (
              page.kind !== request.kind ||
              page.search !== request.search ||
              page.limit !== request.limit ||
              page.entries.length > request.limit
            )
              throw new Error("Catalog scope mismatch");
            return page;
          },
          catch: () => "unavailable" as const,
        }).pipe(
          Effect.match({
            onSuccess: (page) => ({ page }),
            onFailure: () => ({ page: null }),
          }),
        ),
      );
      if (token !== generation) return;
      active = null;
      state = {
        ...state,
        status: response.page ? "ready" : "unavailable",
        page: response.page,
      };
    },
  };
}
