import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { CatalogResult } from "../graph/catalog/model";
import { emptyGraph } from "../graph/model";
import type { createCatalogReader } from "./catalog";
import { type createReader, type GraphPage, ReadFailure } from "./neo4j";
import { createAppRouter } from "./router";
import { emptyState, type WorkspaceStore } from "./workspaces";

function fixture() {
  const page: GraphPage = {
    graph: emptyGraph,
    recordCount: 0,
    hasMore: false,
    execution: { template: "synthetic", parameters: {} },
    paging: { limit: 1, hasMore: false, nextCursor: null },
  };
  const metadata: CatalogResult = {
    kind: "relationshipTypes",
    search: "",
    entries: ["MENTORS"],
    limit: 1,
    hasMore: false,
    fetchedAt: "2026-12-12T00:00:00Z",
    database: "neo4j",
  };
  const read = vi.fn<ReturnType<typeof createReader>>(() =>
    Effect.succeed(page),
  );
  const catalog = vi.fn<ReturnType<typeof createCatalogReader>>(() =>
    Effect.succeed(metadata),
  );
  const tab = {
    id: "synthetic",
    name: "Saved",
    revision: 0,
    state: emptyState,
  };
  const layout = { revision: 0, activeId: tab.id, tabs: [tab] };
  const store = {
    list: vi.fn(() => Effect.succeed(layout)),
    create: vi.fn(() => Effect.succeed(tab)),
    load: vi.fn(() => Effect.succeed(tab)),
    save: vi.fn(() => Effect.succeed(tab)),
    setLayout: vi.fn(() => Effect.succeed(layout)),
    close: vi.fn(() => Effect.void),
  } satisfies WorkspaceStore;
  const open = vi.fn(() => Effect.succeed(store));
  const router = createAppRouter(read, open, catalog);
  return { router, read, catalog, open, store, tab, layout, page, metadata };
}
const request = { kind: "relationshipTypes", search: "", limit: 1 } as const;
const neighborhood = {
  nodeId: "Grace",
  direction: "outgoing",
  relationshipType: "MENTORS",
  limit: 1,
  cursor: null,
} as const;

describe("composed catalog and workspace router", () => {
  it("isolates catalog, graph reads and trusted workspace dispatch", async () => {
    const h = fixture();
    const caller = h.router.createCaller({});
    expect(await caller.catalog(request)).toEqual(h.metadata);
    expect(h.catalog).toHaveBeenCalledWith(request, undefined);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
    expect(await caller.initial({ limit: 1 })).toEqual(h.page);
    expect(await caller.neighborhood(neighborhood)).toEqual(h.page);
    expect(h.read.mock.calls.map(([input]) => input)).toEqual([
      { operation: "graphPage", limit: 1 },
      { operation: "neighborhood", ...neighborhood },
    ]);
    expect(h.catalog).toHaveBeenCalledOnce();
    expect(h.open).not.toHaveBeenCalled();
    const local = h.router.createCaller({ trustedLocalWorkspace: true });
    expect(await local.workspaces.list()).toEqual(h.layout);
    expect(await local.workspaces.load({ id: h.tab.id })).toEqual(h.tab);
    expect(await local.workspaces.create({ name: "Saved" })).toEqual(h.tab);
    expect(
      await local.workspaces.save({
        id: h.tab.id,
        name: h.tab.name,
        state: h.tab.state,
        expectedRevision: 0,
        approveLiveSnapshot: false,
      }),
    ).toEqual(h.tab);
    expect(
      await local.workspaces.setLayout({
        expectedRevision: 0,
        ids: [h.tab.id],
        activeId: h.tab.id,
      }),
    ).toEqual(h.layout);
    expect(h.open).toHaveBeenCalledTimes(5);
    expect(h.store.close).toHaveBeenCalledTimes(5);
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(h.catalog).toHaveBeenCalledOnce();
  });

  it.each([undefined, false])(
    "denies trust %s before opening any store",
    async (trustedLocalWorkspace) => {
      const h = fixture();
      const caller = h.router.createCaller({
        trustedLocalWorkspace,
      }).workspaces;
      for (const pending of [
        caller.list(),
        caller.load({ id: h.tab.id }),
        caller.create({ name: "Saved" }),
        caller.save({
          id: h.tab.id,
          name: "Saved",
          state: emptyState,
          expectedRevision: 0,
          approveLiveSnapshot: false,
        }),
        caller.setLayout({ expectedRevision: 0, ids: [], activeId: null }),
      ])
        await expect(pending).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(h.open).not.toHaveBeenCalled();
      expect(h.catalog).not.toHaveBeenCalled();
      expect(h.read).not.toHaveBeenCalled();
    },
  );

  it("validates each namespace before dependency access", async () => {
    const h = fixture();
    const caller = h.router.createCaller({ trustedLocalWorkspace: true });
    await expect(
      caller.catalog({ ...request, limit: 101 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.initial({ limit: 0 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(caller.workspaces.create({ name: "" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(h.catalog).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it.each(["context", "procedure"] as const)(
    "combines %s cancellation without touching persistence",
    async (source) => {
      const h = fixture();
      const context = new AbortController();
      const procedure = new AbortController();
      const caller = h.router.createCaller(
        { signal: context.signal },
        { signal: procedure.signal },
      );
      h.catalog.mockImplementationOnce((_input, signal) => {
        expect(signal?.aborted).toBe(false);
        if (source === "context") context.abort();
        else procedure.abort();
        expect(signal?.aborted).toBe(true);
        return Effect.fail(new ReadFailure({ kind: "cancelled" }));
      });
      await expect(caller.catalog(request)).rejects.toMatchObject({
        code: "CLIENT_CLOSED_REQUEST",
        message: "Read failed: cancelled",
      });
      expect(h.open).not.toHaveBeenCalled();
      expect(h.read).not.toHaveBeenCalled();
    },
  );
});
