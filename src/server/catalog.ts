import process from "node:process";
import { Effect } from "effect";
import neo4j from "neo4j-driver";
import { CatalogInput, type CatalogResult } from "../graph/catalog/model";
import { DISPOSABLE_ENDPOINT, ReadFailure } from "./neo4j";
import { decodeInput } from "./neo4j/requests";

// Token procedures only. Search is a literal parameter, never Cypher or a regex.
export const CATALOG_QUERIES = {
  labels:
    "CALL db.labels() YIELD label AS name WHERE toLower(name) CONTAINS toLower($search) RETURN name ORDER BY name LIMIT $fetchLimit",
  relationshipTypes:
    "CALL db.relationshipTypes() YIELD relationshipType AS name WHERE toLower(name) CONTAINS toLower($search) RETURN name ORDER BY name LIMIT $fetchLimit",
  propertyKeys:
    "CALL db.propertyKeys() YIELD propertyKey AS name WHERE toLower(name) CONTAINS toLower($search) RETURN name ORDER BY name LIMIT $fetchLimit",
} as const;
export interface CatalogDriver {
  session(config: { database: string; defaultAccessMode: "READ" }): {
    run(
      query: string,
      parameters: { search: string; fetchLimit: ReturnType<typeof neo4j.int> },
      config: { timeout: number },
    ): PromiseLike<{ records: readonly { get(key: string): unknown }[] }>;
    close(): Promise<void>;
  };
  close(): Promise<void>;
}
export type CatalogConnect = (
  uri: string,
  username: string,
  password: string,
) => CatalogDriver;
const connect: CatalogConnect = (uri, username, password) =>
  neo4j.driver(uri, neo4j.auth.basic(username, password), {
    connectionTimeout: 5_000,
    connectionAcquisitionTimeout: 5_000,
    maxTransactionRetryTime: 0,
  });

/** Same disposable endpoint and server-owned credentials as graph reads. */
export function createCatalogReader(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  factory: CatalogConnect = connect,
  now: () => Date = () => new Date(),
) {
  return (
    input: unknown,
    signal?: AbortSignal,
  ): Effect.Effect<CatalogResult, ReadFailure> =>
    Effect.tryPromise({
      try: async (effectSignal) => {
        let request: typeof CatalogInput.Type;
        try {
          request = decodeInput(CatalogInput, input);
        } catch {
          throw new ReadFailure({ kind: "validation" });
        }
        const {
          NEO4J_URI: uri,
          NEO4J_USERNAME: username,
          NEO4J_PASSWORD: password,
        } = environment;
        if (
          typeof window !== "undefined" ||
          uri !== DISPOSABLE_ENDPOINT ||
          !username ||
          !password
        )
          throw new ReadFailure({ kind: "configuration" });
        const activeSignal = signal
          ? AbortSignal.any([signal, effectSignal])
          : effectSignal;
        if (activeSignal.aborted) throw new ReadFailure({ kind: "cancelled" });
        let driver: CatalogDriver | undefined;
        let session: ReturnType<CatalogDriver["session"]> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let removeAbort = () => {};
        let failure: unknown;
        let page: CatalogResult | undefined;
        try {
          driver = factory(uri, username, password);
          session = driver.session({
            database: "neo4j",
            defaultAccessMode: "READ",
          });
          const interrupted = new Promise<never>((_, reject) => {
            const abort = () => reject(new ReadFailure({ kind: "cancelled" }));
            activeSignal.addEventListener("abort", abort, { once: true });
            removeAbort = () =>
              activeSignal.removeEventListener("abort", abort);
            if (activeSignal.aborted) abort();
            timer = setTimeout(
              () => reject(new ReadFailure({ kind: "timeout" })),
              5_000,
            );
          });
          const result = await Promise.race([
            session.run(
              CATALOG_QUERIES[request.kind],
              {
                search: request.search,
                fetchLimit: neo4j.int(request.limit + 1),
              },
              { timeout: 4_000 },
            ),
            interrupted,
          ]);
          const entries = result.records
            .slice(0, request.limit)
            .map((record) => {
              const name = record.get("name");
              if (typeof name !== "string")
                throw new ReadFailure({ kind: "decode" });
              return name;
            });
          page = {
            ...request,
            entries,
            hasMore: result.records.length > request.limit,
            fetchedAt: now().toISOString(),
            database: "neo4j",
          };
        } catch (error) {
          failure = error;
        } finally {
          removeAbort();
          clearTimeout(timer);
          try {
            await session?.close();
          } catch (error) {
            failure ??= error;
          }
          try {
            await driver?.close();
          } catch (error) {
            failure ??= error;
          }
        }
        if (failure) throw failure;
        if (!page) throw new ReadFailure({ kind: "decode" });
        return page;
      },
      catch: (error) =>
        error instanceof ReadFailure
          ? error
          : new ReadFailure({ kind: "connection" }),
    });
}
