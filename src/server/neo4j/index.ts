import process from "node:process";
import { Data, Effect, Schema } from "effect";
import neo4j, { type Driver, type Node, type Relationship } from "neo4j-driver";

export const DISPOSABLE_ENDPOINT = "bolt://127.0.0.1:17687";
export const MAX_LIMIT = 500;
const Request = Schema.Struct({
  operation: Schema.Literal("graphPage"),
  limit: Schema.Number.check(
    Schema.makeFilter<number>(
      (n) => Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT,
    ),
  ),
});
const Config = Schema.Struct({
  NEO4J_URI: Schema.Literal(DISPOSABLE_ENDPOINT),
  NEO4J_USERNAME: Schema.String.check(
    Schema.makeFilter<string>((s) => s.length > 0),
  ),
  NEO4J_PASSWORD: Schema.String.check(
    Schema.makeFilter<string>((s) => s.length > 0),
  ),
});

export class ReadFailure extends Data.TaggedError("ReadFailure")<{
  readonly kind:
    | "validation"
    | "configuration"
    | "connection"
    | "authentication"
    | "timeout"
    | "cancelled"
    | "decode";
}> {}

export type Value =
  | null
  | boolean
  | number
  | string
  | readonly Value[]
  | { readonly [key: string]: Value };
export interface GraphNode {
  readonly id: string;
  readonly labels: readonly string[];
  readonly properties: Readonly<Record<string, Value>>;
}
export interface GraphRelationship {
  readonly id: string;
  readonly type: string;
  readonly source: string;
  readonly target: string;
  readonly properties: Readonly<Record<string, Value>>;
}
export interface GraphPage {
  readonly graph: {
    readonly nodes: readonly GraphNode[];
    readonly relationships: readonly GraphRelationship[];
  };
  readonly recordCount: number;
  readonly hasMore: boolean;
}

// A single row contains one node and at most one outgoing relationship plus its endpoint.
// The extra row detects truncation; it is never included in the returned graph.
export const GRAPH_PAGE_QUERY =
  "MATCH (n) OPTIONAL MATCH (n)-[r]->(m) RETURN n, r, m ORDER BY elementId(n), elementId(r) LIMIT $fetchLimit";

export interface ReadSession {
  run(
    query: string,
    parameters: { fetchLimit: ReturnType<typeof neo4j.int> },
    config: { timeout: number },
  ): PromiseLike<{ records: readonly { get(key: string): unknown }[] }>;
  close(): Promise<void>;
}
export interface ReadDriver {
  session(config: { defaultAccessMode: "READ"; database: string }): ReadSession;
  close(): Promise<void>;
}
export type Connect = (
  uri: string,
  username: string,
  password: string,
) => ReadDriver;
const connect: Connect = (uri, username, password) =>
  neo4j.driver(uri, neo4j.auth.basic(username, password), {
    connectionTimeout: 5_000,
    connectionAcquisitionTimeout: 5_000,
    maxTransactionRetryTime: 0,
  }) as Driver;

function classify(error: unknown): ReadFailure {
  if (error instanceof ReadFailure) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  if (code.startsWith("Neo.ClientError.Security."))
    return new ReadFailure({ kind: "authentication" });
  if (/Time(?:out|dOut)|TransactionTimedOut|LockClientStopped/.test(code))
    return new ReadFailure({ kind: "timeout" });
  return new ReadFailure({ kind: "connection" });
}

function value(input: unknown): Value {
  if (neo4j.isInt(input))
    return input.inSafeRange() ? input.toNumber() : input.toString();
  if (input === null || typeof input === "boolean" || typeof input === "string")
    return input;
  if (
    typeof input === "number" &&
    Number.isFinite(input) &&
    (!Number.isInteger(input) || Number.isSafeInteger(input))
  )
    return input;
  if (Array.isArray(input)) return input.map(value);
  if (
    typeof input === "object" &&
    input !== null &&
    Object.getPrototypeOf(input) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(input).map(([key, item]) => [key, value(item)]),
    );
  }
  // Fail closed for spatial/temporal values rather than silently lose type information.
  throw new ReadFailure({ kind: "decode" });
}

