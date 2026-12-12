import { createTRPCClient, httpLink } from "@trpc/client";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import { sampleState, syntheticOperations } from "../graph/workspaces/client";
import type {
  Layout,
  Workspace,
  WorkspaceOperations,
} from "../graph/workspaces/model";
import type { AppRouter } from "../server/router";
import type { createSampleTabs } from "./sample-tabs";
import { SampleWorkspace } from "./sample-workspace";

const harness = vi.hoisted(() => ({
  tabs: null as ReturnType<typeof createSampleTabs> | null,
}));
vi.mock("./sample-tabs", async (original) => {
  const module = await original<typeof import("./sample-tabs")>();
  return {
    ...module,
    createSampleTabs: (...args: Parameters<typeof module.createSampleTabs>) =>
      harness.tabs ?? module.createSampleTabs(...args),
  };
});
vi.mock("@/components/ui/button", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button {...props} />
  ),
}));
vi.mock("../graph/view/workspace-scene", () => ({
  InvestigationScene: () => <div>Persistence scene consumer</div>,
}));

const graph: Graph = {
  nodes: ["Ada", "Grace"].map((name) => ({
    id: name,
    labels: ["Person"],
    properties: { name },
  })),
  relationships: [
    {
      id: "one",
      source: "Ada",
      target: "Grace",
      type: "KNOWS",
      properties: {},
    },
  ],
};
const stored = (id: string, revision = 1): Workspace => ({
  id,
  name: id,
  revision,
  state: sampleState(graph),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function fixture(initial: Workspace[] = []) {
  const rows = new Map(initial.map((row) => [row.id, structuredClone(row)]));
  let layout: Layout = {
    revision: 0,
    activeId: initial[0]?.id ?? null,
    tabs: initial.map(({ id, name, revision }) => ({ id, name, revision })),
  };
  const calls: { path: string; input: unknown }[] = [];
  const overrides = new Map<
    string,
    (input: unknown) => unknown | Promise<unknown>
  >();
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const address = new URL(String(url));
    const path = address.pathname.split("/").at(-1) as string;
    const input: unknown = init?.body
      ? JSON.parse(String(init.body))
      : JSON.parse(address.searchParams.get("input") ?? "null");
    calls.push({ path, input });
    let data: unknown;
    const override = overrides.get(path);
    if (override) data = await override(input);
    else if (path === "workspaces.list") data = layout;
    else if (path === "workspaces.load")
      data = rows.get((input as { id: string }).id);
    else if (path === "workspaces.create") {
      const row: Workspace = {
        ...stored(`saved-${rows.size}`, 0),
        name: (input as { name: string }).name,
        state: { ...sampleState(graph), sourceMode: "empty", snapshot: null },
      };
      rows.set(row.id, row);
      layout = {
        revision: layout.revision + 1,
        activeId: row.id,
        tabs: [...layout.tabs, { id: row.id, name: row.name, revision: 0 }],
      };
      data = row;
    } else if (path === "workspaces.save") {
      const value = input as Parameters<WorkspaceOperations["save"]>[0];
      const before = rows.get(value.id);
      expect(before?.revision).toBe(value.expectedRevision);
      const row = {
        id: value.id,
        name: value.name,
        revision: value.expectedRevision + 1,
        state: value.state,
      };
      rows.set(row.id, row);
      layout = {
        ...layout,
        tabs: layout.tabs.map((tab) =>
          tab.id === row.id
            ? { id: row.id, name: row.name, revision: row.revision }
            : tab,
        ),
      };
      data = row;
    } else if (path === "workspaces.setLayout") {
      const value = input as Parameters<WorkspaceOperations["setLayout"]>[0];
      expect(value.expectedRevision).toBe(layout.revision);
      expect([...value.ids].sort()).toEqual([...rows.keys()].sort());
      layout = {
        revision: layout.revision + 1,
        activeId: value.activeId,
        tabs: value.ids.map(
          (id) =>
            layout.tabs.find((tab) => tab.id === id) as Layout["tabs"][number],
        ),
      };
      data = layout;
    } else throw new Error("Unexpected read procedure");
    return new Response(JSON.stringify({ result: { data } }), {
      headers: { "content-type": "application/json" },
    });
  });
  const client = createTRPCClient<AppRouter>({
    links: [httpLink({ url: "http://test.invalid/api/trpc", fetch: fetcher })],
  });
  async function tabs() {
    const original =
      await vi.importActual<typeof import("./sample-tabs")>("./sample-tabs");
    return original.createSampleTabs(graph, client, () =>
      syntheticOperations(client.workspaces, graph),
    );
  }
  return {
    rows,
    calls,
    overrides,
    tabs,
    client,
    writes: () =>
      calls.filter(({ path }) =>
        [
          "workspaces.create",
          "workspaces.save",
          "workspaces.setLayout",
        ].includes(path),
      ),
  };
}

