import { describe, expect, it } from "vitest";
import {
  createSessionHistory,
  type FavoritePreview,
  type HistoryContext,
  historyLimits,
} from "./history";

const tab = Symbol();
const connection = Symbol();
const database = Symbol();
const live: HistoryContext = {
  tab,
  source: { kind: "live", connection, database },
};
const otherContexts: HistoryContext[] = [
  { ...live, tab: Symbol() },
  { tab, source: { kind: "live", connection: Symbol(), database } },
  { tab, source: { kind: "live", connection, database: Symbol() } },
  { tab, source: { kind: "offline", snapshot: Symbol() } },
];
const metadata = { operation: "cypher", status: "success", at: 10, rows: 1 };
function value<A>(result: { ok: true; value: A } | { ok: false }): A {
  if (!result.ok) throw new Error("Expected success");
  return result.value;
}
function favorite(
  model: ReturnType<typeof createSessionHistory>,
  context = live,
  name = "My investigation",
  queryText?: string,
) {
  const preview = value(
    model.previewFavorite(context, {
      name,
      includeQueryText: queryText !== undefined,
      queryText,
    }),
  );
  return value(model.saveFavorite(context, preview));
}

describe("session history and named favorites", () => {
  it("rejects non-string search inputs without throwing or changing state", () => {
    const model = createSessionHistory();
    model.record(live, metadata);
    favorite(model);
    for (const input of [null, 42, {}, []]) {
      expect(model.searchHistory(live, input as unknown as string)).toEqual([]);
      expect(model.searchFavorites(live, input as unknown as string)).toEqual(
        [],
      );
    }
    expect(model.searchHistory(live)).toHaveLength(1);
    expect(model.searchFavorites(live)).toHaveLength(1);
  });

  it("evicts history at the aggregate byte limit without discarding favorites", () => {
    const model = createSessionHistory();
    const size = (input: unknown) =>
      new TextEncoder().encode(JSON.stringify(input)).byteLength;
    favorite(
      model,
      live,
      "Escaped 1",
      "\u0000".repeat(historyLimits.queryBytes),
    );
    favorite(
      model,
      live,
      "Escaped 2",
      "\u0000".repeat(historyLimits.queryBytes),
    );
    for (let n = 0; n < 3; n++)
      favorite(model, live, `Plain ${n}`, "x".repeat(historyLimits.queryBytes));
    const preview = value(
      model.previewFavorite(live, {
        name: "Tail",
        includeQueryText: true,
        queryText: "",
      }),
    );
    const overhead =
      size([...model.searchFavorites(live), { ...preview, id: 6 }]) + size([]);
    const tailSize = historyLimits.bytes - 500 - overhead;
    expect(tailSize).toBeGreaterThan(0);
    expect(tailSize).toBeLessThan(historyLimits.queryBytes);
    favorite(model, live, "Tail", "x".repeat(tailSize));
    const saved = model.searchFavorites(live);
    for (let at = 0; at < 100; at++) model.record(live, { ...metadata, at });
    const history = model.searchHistory(live);
    expect(history.length).toBeGreaterThan(0);
    expect(history.length).toBeLessThan(100);
    expect(history[0].at).toBe(99);
    expect(model.searchFavorites(live)).toEqual(saved);
    expect(
      size(history.map((entry) => ({ context: live, entry }))) + size(saved),
    ).toBeLessThanOrEqual(historyLimits.bytes);
  });

  it("projects automatic metadata and never captures query, parameters or raw payloads", () => {
    const model = createSessionHistory();
    model.record(live, {
      ...metadata,
      queryText: "RETURN 'sensitive literal'",
      parameters: { password: "parameter secret" },
      execution: { template: "secret", parameters: { secret: true } },
      error: new Error("credential"),
      graph: { properties: { secret: true } },
    });
    expect(model.searchHistory(live)).toEqual([{ ...metadata, id: 1 }]);
    for (const secret of ["sensitive", "password", "parameter", "credential"]) {
      expect(model.searchHistory(live, secret)).toEqual([]);
    }
    expect(model.searchHistory(live, "CYPHER success")).toHaveLength(1);
    expect(model.searchHistory(live, "x".repeat(201))).toEqual([]);
  });

  it("separates tabs, connections, databases, offline snapshots and model instances", () => {
    const model = createSessionHistory();
    const saved = favorite(model);
    model.record(live, metadata);
    for (const context of otherContexts) {
      expect(model.searchHistory(context)).toEqual([]);
      expect(model.searchFavorites(context)).toEqual([]);
      expect(model.restoreFavorite(context, saved.id)).toBeNull();
      model.clearHistory(context);
      model.deleteFavorite(context, saved.id);
    }
    expect(model.searchHistory(live)).toHaveLength(1);
    expect(model.searchFavorites(live)).toHaveLength(1);
    const offline = otherContexts[3];
    favorite(model, offline);
    expect(
      model.searchFavorites({
        tab,
        source: { kind: "offline", snapshot: Symbol() },
      }),
    ).toEqual([]);
    expect(createSessionHistory().searchFavorites(live)).toEqual([]);
  });

  it("validates metadata and opaque context before changing state", () => {
    const model = createSessionHistory();
    for (const bad of [
      null,
      { ...metadata, operation: "CALL private" },
      { ...metadata, status: "raw error" },
      { ...metadata, at: Number.NaN },
      { ...metadata, at: -1 },
      { ...metadata, rows: 0.5 },
      { ...metadata, rows: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(model.record(live, bad)).toEqual({
        ok: false,
        error: "invalid-input",
      });
    }
    const badContext = {
      ...live,
      tab: "credential URI",
    } as unknown as HistoryContext;
    expect(model.record(badContext, metadata)).toEqual({
      ok: false,
      error: "invalid-context",
    });
    expect(model.searchHistory(live)).toEqual([]);
  });

  it("bounds each context at 100 and session at 500 with deterministic insertion eviction", () => {
    const model = createSessionHistory();
    for (let at = 0; at <= 100; at++) model.record(live, { ...metadata, at });
    expect(model.searchHistory(live)).toHaveLength(100);
    expect(model.searchHistory(live).at(-1)?.at).toBe(1);
    const contexts: HistoryContext[] = [live];
    for (let partition = 0; partition < 5; partition++) {
      const context = { ...live, tab: Symbol() };
      contexts.push(context);
      for (let at = 0; at < 100; at++)
        model.record(context, { ...metadata, at });
    }
    expect(model.searchHistory(live)).toEqual([]);
    expect(
      contexts.reduce(
        (count, context) => count + model.searchHistory(context).length,
        0,
      ),
    ).toBe(500);
  });

  it("requires an explicit name and text opt-in and saves exactly the immutable preview", () => {
    const model = createSessionHistory();
    const input = {
      name: "Investigation",
      queryText: "RETURN 'literal'",
      parameters: { secret: "never retain" },
    };
    const metadataOnly = value(model.previewFavorite(live, input));
    expect(metadataOnly.queryText).toBeNull();
    expect(model.searchFavorites(live)).toEqual([]);
    const preview = value(
      model.previewFavorite(live, { ...input, includeQueryText: true }),
    );
    input.name = "Changed after preview";
    input.queryText = "RETURN 'changed'";
    const saved = value(model.saveFavorite(live, preview));
    expect(saved).toEqual({ ...preview, id: saved.id });
    expect(Object.isFrozen(saved)).toBe(true);
    expect(Object.isFrozen(saved.context.source)).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("never retain");
    expect(saved.name).toBe("Investigation");
    expect(saved.queryText).toBe("RETURN 'literal'");
    expect(model.searchFavorites(live, "LITERAL")).toHaveLength(1);
    expect(model.searchFavorites(live, "never retain")).toEqual([]);
    expect(model.saveFavorite(live, preview)).toEqual({
      ok: false,
      error: "stale-preview",
    });
  });

  it("rejects foreign, forged and wrong-context previews without changing favorites", () => {
    const model = createSessionHistory();
    const preview = value(model.previewFavorite(live, { name: "Named" }));
    expect(model.saveFavorite(otherContexts[0], preview)).toEqual({
      ok: false,
      error: "stale-preview",
    });
    expect(model.saveFavorite(live, { ...preview } as FavoritePreview).ok).toBe(
      false,
    );
    expect(createSessionHistory().saveFavorite(live, preview).ok).toBe(false);
    expect(model.searchFavorites(live)).toEqual([]);
    expect(model.saveFavorite(live, preview).ok).toBe(true);
  });

  it("enforces name and UTF-8 query byte limits before retaining content", () => {
    const model = createSessionHistory();
    for (const name of ["", "  ", "a".repeat(201)]) {
      expect(model.previewFavorite(live, { name }).ok).toBe(false);
    }
    expect(model.previewFavorite(live, { name: "a".repeat(200) }).ok).toBe(
      true,
    );
    expect(
      model.previewFavorite(live, {
        name: "Missing text",
        includeQueryText: true,
      }).ok,
    ).toBe(false);
    const queryText = "é".repeat(historyLimits.queryBytes / 2);
    expect(
      model.previewFavorite(live, {
        name: "Exact",
        includeQueryText: true,
        queryText,
      }).ok,
    ).toBe(true);
    expect(
      model.previewFavorite(live, {
        name: "Over",
        includeQueryText: true,
        queryText: `${queryText}a`,
      }).ok,
    ).toBe(false);
  });

  it("rejects favorite count overflow without eviction and frees capacity on deletion", () => {
    const model = createSessionHistory();
    for (let n = 0; n < 32; n++) favorite(model, live, `Favorite ${n}`);
    const before = model.searchFavorites(live);
    const preview = value(model.previewFavorite(live, { name: "Over" }));
    expect(model.saveFavorite(live, preview)).toEqual({
      ok: false,
      error: "limit",
    });
    expect(model.searchFavorites(live)).toEqual(before);
    model.deleteFavorite(live, before[0].id);
    expect(model.saveFavorite(live, preview).ok).toBe(true);
  });

  it("enforces aggregate serialized byte budget including escaping and preserves rejected state", () => {
    const model = createSessionHistory();
    // One UTF-8 byte becomes six JSON bytes; test aggregate, not string length.
    const text = "\u0000".repeat(historyLimits.queryBytes);
    favorite(model, live, "First", text);
    favorite(model, live, "Second", text);
    model.record(live, metadata);
    const before = model.searchFavorites(live);
    const preview = value(
      model.previewFavorite(live, {
        name: "Third",
        includeQueryText: true,
        queryText: text,
      }),
    );
    expect(model.saveFavorite(live, preview)).toEqual({
      ok: false,
      error: "limit",
    });
    expect(model.searchFavorites(live)).toEqual(before);
    expect(model.searchHistory(live)).toHaveLength(1);
  });

  it("clears history and favorites independently across scoped and global operations", () => {
    const model = createSessionHistory();
    for (const context of [live, otherContexts[0]]) {
      model.record(context, metadata);
      favorite(model, context);
    }
    model.clearHistory(live);
    expect(model.searchHistory(live)).toEqual([]);
    expect(model.searchHistory(otherContexts[0])).toHaveLength(1);
    expect(model.searchFavorites(live)).toHaveLength(1);
    model.clearFavorites(live);
    expect(model.searchFavorites(live)).toEqual([]);
    expect(model.searchFavorites(otherContexts[0])).toHaveLength(1);
    model.clearFavorites();
    expect(model.searchHistory(otherContexts[0])).toHaveLength(1);
    model.clearHistory();
    expect(model.searchHistory(otherContexts[0])).toEqual([]);
  });

  it("restores only inert drafts requiring fresh parameter input without any execution capability", () => {
    const model = createSessionHistory();
    const saved = favorite(model, live, "Explicit text", "RETURN $fresh");
    expect(model.restoreFavorite(live, saved.id)).toEqual({
      kind: "inert-draft",
      name: "Explicit text",
      queryText: "RETURN $fresh",
      parameters: "fresh-input-required",
    });
    const metadataOnly = favorite(model);
    expect(model.restoreFavorite(live, metadataOnly.id)?.queryText).toBeNull();
    expect(model.restoreFavorite(live, -1)).toBeNull();
    model.deleteFavorite(live, saved.id);
    expect(model.restoreFavorite(live, saved.id)).toBeNull();
  });
});
