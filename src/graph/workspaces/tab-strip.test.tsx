import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceController } from "./controller";
import type { WorkspaceOperations, WorkspaceState } from "./model";
import { WorkspaceTabStrip } from "./tab-strip";
import {
  adjacentTab,
  moveTab,
  readTabStripState,
  tabStatus,
} from "./tab-strip-state";

const sample: WorkspaceState = {
  version: 1,
  sourceMode: "synthetic",
  filters: {
    nodeLabels: [],
    relationshipTypes: [],
    hiddenNodeIds: [],
    hiddenRelationshipIds: [],
  },
  lastSuccessfulRead: null,
  camera: { x: 0, y: 0, zoom: 1 },
  pins: [],
  positions: [],
  selection: null,
  snapshot: {
    nodes: [
      { id: "sample", labels: ["Person"], properties: { name: "Example" } },
    ],
    relationships: [],
  },
};
function setup() {
  const operations: WorkspaceOperations = {
    list: vi.fn(async () => ({ revision: 0, activeId: null, tabs: [] })),
    load: vi.fn(async () => {
      throw new Error("offline");
    }),
    create: vi.fn(async () => {
      throw new Error("No writes");
    }),
    save: vi.fn(async () => {
      throw new Error("No writes");
    }),
    setLayout: vi.fn(async () => {
      throw new Error("No writes");
    }),
  };
  return {
    operations,
    controller: createWorkspaceController(operations, sample),
  };
}

describe("workspace strip metadata and interaction contract", () => {
  it("moves focus with wrapping arrows and Home/End without activating or reordering", () => {
    const keys = ["a", "b", "c"];
    expect(adjacentTab(keys, "a", "ArrowLeft")).toBe("c");
    expect(adjacentTab(keys, "c", "ArrowRight")).toBe("a");
    expect(adjacentTab(keys, "b", "Home")).toBe("a");
    expect(adjacentTab(keys, "b", "End")).toBe("c");
    expect(adjacentTab([], "a", "ArrowRight")).toBe("a");
    expect(keys).toEqual(["a", "b", "c"]);
  });

  it("reorders at bounded positions and preserves exact keys", () => {
    expect(moveTab(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveTab(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveTab(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveTab(["a", "b"], "b", 1)).toEqual(["a", "b"]);
  });

  it("retains independent unsaved drafts through rename, switch, reorder, close and reopen without I/O", async () => {
    const { controller, operations } = setup();
    const first = readTabStripState(controller).active;
    controller.edit(first, {
      queryDraft: "private first draft",
      name: "First",
    });
    const second = controller.create("Second");
    controller.edit(second, { queryDraft: "private second draft" });
    await controller.activate(first);
    controller.reorder(moveTab(readTabStripState(controller).open, first, 1));
    controller.close(first);
    expect(readTabStripState(controller).closed).toContainEqual({
      key: first,
      name: "First",
    });
    await controller.activate(first);
    expect(controller.recover(first).queryDraft).toBe("private first draft");
    expect(controller.recover(second).queryDraft).toBe("private second draft");
    const metadata = JSON.stringify(readTabStripState(controller));
    expect(metadata).not.toContain("private");
    expect(metadata).not.toContain("snapshot");
    expect(metadata).not.toContain("camera");
    for (const operation of Object.values(operations))
      expect(operation).not.toHaveBeenCalled();
  });

  it("offers new Explore when the last tab closes and keeps the old draft recoverable", () => {
    const { controller } = setup();
    const before = readTabStripState(controller).active;
    controller.close(before);
    const state = readTabStripState(controller);
    expect(state.active).not.toBe(before);
    expect(state.open).toEqual([state.active]);
    expect(state.tabs.find((tab) => tab.key === state.active)?.name).toBe(
      "Explore",
    );
    expect(state.closed).toContainEqual({ key: before, name: "Explore" });
  });

  it("renders labeled manual tabs, explicit actions and offline status without reading the controller", () => {
    const { controller, operations } = setup();
    const state = readTabStripState(controller);
    const getState = vi.spyOn(controller, "getState");
    const refresh = vi.fn();
    const html = renderToStaticMarkup(
      <WorkspaceTabStrip
        controller={controller}
        state={state}
        onRefresh={refresh}
        panelId="graph-panel"
        offline
      />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain(
      '<fieldset class="workspace-tabs-tools" aria-label="Active workspace actions">',
    );
    expect(html).toContain('aria-label="Open workspaces"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls="graph-panel"');
    expect(html).toContain('tabindex="0"');
    for (const text of [
      "New workspace",
      "Rename",
      "Move left",
      "Move right",
      "Close tab",
      "Reopen workspace",
      "Unsaved",
      "Sample",
      "Offline",
    ])
      expect(html).toContain(text);
    expect(getState).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    for (const operation of Object.values(operations))
      expect(operation).not.toHaveBeenCalled();
  });

  it("renders names as text and shows loading, failed, conflict and stale status", () => {
    const { controller } = setup();
    const state = readTabStripState(controller);
    const tab = state.tabs[0];
    controller.edit(tab.key, { name: '<script>alert("unsafe")</script>' });
    const html = renderToStaticMarkup(
      <WorkspaceTabStrip
        controller={controller}
        state={readTabStripState(controller)}
        onRefresh={() => {}}
      />,
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    for (const status of ["loading", "failed", "conflict"] as const) {
      expect(
        tabStatus({
          ...tab,
          status,
          source: "offline",
          stale: true,
          dirty: false,
        }),
      ).toBe(`${status} · Offline snapshot · Stale · Saved time unknown`);
    }
  });
});