it("saves two named samples through the actual proxy and restores only active state into real Explore", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  expect(tabs.current().name).toBe("Explore");
  await tabs.initialize();
  expect(f.calls.map((c) => c.path)).toEqual(["workspaces.list"]);
  const a = tabs.current().key;
  tabs.controller.edit(a, { name: "Saved A" });
  const scene = tabs.scene(a, "sample").sceneState;
  scene.onChange({
    scope: scene.scope,
    camera: { x: 12, y: 34, scale: 2 },
    positions: [{ id: "Ada", x: 71, y: 72, pinned: true }],
  });
  tabs.updateView(a, {
    ...tabs.current().view,
    selection: { kind: "node", id: "Grace" },
  });
  const draft = tabs.draft(a, "sample");
  draft.onChange({
    context: draft.context,
    text: "sensitive literal must stay in memory",
  });
  await tabs.save();
  expect(tabs.summary().failure).toBeNull();
  expect(tabs.summary().tabs.find((tab) => tab.key === a)?.dirty).toBe(false);
  const b = tabs.controller.create();
  tabs.controller.edit(b, { name: "Saved B" });
  expect(tabs.scene(b, "sample").sceneState.initialState).toBeUndefined();
  await tabs.save();
  await tabs.controller.activate(a);
  tabs.controller.close(b);
  expect(tabs.summary().tabs.find((tab) => tab.key === b)?.dirty).toBe(false);
  await tabs.save();
  expect(f.rows.size).toBe(2);
  expect(JSON.stringify(f.writes())).not.toContain("sensitive literal");
  const before = f.calls.length;
  const reloaded = await f.tabs();
  await reloaded.initialize();
  expect(f.calls.slice(before).map((c) => c.path)).toEqual([
    "workspaces.list",
    "workspaces.load",
  ]);
  expect(reloaded.current()).toMatchObject({
    name: "Saved A",
    sample: graph,
    view: { mode: "sample", selection: { kind: "node", id: "Grace" } },
  });
  expect(
    reloaded.scene(reloaded.current().key, "sample").sceneState.initialState,
  ).toMatchObject({
    camera: { x: 12, y: 34, scale: 2 },
    positions: expect.arrayContaining([
      { id: "Ada", x: 71, y: 72, pinned: true },
    ]),
  });
  expect(reloaded.summary().closed.some((tab) => tab.name === "Saved B")).toBe(
    true,
  );
  expect(
    reloaded.summary().tabs.find((tab) => tab.key === reloaded.current().key),
  ).toMatchObject({ dirty: false, stale: true, savedAt: null });
  harness.tabs = reloaded;
  try {
    const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
    expect(html).toContain("Active workspace: Saved A");
    expect(html).toContain("Save sample");
    expect(html).toContain("Clear local filters");
    expect(html).toContain("Persistence scene consumer");
    expect(html).toContain("Filters are session-only");
  } finally {
    harness.tabs = null;
  }
  expect(f.calls.every((call) => call.path.startsWith("workspaces."))).toBe(
    true,
  );
});

it("refuses local filters before any write and permits explicit clear then default-filter round-trip", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const key = tabs.current().key;
  tabs.filter(key, "sample").onFilterChange({
    sourceId: "Ada",
    direction: "outgoing",
    relationshipType: "KNOWS",
  });
  await tabs.save();
  expect(f.writes()).toEqual([]);
  expect(f.rows.size).toBe(0);
  expect(tabs.summary()).toMatchObject({
    failure: "approval",
    tabs: [{ dirty: true }],
  });
  tabs.filter(key, "sample").onFilterChange({});
  await tabs.save();
  expect(f.rows.size).toBe(1);
  const before = structuredClone([...f.rows]);
  const writes = f.writes().length;
  tabs.filter(key, "sample").onFilterChange({ sourceId: "Grace" });
  await tabs.save();
  expect(f.writes()).toHaveLength(writes);
  expect([...f.rows]).toEqual(before);
  const reloaded = await f.tabs();
  await reloaded.initialize();
  expect(reloaded.filter(reloaded.current().key, "sample").filter).toEqual({});
});

it("keeps edits entered during metadata or active snapshot loading", async () => {
  for (const path of ["workspaces.list", "workspaces.load"]) {
    const f = fixture([stored("approved")]);
    const delay = deferred<unknown>();
    const started = deferred<void>();
    f.overrides.set(path, () => {
      started.resolve();
      return delay.promise;
    });
    const tabs = await f.tabs();
    const key = tabs.current().key;
    const pending = tabs.initialize();
    await started.promise;
    tabs.controller.edit(key, { name: "Keep my work" });
    delay.resolve(
      path === "workspaces.list"
        ? {
            revision: 0,
            activeId: "approved",
            tabs: [{ id: "approved", name: "approved", revision: 1 }],
          }
        : stored("approved"),
    );
    await pending;
    expect(tabs.current()).toMatchObject({ key, name: "Keep my work" });
    expect(f.writes()).toEqual([]);
  }
});