function node(input: unknown): GraphNode {
  if (!neo4j.isNode(input)) throw new ReadFailure({ kind: "decode" });
  const n = input as Node;
  return {
    id: n.elementId,
    labels: [...n.labels],
    properties: value(n.properties) as Record<string, Value>,
  };
}
function relationship(input: unknown): GraphRelationship {
  if (!neo4j.isRelationship(input)) throw new ReadFailure({ kind: "decode" });
  const r = input as Relationship;
  return {
    id: r.elementId,
    type: r.type,
    source: r.startNodeElementId,
    target: r.endNodeElementId,
    properties: value(r.properties) as Record<string, Value>,
  };
}

/** Server-only factory. Supply process environment here, never request fields. No credentials enter errors. */
export function createReader(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  factory: Connect = connect,
) {
  return (
    input: unknown,
    signal?: AbortSignal,
  ): Effect.Effect<GraphPage, ReadFailure> =>
    Effect.tryPromise({
      try: async (effectSignal) => {
        const activeSignal = signal
          ? AbortSignal.any([signal, effectSignal])
          : effectSignal;
        if (typeof window !== "undefined")
          throw new ReadFailure({ kind: "configuration" });
        let request: typeof Request.Type;
        try {
          request = Schema.decodeUnknownSync(Request)(input);
        } catch {
          throw new ReadFailure({ kind: "validation" });
        }
        let config: typeof Config.Type;
        try {
          config = Schema.decodeUnknownSync(Config)(environment);
        } catch {
          throw new ReadFailure({ kind: "configuration" });
        }
        if (activeSignal.aborted) throw new ReadFailure({ kind: "cancelled" });
        let driver: ReadDriver | undefined;
        let session: ReadSession | undefined;
        let removeAbort = () => {};
        let timer: ReturnType<typeof setTimeout> | undefined;
        let primaryError: ReadFailure | undefined;
        let page: GraphPage | undefined;
        try {
          driver = factory(
            config.NEO4J_URI,
            config.NEO4J_USERNAME,
            config.NEO4J_PASSWORD,
          );
          session = driver.session({
            defaultAccessMode: "READ",
            database: "neo4j",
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
              GRAPH_PAGE_QUERY,
              { fetchLimit: neo4j.int(request.limit + 1) },
              { timeout: 4_000 },
            ),
            interrupted,
          ]);
          const nodes = new Map<string, GraphNode>();
          const relationships = new Map<string, GraphRelationship>();
          for (const record of result.records.slice(0, request.limit)) {
            const n = node(record.get("n"));
            nodes.set(n.id, n);
            if (record.get("r") !== null) {
              const r = relationship(record.get("r"));
              const m = node(record.get("m"));
              nodes.set(m.id, m);
              relationships.set(r.id, r);
            }
          }
          page = {
            graph: {
              nodes: [...nodes.values()],
              relationships: [...relationships.values()],
            },
            recordCount: Math.min(result.records.length, request.limit),
            hasMore: result.records.length > request.limit,
          };
        } catch (error) {
          primaryError = classify(error);
        } finally {
          removeAbort();
          clearTimeout(timer);
          // Always attempt both cleanups, preserving the primary sanitized failure.
          let cleanupFailed = false;
          try {
            await session?.close();
          } catch {
            cleanupFailed = true;
          }
          try {
            await driver?.close();
          } catch {
            cleanupFailed = true;
          }
          if (cleanupFailed && !primaryError)
            primaryError = new ReadFailure({ kind: "connection" });
        }
        if (primaryError) throw primaryError;
        if (!page) throw new ReadFailure({ kind: "decode" });
        return page;
      },
      catch: classify,
    });
}
