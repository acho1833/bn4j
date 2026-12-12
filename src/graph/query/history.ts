import { Schema } from "effect";

/** Internal session limits, not a persistence policy or execution permission. */
export const historyLimits = Object.freeze({
  perContext: 100,
  total: 500,
  bytes: 1024 * 1024,
  favorites: 32,
  name: 200,
  queryBytes: 64 * 1024,
  search: 200,
});

/** Callers map these opaque identities to their tab/connection/database/snapshot.
 * Never use connection strings, credentials or database names as identities. */
export type HistoryContext = Readonly<{
  tab: symbol;
  source:
    | Readonly<{ kind: "live"; connection: symbol; database: symbol }>
    | Readonly<{ kind: "offline"; snapshot: symbol }>;
}>;

const Metadata = Schema.Struct({
  operation: Schema.Literals(["initial", "neighborhood", "cypher"]),
  status: Schema.Literals(["success", "error", "cancelled", "partial"]),
  at: Schema.Number,
  rows: Schema.optional(Schema.Number),
});
type Metadata = typeof Metadata.Type;
export type HistoryEntry = Readonly<Metadata & { id: number }>;
export type FavoritePreview = Readonly<{
  name: string;
  context: HistoryContext;
  queryText: string | null;
  parameters: "omitted";
  retention: "session";
}>;
export type Favorite = Readonly<FavoritePreview & { id: number }>;
type Failure = "invalid-context" | "invalid-input" | "limit" | "stale-preview";
type Result<A> =
  | Readonly<{ ok: true; value: A }>
  | Readonly<{ ok: false; error: Failure }>;
const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const fail = (error: Failure): Result<never> => ({ ok: false, error });
const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;
const natural = (value: number) => Number.isSafeInteger(value) && value >= 0;

function contextCopy(context: HistoryContext): HistoryContext | null {
  if (!context || typeof context.tab !== "symbol" || !context.source)
    return null;
  const source = context.source;
  if (
    source.kind === "live" &&
    typeof source.connection === "symbol" &&
    typeof source.database === "symbol"
  ) {
    return Object.freeze({
      tab: context.tab,
      source: Object.freeze({
        kind: "live",
        connection: source.connection,
        database: source.database,
      }),
    });
  }
  if (source.kind === "offline" && typeof source.snapshot === "symbol") {
    return Object.freeze({
      tab: context.tab,
      source: Object.freeze({ kind: "offline", snapshot: source.snapshot }),
    });
  }
  return null;
}

function same(a: HistoryContext, b: HistoryContext): boolean {
  return (
    a.tab === b.tab &&
    (a.source.kind === "live" && b.source.kind === "live"
      ? a.source.connection === b.source.connection &&
        a.source.database === b.source.database
      : a.source.kind === "offline" &&
        b.source.kind === "offline" &&
        a.source.snapshot === b.source.snapshot)
  );
}

/** No storage, transport, logging, clock or query-controller dependency.
 * Dropping this instance drops its session. Metadata never reconstructs a query. */