it("ignores metadata restoration after A/B/A and preserves a draft changed while save is pending", async () => {
  const f = fixture([stored("approved")]);
  const delay = deferred<unknown>();
  const started = deferred<void>();
  f.overrides.set("workspaces.list", () => {
    started.resolve();
    return delay.promise;
  });
  const tabs = await f.tabs();
  const a = tabs.current().key;
  const pending = tabs.initialize();
  await started.promise;
  const b = tabs.controller.create();
  await tabs.controller.activate(a);
  tabs.controller.close(b);
  delay.resolve({
    revision: 0,
    activeId: "approved",
    tabs: [{ id: "approved", name: "approved", revision: 1 }],
  });
  await pending;
  expect(tabs.current().key).toBe(a);
  f.overrides.delete("workspaces.list");
  const saving = deferred<unknown>();
  const saveStarted = deferred<Parameters<WorkspaceOperations["save"]>[0]>();
  f.overrides.set("workspaces.save", (input) => {
    saveStarted.resolve(input as Parameters<WorkspaceOperations["save"]>[0]);
    return saving.promise;
  });
  const action = tabs.save();
  const request = await saveStarted.promise;
  tabs.controller.edit(a, { name: "Intervening edit" });
  saving.resolve({
    id: request.id,
    name: request.name,
    revision: request.expectedRevision + 1,
    state: request.state,
  });
  await action;
  expect(tabs.current().name).toBe("Intervening edit");
  expect(tabs.summary().tabs.find((tab) => tab.key === a)?.dirty).toBe(true);
  expect(tabs.summary().failure).toBeNull();
  expect(f.calls.some((call) => call.path === "workspaces.setLayout")).toBe(
    false,
  );
});

it("treats the initial scene emission as a baseline and restores the approved active sample", async () => {
  const f = fixture([stored("approved")]);
  const tabs = await f.tabs();
  const scene = tabs.scene(tabs.current().key, "sample").sceneState;
  scene.onChange({
    scope: scene.scope,
    camera: { x: 0, y: 0, scale: 1 },
    positions: [],
  });
  await tabs.initialize();
  expect(tabs.current().name).toBe("approved");
  expect(f.writes()).toEqual([]);
});

it.each(["live", "mixed", "filter", "malformed", "stale"])(
  "refuses %s saved records without overwrites",
  async (kind) => {
    const f = fixture([stored("unsupported", 3)]);
    const value = { ...structuredClone(stored("unsupported", 3)) };
    if (kind === "live")
      value.state = { ...value.state, sourceMode: "user-snapshot" };
    if (kind === "mixed")
      value.state = {
        ...value.state,
        snapshot: {
          ...graph,
          nodes: [
            ...graph.nodes,
            { id: "live", labels: [], properties: { name: "private" } },
          ],
        },
      };
    if (kind === "filter")
      value.state = {
        ...value.state,
        filters: { ...value.state.filters, hiddenNodeIds: ["Ada"] },
      };
    if (kind === "malformed")
      value.state = { ...value.state, pins: ["missing"] };
    if (kind === "stale") value.revision = 2;
    f.overrides.set("workspaces.load", () => value);
    const before = structuredClone([...f.rows]);
    const tabs = await f.tabs();
    await tabs.initialize();
    await tabs.save();
    expect(f.writes()).toEqual([]);
    expect([...f.rows]).toEqual(before);
    expect(tabs.current().sample).toEqual(graph);
    expect(tabs.summary().failure).not.toBeNull();
  },
);

it("rejects live saves with zero writes and maps transport conflicts without losing the draft", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  tabs.updateView(tabs.current().key, { ...tabs.current().view, mode: "live" });
  await tabs.save();
  expect(f.writes()).toEqual([]);
  tabs.showSample(tabs.current().key);
  f.overrides.set("workspaces.save", () => {
    throw new Error("offline");
  });
  await tabs.save();
  expect(tabs.summary().failure).toBe("unavailable");
  expect(
    tabs.summary().tabs.find((tab) => tab.key === tabs.current().key)?.dirty,
  ).toBe(true);
  expect(f.calls.some((call) => call.path === "workspaces.setLayout")).toBe(
    false,
  );
  expect(f.rows.size).toBe(1);
  f.overrides.delete("workspaces.save");
  await tabs.save();
  expect(f.rows.size).toBe(1);
  const port = syntheticOperations(
    {
      ...f.client.workspaces,
      save: {
        mutate: async () => {
          throw { data: { code: "CONFLICT" } };
        },
      },
    },
    graph,
  );
  const row = [...f.rows.values()][0];
  await expect(
    port.save({
      id: row.id,
      expectedRevision: row.revision,
      name: row.name,
      state: row.state,
      approveLiveSnapshot: false,
    }),
  ).rejects.toMatchObject({ kind: "conflict" });
});
