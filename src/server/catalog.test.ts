import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  CATALOG_QUERIES,
  type CatalogDriver,
  createCatalogReader,
} from "./catalog";
import { DISPOSABLE_ENDPOINT } from "./neo4j";
import { createAppRouter } from "./router";

const environment = {
  NEO4J_URI: DISPOSABLE_ENDPOINT,
  NEO4J_USERNAME: "fixture",
  NEO4J_PASSWORD: "fixture-only",
};
function harness(names = ["KNOWS", "MENTORS", "SELF"]) {
  const run = vi.fn(async () => ({
    records: names.map((name) => ({ get: () => name })),
  }));
  const closeSession = vi.fn(async () => {});
  const closeDriver = vi.fn(async () => {});
  const session = vi.fn(() => ({ run, close: closeSession }));
  const driver: CatalogDriver = { session, close: closeDriver };
  const connect = vi.fn(() => driver);
  return {
    read: createCatalogReader(environment, connect),
    connect,
    session,
    run,
    closeSession,
    closeDriver,
  };
}
describe("fixed bounded metadata read", () => {
  it.each(["labels", "relationshipTypes", "propertyKeys"] as const)(
    "dispatches only the fixed %s query with exact numeric lookahead",
    async (kind) => {
      const h = harness();
      await Effect.runPromise(
        h.read({ kind, search: "literal.*", limit: 100 }),
      );
      // Inspect the driver boundary rather than accepting any integer wrapper.
      const call = h.run.mock.calls[0] as unknown as [
        string,
        { search: string; fetchLimit: { toNumber(): number } },
      ];
      expect(call[0]).toBe(CATALOG_QUERIES[kind]);
      expect(call[1].search).toBe("literal.*");
      expect(call[1].fetchLimit.toNumber()).toBe(101);
      expect(h.run).toHaveBeenCalledOnce();
    },
  );
  it("uses literal search parameters, read mode, lookahead and both cleanup paths", async () => {
    const h = harness();
    const search = "x'`) MATCH (n) DELETE n //";
    const page = await Effect.runPromise(
      h.read({ kind: "relationshipTypes", search, limit: 2 }),
    );
    expect(h.run.mock.calls[0]).toEqual([
      CATALOG_QUERIES.relationshipTypes,
      { search, fetchLimit: expect.anything() },
      { timeout: 4000 },
    ]);
    expect(h.session).toHaveBeenCalledWith({
      database: "neo4j",
      defaultAccessMode: "READ",
    });
    expect(page.entries).toEqual(["KNOWS", "MENTORS"]);
    expect(page.hasMore).toBe(true);
    expect(h.closeSession).toHaveBeenCalledOnce();
    expect(h.closeDriver).toHaveBeenCalledOnce();
  });
  it.each([0, 101, 1.5, NaN])(
    "rejects limit %s before connecting",
    async (limit) => {
      const h = harness();
      await expect(
        Effect.runPromise(h.read({ kind: "labels", search: "", limit })),
      ).rejects.toThrow();
      expect(h.connect).not.toHaveBeenCalled();
    },
  );
  it("rejects endpoint overrides and extra fields", async () => {
    const h = harness();
    await expect(
      Effect.runPromise(
        h.read({ kind: "labels", search: "", limit: 1, uri: "bolt://other" }),
      ),
    ).rejects.toThrow();
    expect(h.connect).not.toHaveBeenCalled();
  });
  it("never connects for an already cancelled request", async () => {
    const h = harness();
    await expect(
      Effect.runPromise(
        h.read(
          { kind: "propertyKeys", search: "", limit: 1 },
          AbortSignal.abort(),
        ),
      ),
    ).rejects.toThrow();
    expect(h.connect).not.toHaveBeenCalled();
  });
  it("sanitizes failures and closes owned clients", async () => {
    const h = harness();
    h.run.mockRejectedValueOnce(new Error("secret driver detail"));
    await expect(
      Effect.runPromise(h.read({ kind: "labels", search: "", limit: 1 })),
    ).rejects.not.toThrow("secret");
    expect(h.closeSession).toHaveBeenCalledOnce();
    expect(h.closeDriver).toHaveBeenCalledOnce();
  });
  it.each(["cancelled", "timeout"] as const)(
    "closes clients after in-flight %s",
    async (kind) => {
      vi.useFakeTimers();
      const h = harness();
      const abort = new AbortController();
      let started = () => {};
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      h.run.mockImplementationOnce(() => {
        started();
        return new Promise(() => {});
      });
      try {
        const pending = Effect.runPromise(
          h.read({ kind: "labels", search: "", limit: 1 }, abort.signal).pipe(
            Effect.match({
              onSuccess: () => "success",
              onFailure: (error) => error.kind,
            }),
          ),
        );
        await ready;
        if (kind === "cancelled") abort.abort();
        else await vi.advanceTimersByTimeAsync(5_000);
        expect(await pending).toBe(kind);
        expect(h.closeSession).toHaveBeenCalledOnce();
        expect(h.closeDriver).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it("attempts driver cleanup even when session cleanup fails", async () => {
    const h = harness();
    h.closeSession.mockRejectedValueOnce(new Error("private cleanup failure"));
    await expect(
      Effect.runPromise(h.read({ kind: "labels", search: "", limit: 1 })),
    ).rejects.not.toThrow("private");
    expect(h.closeDriver).toHaveBeenCalledOnce();
  });
  it("rejects a different endpoint before connecting", async () => {
    const h = harness();
    const read = createCatalogReader(
      { ...environment, NEO4J_URI: "bolt://other:7687" },
      h.connect,
    );
    await expect(
      Effect.runPromise(read({ kind: "labels", search: "", limit: 1 })),
    ).rejects.toThrow();
    expect(h.connect).not.toHaveBeenCalled();
  });
  it("routes catalog reads through validation and combined caller cancellation", async () => {
    const h = harness();
    const caller = createAppRouter(undefined, undefined, h.read).createCaller({
      signal: AbortSignal.abort(),
    });
    await expect(
      caller.catalog({ kind: "labels", search: "", limit: 1 }),
    ).rejects.toThrow("Read failed: cancelled");
    expect(h.connect).not.toHaveBeenCalled();
    const activeCaller = createAppRouter(
      undefined,
      undefined,
      h.read,
    ).createCaller({});
    await expect(
      activeCaller.catalog({ kind: "labels", search: "", limit: 101 }),
    ).rejects.toThrow("Read failed: validation");
    expect(h.connect).not.toHaveBeenCalled();
    expect(
      (
        await activeCaller.catalog({
          kind: "relationshipTypes",
          search: "",
          limit: 2,
        })
      ).entries,
    ).toEqual(["KNOWS", "MENTORS"]);
  });
});