export function createSessionHistory() {
  let history: { context: HistoryContext; entry: HistoryEntry }[] = [];
  let favorites: Favorite[] = [];
  let nextId = 1;
  const previews = new WeakSet<FavoritePreview>();
  const retainedBytes = () => bytes(history) + bytes(favorites);
  return {
    record(context: HistoryContext, input: unknown): Result<HistoryEntry> {
      const copied = contextCopy(context);
      if (!copied) return fail("invalid-context");
      let data: Metadata;
      try {
        data = Schema.decodeUnknownSync(Metadata)(input);
      } catch {
        return fail("invalid-input");
      }
      if (
        !natural(data.at) ||
        (data.rows !== undefined && !natural(data.rows))
      ) {
        return fail("invalid-input");
      }
      // Explicit projection: never retain excess fields, even from decoded data.
      const entry = Object.freeze({
        id: nextId++,
        operation: data.operation,
        status: data.status,
        at: data.at,
        ...(data.rows === undefined ? {} : { rows: data.rows }),
      });
      history.push({ context: copied, entry });
      while (
        history.filter((item) => same(item.context, copied)).length >
        historyLimits.perContext
      ) {
        const index = history.findIndex((item) => same(item.context, copied));
        history.splice(index, 1);
      }
      while (
        history.length > historyLimits.total ||
        retainedBytes() > historyLimits.bytes
      ) {
        history.shift();
      }
      return ok(entry);
    },
    searchHistory(
      context: HistoryContext,
      search = "",
    ): readonly HistoryEntry[] {
      const copied = contextCopy(context);
      if (
        !copied ||
        typeof search !== "string" ||
        search.length > historyLimits.search
      )
        return [];
      const needle = search.toLowerCase();
      return history
        .filter(
          ({ context: scope, entry }) =>
            same(scope, copied) &&
            `${entry.operation} ${entry.status} ${entry.at} ${entry.rows ?? ""}`
              .toLowerCase()
              .includes(needle),
        )
        .map(({ entry }) => entry)
        .reverse();
    },
    clearHistory(context?: HistoryContext): void {
      if (context === undefined) history = [];
      else {
        const copied = contextCopy(context);
        if (copied)
          history = history.filter((item) => !same(item.context, copied));
      }
    },
    previewFavorite(
      context: HistoryContext,
      input: { name: string; includeQueryText?: boolean; queryText?: string },
    ): Result<FavoritePreview> {
      const copied = contextCopy(context);
      if (!copied) return fail("invalid-context");
      if (
        !input ||
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.length > historyLimits.name ||
        (input.includeQueryText !== undefined &&
          typeof input.includeQueryText !== "boolean")
      ) {
        return fail("invalid-input");
      }
      const queryText =
        input.includeQueryText === true ? input.queryText : null;
      if (
        queryText !== null &&
        (typeof queryText !== "string" ||
          new TextEncoder().encode(queryText).byteLength >
            historyLimits.queryBytes)
      ) {
        return fail("invalid-input");
      }
      const preview = Object.freeze({
        context: copied,
        name: input.name,
        queryText,
        parameters: "omitted" as const,
        retention: "session" as const,
      });
      previews.add(preview);
      return ok(preview);
    },
    saveFavorite(
      context: HistoryContext,
      preview: FavoritePreview,
    ): Result<Favorite> {
      const copied = contextCopy(context);
      if (!copied) return fail("invalid-context");
      if (!previews.has(preview) || !same(copied, preview.context)) {
        return fail("stale-preview");
      }
      const favorite = Object.freeze({ ...preview, id: nextId });
      if (
        favorites.length >= historyLimits.favorites ||
        retainedBytes() + bytes(favorite) + 1 > historyLimits.bytes
      ) {
        return fail("limit");
      }
      nextId++;
      previews.delete(preview);
      favorites.push(favorite);
      return ok(favorite);
    },
    searchFavorites(context: HistoryContext, search = ""): readonly Favorite[] {
      const copied = contextCopy(context);
      if (
        !copied ||
        typeof search !== "string" ||
        search.length > historyLimits.search
      )
        return [];
      const needle = search.toLowerCase();
      return favorites.filter(
        (item) =>
          same(item.context, copied) &&
          `${item.name}\n${item.queryText ?? ""}`
            .toLowerCase()
            .includes(needle),
      );
    },
    deleteFavorite(context: HistoryContext, id: number): void {
      const copied = contextCopy(context);
      if (copied) {
        favorites = favorites.filter(
          (item) => item.id !== id || !same(item.context, copied),
        );
      }
    },
    clearFavorites(context?: HistoryContext): void {
      if (context === undefined) favorites = [];
      else {
        const copied = contextCopy(context);
        if (copied)
          favorites = favorites.filter((item) => !same(item.context, copied));
      }
    },
    restoreFavorite(context: HistoryContext, id: number) {
      const copied = contextCopy(context);
      const favorite = copied
        ? favorites.find((item) => item.id === id && same(item.context, copied))
        : undefined;
      return favorite
        ? Object.freeze({
            kind: "inert-draft" as const,
            name: favorite.name,
            queryText: favorite.queryText,
            parameters: "fresh-input-required" as const,
          })
        : null;
    },
  };
}
