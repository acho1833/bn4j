import { describe, expect, it, vi } from "vitest";
import { createCatalogController } from "./controller";
import { type CatalogRequest, loadedCatalog } from "./model";

const request = { kind: "relationshipTypes" as const, search: "", limit: 25 };
const page = {
  ...request,
  entries: ["MENTORS"],
  hasMore: false,
  fetchedAt: "2026-12-12T00:00:00Z",
  database: "neo4j",
};
describe("catalog isolation", () => {
  it("never reads on creation or source changes", () => {
    const query = vi.fn();
    const controller = createCatalogController({ query });
    controller.setSource("offline");
    controller.setSource("live:fixture");
    expect(query).not.toHaveBeenCalled();
  });
  it("ignores a stale completion even if transport ignores abort", async () => {
    let resolve: (value: unknown) => void = () => {};
    let started: () => void = () => {};
    const ready = new Promise<void>((done) => {
      started = done;
    });
    const query = vi.fn(
      (_input: CatalogRequest, _options: { signal: AbortSignal }) =>
        new Promise<unknown>((done) => {
          resolve = done;
          started();
        }),
    );
    const controller = createCatalogController({ query });
    controller.setSource("first");
    const pending = controller.search(request);
    await ready;
    controller.setSource("second");
    resolve(page);
    await pending;
    expect(query.mock.calls[0][1].signal.aborted).toBe(true);
    expect(controller.getState()).toEqual({
      source: "second",
      status: "idle",
      page: null,
    });
  });
  it("reports unavailable without implying an empty catalog", async () => {
    const controller = createCatalogController({
      query: async () => {
        throw new Error("private");
      },
    });
    await controller.search(request);
    expect(controller.getState().status).toBe("unavailable");
    expect(controller.getState().page).toBeNull();
  });
  it("rejects a mismatched response", async () => {
    const controller = createCatalogController({
      query: async () => ({ ...page, kind: "labels" }),
    });
    await controller.search(request);
    expect(controller.getState().status).toBe("unavailable");
  });
  it("keeps loaded names separate from unseen database names", async () => {
    const graph = {
      nodes: [
        { id: "grace", labels: ["Person"], properties: { name: "Grace" } },
      ],
      relationships: [],
    };
    const controller = createCatalogController({ query: async () => page });
    await controller.search(request);
    expect(controller.getState().page?.entries).toEqual(["MENTORS"]);
    expect(loadedCatalog(graph).relationshipTypes).toEqual([]);
    expect(graph.nodes).toHaveLength(1);
  });
});
