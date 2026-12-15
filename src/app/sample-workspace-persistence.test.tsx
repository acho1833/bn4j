import { createTRPCClient, httpLink } from "@trpc/client";
import { Children, type ComponentProps, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import { projectLoadedGraph } from "../graph/model/projection";
import { sampleState, syntheticOperations } from "../graph/workspaces/client";
import type {
  Layout,
  Workspace,
  WorkspaceOperations,
} from "../graph/workspaces/model";
import { activeInvestigationStatus } from "../graph/workspaces/tab-strip-state";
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
    if (data instanceof Response) return data;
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

async function explicitSavedTabRecovery(
  layoutConflict = false,
  disclose = false,
  autoFit = false,
  checkConsumer = false,
) {
  const a: Workspace = {
    ...stored("A", 3),
    state: {
      ...sampleState(graph),
      savedAt: 1_797_240_000_000,
      selection: { kind: "node", id: "Ada" },
    },
  };
  const b: Workspace = {
    ...stored("B", 4),
    state: {
      ...sampleState(graph),
      savedAt: 1_797_240_000_001,
      selection: { kind: "node", id: "Grace" },
    },
  };
  const f = fixture([a, b]);
  const before = structuredClone([...f.rows]);
  let layout: Layout = {
    revision: 8,
    activeId: "A",
    tabs: [a, b].map(({ id, name, revision }) => ({ id, name, revision })),
  };
  const acknowledged: Layout[] = [];
  let metadataWrites = 0;
  f.overrides.set("workspaces.list", () => layout);
  f.overrides.set("workspaces.setLayout", (input) => {
    const request = input as Parameters<WorkspaceOperations["setLayout"]>[0];
    expect(request.expectedRevision).toBe(layout.revision);
    expect(request.ids).toEqual(["A", "B"]);
    metadataWrites++;
    if (layoutConflict && metadataWrites === 2)
      return new Response(
        JSON.stringify({
          error: {
            message: "Layout conflict",
            code: -32009,
            data: {
              code: "CONFLICT",
              httpStatus: 409,
              path: "workspaces.setLayout",
            },
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    layout = {
      ...layout,
      revision: layout.revision + 1,
      activeId: request.activeId,
    };
    acknowledged.push(structuredClone(layout));
    return layout;
  });
  const tabs = await f.tabs();
  await tabs.initialize();
  const aKey = tabs.current().key;
  expect(tabs.current().view.selection).toEqual(a.state.selection);
  const closedB = tabs.summary().closed.find((tab) => tab.name === "B");
  if (!closedB) throw new Error("Missing B");
  f.overrides.set("workspaces.load", () => {
    throw new Error("offline");
  });
  await tabs.controller.activate(closedB.key);
  expect(tabs.summary().failure).toBe("unavailable");
  expect(activeInvestigationStatus(tabs.summary())).toMatch(
    /failed.*retry the action when storage is available/i,
  );
  if (autoFit) {
    const scene = tabs.scene(tabs.current().key, "sample").sceneState;
    const positions = [
      { id: "Ada", x: 1, y: 2, pinned: false },
      { id: "Grace", x: 3, y: 4, pinned: false },
    ];
    scene.onChange({
      scope: scene.scope,
      camera: { x: 270, y: 260, scale: 1 },
      positions,
    });
    scene.onChange(
      { scope: scene.scope, camera: { x: 200, y: 150, scale: 2 }, positions },
      "initial-fit",
    );
    expect(tabs.current().view.detailsOpen).toBe(false);
  }
  if (disclose) {
    const failed = tabs.current();
    expect(failed.view.detailsOpen).toBe(false);
    tabs.updateView(failed.key, { ...failed.view, detailsOpen: true });
    expect(tabs.current().view.detailsOpen).toBe(true);
    expect(tabs.summary().failure).toBe("unavailable");
  }
  f.overrides.delete("workspaces.load");
  await tabs.controller.activate(aKey);
  expect(tabs.current()).toMatchObject({ key: aKey, name: "A" });
  expect(tabs.current().view.selection).toEqual(a.state.selection);
  const summary = tabs.summary();
  const actualB =
    summary.tabs.find(
      (tab) => tab.name === "B" && summary.open.includes(tab.key),
    ) ?? summary.closed.find((tab) => tab.name === "B");
  if (!actualB) throw new Error("Missing recoverable B");
  const pending = tabs.controller.activate(actualB.key);
  const placeholder = checkConsumer ? investigationKey(tabs) : null;
  await pending;
  if (checkConsumer) {
    expect(tabs.current().view.selection).toEqual(b.state.selection);
    const hydrated = investigationKey(tabs);
    expect(hydrated, "hydrated consumer key").not.toBe(placeholder);
  }
  if (disclose) {
    const loads = f.calls.filter((call) => call.path === "workspaces.load");
    expect(loads, "second B load").toHaveLength(3);
  }
  expect(tabs.current()).toMatchObject({
    key: actualB.key,
    name: "B",
    sample: graph,
    view: { selection: b.state.selection },
  });
  expect(
    tabs.summary().tabs.find((tab) => tab.key === actualB.key),
  ).toMatchObject({
    status: "ready",
    dirty: false,
    stale: true,
    savedAt: b.state.savedAt,
  });
  expect(f.calls.map((call) => call.path)).toEqual([
    "workspaces.list",
    "workspaces.load",
    "workspaces.load",
    "workspaces.setLayout",
    "workspaces.load",
    "workspaces.setLayout",
  ]);
  expect(
    f.calls
      .filter((call) => call.path === "workspaces.load")
      .map((call) => call.input),
  ).toEqual([{ id: "A" }, { id: "B" }, { id: "B" }]);
  expect([...f.rows]).toEqual(before);
  expect(metadataWrites).toBe(2);
  expect(
    acknowledged.map(({ revision, activeId }) => ({ revision, activeId })),
  ).toEqual(
    layoutConflict
      ? [{ revision: 9, activeId: "A" }]
      : [
          { revision: 9, activeId: "A" },
          { revision: 10, activeId: "B" },
        ],
  );
  return tabs;
}

// Compare the actual child keys at the two refresh points in WorkspaceTabStrip.
// Static rendering alone would start with fresh hooks and hide a reused view.
type ProbeProps = { capture: (key: string | null) => void };

function Probe({ capture }: ProbeProps) {
  const workspace = SampleWorkspace({ sample: graph });
  Children.forEach(workspace.props.children, (panel) => {
    if (
      isValidElement<{ id?: string; children?: unknown }>(panel) &&
      panel.props.id === "active-investigation" &&
      isValidElement(panel.props.children)
    ) {
      capture(panel.props.children.key);
    }
  });
  return null;
}

function investigationKey(tabs: ReturnType<typeof createSampleTabs>) {
  let key: string | null = null;
  const capture = (value: string | null) => {
    key = value;
  };
  harness.tabs = tabs;
  try {
    renderToStaticMarkup(<Probe capture={capture} />);
    expect(key).not.toBeNull();
    return key;
  } finally {
    harness.tabs = null;
  }
}

it("replaces the failed placeholder on saved selection hydration", async () => {
  const tabs = await explicitSavedTabRecovery(false, true, true, true);
  const restored = investigationKey(tabs);
  const session = tabs.current();
  expect(session.view.selection).toEqual({ kind: "node", id: "Grace" });
  tabs.updateView(session.key, { ...session.view, detailsOpen: false });
  expect(investigationKey(tabs)).toBe(restored);
  tabs.updateView(session.key, { ...session.view, selection: null });
  expect(investigationKey(tabs)).toBe(restored);
  expect(tabs.current().view.selection).toBeNull();
});

it("retries failed B after automatic scene fit", async () => {
  const tabs = await explicitSavedTabRecovery(false, true, true);
  expect(tabs.summary().failure).toBeNull();
  const key = tabs.current().key;
  const scene = tabs.scene(key, "sample").sceneState;
  scene.onChange({
    scope: scene.scope,
    camera: { x: 52, y: 71, scale: 2 },
    positions: [{ id: "Ada", x: 1, y: 2, pinned: true }],
  });
  expect(tabs.summary().tabs.find((tab) => tab.key === key)?.dirty).toBe(true);
});

it("retries failed B after opening query details", async () => {
  const tabs = await explicitSavedTabRecovery(false, true);
  expect(tabs.summary().failure).toBeNull();
  expect(tabs.current().view.detailsOpen).toBe(true);
  expect(activeInvestigationStatus(tabs.summary())).toContain(
    "Restored snapshot; no live read or reconnect.",
  );
});

it("clears obsolete load failure after an explicit saved tab reload", async () => {
  const tabs = await explicitSavedTabRecovery();
  expect(tabs.summary().failure).toBeNull();
  const guidance = activeInvestigationStatus(tabs.summary());
  expect(guidance).toContain("Restored snapshot; no live read or reconnect.");
  expect(guidance).not.toMatch(/failed|conflict|retry|save again/i);
});

it("surfaces current layout conflict after an explicit saved tab reload", async () => {
  const tabs = await explicitSavedTabRecovery(true);
  expect(tabs.summary().failure).toBe("conflict");
  const guidance = activeInvestigationStatus(tabs.summary());
  expect(guidance).toContain("Save conflict");
  expect(guidance).not.toMatch(/failed|retry the action/i);
});

it("keeps the first revisit of a newly saved tab's newer unsaved investigation", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const b = tabs.controller.create();
  const baseline = tabs.scene(b, "sample").sceneState;
  baseline.onChange({
    scope: baseline.scope,
    camera: { x: 0, y: 0, scale: 1 },
    positions: [{ id: "Ada", x: 1, y: 2, pinned: false }],
  });
  await tabs.save();
  const scene = tabs.scene(b, "sample").sceneState;
  const newer = {
    scope: scene.scope,
    camera: { x: 42, y: 57, scale: 2 },
    positions: [{ id: "Ada", x: 81, y: 93, pinned: true }],
  };
  scene.onChange(newer);
  tabs.filter(b, "sample").onFilterChange({ sourceId: "Grace" });
  tabs.updateView(b, {
    ...tabs.current().view,
    selection: { kind: "node", id: "Grace" },
  });
  const draft = tabs.draft(b, "sample");
  draft.onChange({ ...draft.value, text: "private session draft" });
  const calls = f.calls.length;
  await tabs.controller.activate(a);
  await tabs.controller.activate(b);
  expect(tabs.scene(b, "sample").sceneState.initialState).toEqual(newer);
  expect(tabs.filter(b, "sample").filter).toEqual({ sourceId: "Grace" });
  expect(tabs.current().view.selection).toEqual({ kind: "node", id: "Grace" });
  expect(tabs.draft(b, "sample").value.text).toBe("private session draft");
  expect(tabs.summary().tabs.find((tab) => tab.key === b)?.dirty).toBe(true);
  expect(f.calls.slice(calls).map((call) => call.path)).toEqual([
    "workspaces.setLayout",
  ]);
});

it("keeps a late saved tab reopenable after an intervening edit", async () => {
  const f = fixture([stored("A"), stored("B")]);
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const delay = deferred<unknown>();
  const started = deferred<void>();
  f.overrides.set("workspaces.load", () => {
    started.resolve();
    return delay.promise;
  });
  const pending = tabs.controller.activate("saved:B");
  await started.promise;
  tabs.controller.edit(a, { name: "Keep A edits" });
  delay.resolve(stored("B"));
  await pending;
  expect(tabs.current()).toMatchObject({ key: a, name: "Keep A edits" });
  expect(tabs.summary().closed).toContainEqual({ key: "saved:B", name: "B" });
  expect(f.writes()).toEqual([]);
  await tabs.save();
  expect(tabs.summary().failure).toBeNull();
  expect(f.writes().at(-1)?.path).toBe("workspaces.setLayout");
  const c = tabs.controller.create();
  expect(() => tabs.controller.reorder([c, a])).not.toThrow();
  f.overrides.delete("workspaces.load");
  await tabs.controller.activate("saved:B");
  expect(tabs.current().name).toBe("B");
});

it("reselects visible A instead of accepting a pending closed B restore", async () => {
  const f = fixture([stored("A"), stored("B")]);
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const before = structuredClone([...f.rows]);
  const delay = deferred<unknown>();
  const started = deferred<void>();
  f.overrides.set("workspaces.load", () => {
    started.resolve();
    return delay.promise;
  });
  const pending = tabs.controller.activate("saved:B");
  await started.promise;
  expect(tabs.current().key).toBe(a);
  await tabs.controller.activate(a);
  delay.resolve(stored("B"));
  await pending;
  expect(tabs.current().key).toBe(a);
  expect(tabs.summary().open).toEqual([a]);
  expect(tabs.summary().closed).toContainEqual({ key: "saved:B", name: "B" });
  expect(f.writes().every((call) => call.path === "workspaces.setLayout")).toBe(
    true,
  );
  expect(f.writes().map((call) => call.input)).toEqual([
    { ids: ["A", "B"], activeId: "A", expectedRevision: 0 },
  ]);
  expect([...f.rows]).toEqual(before);
  // A same-tab selection without pending navigation remains a no-op.
  const calls = f.calls.length;
  await tabs.controller.activate(a);
  expect(f.calls).toHaveLength(calls);
  // Reordering and saving exercise persistence membership as well as runtime.
  await tabs.controller.reorder([a]);
  await tabs.save();
  expect(tabs.summary().failure).toBeNull();
  f.overrides.delete("workspaces.load");
  await tabs.controller.activate("saved:B");
  expect(tabs.current().name).toBe("B");
});

it("notifies the scene owner once when camera-only edits first become unsaved", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const key = tabs.current().key;
  const notify = vi.fn(() => activeInvestigationStatus(tabs.summary()));
  const scene = tabs.scene(key, "sample", notify).sceneState;
  const baseline = {
    scope: scene.scope,
    camera: { x: 0, y: 0, scale: 1 },
    positions: [{ id: "Ada", x: 1, y: 2, pinned: false }],
  };
  scene.onChange(baseline);
  expect(notify).not.toHaveBeenCalled();
  await tabs.save();
  scene.onChange({ ...baseline, camera: { x: 10, y: 20, scale: 2 } });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.results[0].value).toContain("Unsaved edits");
  scene.onChange({ ...baseline, camera: { x: 20, y: 30, scale: 2 } });
  expect(notify).toHaveBeenCalledTimes(1);
  await tabs.save();
  scene.onChange({
    ...baseline,
    positions: [{ id: "Ada", x: 3, y: 4, pinned: true }],
  });
  expect(notify).toHaveBeenCalledTimes(2);
  const calls = f.calls.length;
  const other = tabs.controller.create();
  scene.onChange({ ...baseline, camera: { x: 99, y: 99, scale: 3 } });
  expect(notify).toHaveBeenCalledTimes(2);
  expect(tabs.current().key).toBe(other);
  expect(f.calls).toHaveLength(calls);
});

it("saves two named samples through the actual proxy and restores only active state into real Explore", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  try {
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
    expect([...f.rows.values()][0].state).toMatchObject({
      savedAt: 1_800_000_000_000,
    });
    expect(tabs.summary().tabs.find((tab) => tab.key === a)?.dirty).toBe(false);
    const b = tabs.controller.create();
    clock.mockReturnValue(1_800_000_060_000);
    tabs.controller.edit(b, { name: "Saved B" });
    expect(tabs.scene(b, "sample").sceneState.initialState).toBeUndefined();
    await tabs.save();
    expect(tabs.summary().tabs.find((tab) => tab.key === b)?.savedAt).toBe(
      1_800_000_060_000,
    );
    await tabs.controller.activate(a);
    expect(tabs.summary().tabs.find((tab) => tab.key === a)?.savedAt).toBe(
      1_800_000_000_000,
    );
    clock.mockReturnValue(1_800_000_000_000);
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
    expect(
      reloaded.summary().closed.some((tab) => tab.name === "Saved B"),
    ).toBe(true);
    expect(
      reloaded.summary().tabs.find((tab) => tab.key === reloaded.current().key),
    ).toMatchObject({ dirty: false, stale: true, savedAt: 1_800_000_000_000 });
    harness.tabs = reloaded;
    try {
      const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
      expect(html).toContain("Active workspace: Saved A");
      expect(html).toContain("Save sample");
      expect(html).toContain("Clear local filters");
      expect(html).toContain("Persistence scene consumer");
      expect(html).toContain("Filters are session-only");
      expect(html).toContain('aria-label="Active investigation status"');
      expect(html).toContain("2027-01-15T08:00:00.000Z");
    } finally {
      harness.tabs = null;
    }
    expect(f.calls.every((call) => call.path.startsWith("workspaces."))).toBe(
      true,
    );
  } finally {
    clock.mockRestore();
  }
});

it("restores the last activated saved tab without another snapshot save", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  tabs.controller.edit(a, { name: "Saved A" });
  await tabs.save();
  const b = tabs.controller.create();
  tabs.controller.edit(b, { name: "Saved B" });
  await tabs.save();
  const rows = structuredClone([...f.rows]);
  const before = f.calls.length;
  await tabs.controller.activate(a);
  expect(f.calls.slice(before).map((call) => call.path)).toEqual([
    "workspaces.setLayout",
  ]);
  expect([...f.rows]).toEqual(rows);
  const reloaded = await f.tabs();
  const reloadStart = f.calls.length;
  await reloaded.initialize();
  expect(reloaded.current().name).toBe("Saved A");
  expect(f.calls.slice(reloadStart).map((call) => call.path)).toEqual([
    "workspaces.list",
    "workspaces.load",
  ]);
});

it("serializes rapid saved navigation and uses each acknowledged layout revision", async () => {
  const f = fixture([stored("A"), stored("B")]);
  let layout: Layout = {
    revision: 0,
    activeId: "A",
    tabs: ["A", "B"].map((id) => ({ id, name: id, revision: 1 })),
  };
  const started = deferred<void>();
  const release = deferred<void>();
  let writes = 0;
  f.overrides.set("workspaces.list", () => layout);
  f.overrides.set("workspaces.setLayout", async (input) => {
    const request = input as Parameters<WorkspaceOperations["setLayout"]>[0];
    writes++;
    if (writes === 1) {
      started.resolve();
      await release.promise;
    }
    expect(request.expectedRevision).toBe(layout.revision);
    layout = {
      revision: layout.revision + 1,
      activeId: request.activeId,
      tabs: request.ids.map((id) => {
        const tab = layout.tabs.find((tab) => tab.id === id);
        if (!tab) throw new Error("Unknown layout identity");
        return tab;
      }),
    };
    return layout;
  });
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const b = tabs.summary().closed.find((tab) => tab.name === "B");
  if (!b) throw new Error("Missing B");
  const first = tabs.controller.activate(b.key);
  await started.promise;
  const bKey = tabs.current().key;
  const second = tabs.controller.activate(a);
  const third = tabs.controller.activate(bKey);
  const last = tabs.controller.activate(a);
  expect(writes).toBe(1);
  release.resolve();
  await Promise.all([first, second, third, last]);
  expect(writes).toBe(2);
  expect(layout.activeId).toBe("A");
  expect(tabs.current().name).toBe("A");
  expect(tabs.summary().failure).toBeNull();
  const reloaded = await f.tabs();
  await reloaded.initialize();
  expect(reloaded.current().name).toBe("A");
  expect(f.calls.filter((call) => call.path === "workspaces.save")).toEqual([]);
});

it("queues saved navigation behind an explicit snapshot save without a busy loss", async () => {
  const f = fixture([stored("A"), stored("B")]);
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const b = tabs.summary().closed.find((tab) => tab.name === "B");
  if (!b) throw new Error("Missing B");
  await tabs.controller.activate(b.key);
  const bKey = tabs.current().key;
  await tabs.controller.activate(a);
  const started = deferred<Parameters<WorkspaceOperations["save"]>[0]>();
  const release = deferred<Workspace>();
  f.overrides.set("workspaces.save", (input) => {
    started.resolve(input as Parameters<WorkspaceOperations["save"]>[0]);
    return release.promise;
  });
  const saving = tabs.save();
  const request = await started.promise;
  const before = f.calls.length;
  const switching = tabs.controller.activate(bKey);
  expect(f.calls.slice(before)).toEqual([]);
  release.resolve({
    id: request.id,
    name: request.name,
    revision: request.expectedRevision + 1,
    state: request.state,
  });
  await saving;
  await switching;
  expect(tabs.current().name).toBe("B");
  expect(tabs.summary().failure).toBeNull();
  expect(f.calls.slice(before).map((call) => call.path)).toEqual([
    "workspaces.setLayout",
  ]);
  const reloaded = await f.tabs();
  await reloaded.initialize();
  expect(reloaded.current().name).toBe("B");
});

it.each(["conflict", "unavailable"])(
  "preserves snapshots and stops automatic metadata writes after %s",
  async (failure) => {
    const f = fixture([stored("A"), stored("B")]);
    const tabs = await f.tabs();
    await tabs.initialize();
    const a = tabs.current().key;
    const before = structuredClone([...f.rows]);
    f.overrides.set("workspaces.setLayout", () => {
      if (failure === "unavailable") throw new Error("offline");
      return new Response(
        JSON.stringify({
          error: {
            message: "Layout conflict",
            code: -32009,
            data: {
              code: "CONFLICT",
              httpStatus: 409,
              path: "workspaces.setLayout",
            },
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    });
    const b = tabs.summary().closed.find((tab) => tab.name === "B");
    if (!b) throw new Error("Missing B");
    await tabs.controller.activate(b.key);
    expect(tabs.summary().failure).toBe(failure);
    const writes = f.writes().length;
    await tabs.controller.activate(a);
    await tabs.controller.reorder([...tabs.summary().open].reverse());
    expect(f.writes()).toHaveLength(writes);
    expect([...f.rows]).toEqual(before);
    expect(tabs.summary().failure).toBe(failure);
    const local = tabs.controller.create();
    await tabs.controller.reorder([...tabs.summary().open].reverse());
    expect(tabs.current().key).toBe(local);
    expect(f.writes()).toHaveLength(writes);
  },
);

it("persists saved ordering and close navigation without saving or deleting snapshots", async () => {
  const f = fixture([stored("A"), stored("B")]);
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const b = tabs.summary().closed.find((tab) => tab.name === "B");
  if (!b) throw new Error("Missing B");
  await tabs.controller.activate(b.key);
  const bKey = tabs.current().key;
  const before = structuredClone([...f.rows]);
  await tabs.controller.reorder([bKey, a]);
  expect(f.writes().at(-1)?.input).toMatchObject({
    ids: ["B", "A"],
    activeId: "B",
  });
  await tabs.controller.close(bKey);
  expect(f.writes().at(-1)?.input).toMatchObject({
    ids: ["A", "B"],
    activeId: "A",
  });
  expect([...f.rows]).toEqual(before);
  const writes = f.writes().length;
  const local = tabs.controller.create();
  await tabs.controller.reorder([local, a]);
  expect(f.writes()).toHaveLength(writes);
  const reload = await f.tabs();
  await reload.initialize();
  expect(reload.current().name).toBe("A");
  expect(reload.summary().closed.some((tab) => tab.name === "B")).toBe(true);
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

it("explicitly saves independent projections and hidden selection across named tabs and reload", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const first = {
    sourceId: "Ada",
    direction: "incoming" as const,
    relationshipType: "KNOWS",
  };
  const second = { sourceId: "Grace", direction: "outgoing" as const };
  tabs.controller.edit(a, { name: "Incoming Ada" });
  tabs.filter(a, "sample").onFilterChange(first);
  tabs.updateView(a, {
    ...tabs.current().view,
    selection: { kind: "node", id: "Grace" },
  });
  await tabs.save();
  expect(f.writes()).toEqual([]);
  await tabs.save({ includeFilters: true });
  expect(tabs.summary().failure).toBeNull();
  const b = tabs.controller.create();
  tabs.controller.edit(b, { name: "Outgoing Grace" });
  tabs.filter(b, "sample").onFilterChange(second);
  await tabs.save({ includeFilters: true });
  expect(tabs.summary().failure).toBeNull();
  await tabs.controller.activate(a);
  expect(tabs.filter(a, "sample").filter).toEqual(first);
  await tabs.save({ includeFilters: true });
  const before = f.calls.length;
  const reload = await f.tabs();
  await reload.initialize();
  expect(f.calls.slice(before).map((c) => c.path)).toEqual([
    "workspaces.list",
    "workspaces.load",
  ]);
  expect(reload.current().name).toBe("Incoming Ada");
  const filter = reload.filter(reload.current().key, "sample").filter;
  expect(filter).toEqual(first);
  expect(
    projectLoadedGraph(
      { graph: reload.current().sample, scope: null },
      filter,
      reload.current().view.selection ?? undefined,
    ).selection.state,
  ).toBe("filtered-out");
  harness.tabs = reload;
  try {
    const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
    expect(html).toContain("is hidden by local");
    expect(html).not.toContain('data-entity-id="Grace"');
    expect(html).toContain('data-entity-id="Ada"');
  } finally {
    harness.tabs = null;
  }
  const writes = f.writes().length;
  const other = reload
    .summary()
    .closed.find((tab) => tab.name === "Outgoing Grace");
  expect(other).toBeDefined();
  if (!other) throw new Error("Missing saved second tab");
  await reload.controller.activate(other.key);
  expect(reload.filter(reload.current().key, "sample").filter).toEqual(second);
  expect(reload.current().name).toBe("Outgoing Grace");
  expect(f.writes()).toHaveLength(writes + 1);
  expect(f.writes().at(-1)?.path).toBe("workspaces.setLayout");
  expect(
    [...f.rows.values()].every(
      (row) => row.state.snapshot?.nodes.length === graph.nodes.length,
    ),
  ).toBe(true);
  harness.tabs = reload;
  try {
    const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
    expect(html).toContain("Save sample including filters");
    expect(html).toContain("Filters are session-only by");
  } finally {
    harness.tabs = null;
  }
});

it("retains explicit projection edits and saved records after a real proxy conflict", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const key = tabs.current().key;
  tabs
    .filter(key, "sample")
    .onFilterChange({ sourceId: "Ada", direction: "incoming" });
  await tabs.save({ includeFilters: true });
  const before = structuredClone([...f.rows]);
  const writes = f.writes().length;
  tabs
    .filter(key, "sample")
    .onFilterChange({ sourceId: "Grace", direction: "outgoing" });
  f.overrides.set(
    "workspaces.save",
    () =>
      new Response(
        JSON.stringify({
          error: {
            message: "Workspace conflict",
            code: -32009,
            data: {
              code: "CONFLICT",
              httpStatus: 409,
              path: "workspaces.save",
            },
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
  );
  await tabs.save({ includeFilters: true });
  expect(tabs.summary().failure).toBe("conflict");
  expect(tabs.summary().tabs.find((tab) => tab.key === key)?.savedAt).toBe(
    before[0][1].state.savedAt,
  );
  expect(activeInvestigationStatus(tabs.summary())).toContain("Save conflict");
  expect(activeInvestigationStatus(tabs.summary())).toContain("Unsaved edits");
  expect(tabs.summary().tabs.find((tab) => tab.key === key)?.dirty).toBe(true);
  expect(tabs.filter(key, "sample").filter).toEqual({
    sourceId: "Grace",
    direction: "outgoing",
  });
  expect([...f.rows]).toEqual(before);
  expect(f.writes()).toHaveLength(writes + 1);
  expect(f.writes().at(-1)?.path).toBe("workspaces.save");
});

it.each([
  "unknown-source",
  "unknown-type",
  "malformed",
  "legacy",
  "mixed",
  "live",
  "stale",
])("refuses %s persisted projections without writes", async (kind) => {
  const row: Workspace = {
    ...stored("projected", 3),
    state: {
      ...sampleState(graph),
      exploreProjection: { sourceId: "Ada", direction: "incoming" },
    },
  };
  const f = fixture([row]);
  const value = { ...structuredClone(row) };
  if (kind === "unknown-source")
    value.state = {
      ...value.state,
      exploreProjection: { sourceId: "missing" },
    };
  if (kind === "unknown-type")
    value.state = {
      ...value.state,
      exploreProjection: { relationshipType: "missing" },
    };
  if (kind === "malformed")
    value.state = {
      ...value.state,
      exploreProjection: { sourceId: "x".repeat(1025) },
    };
  if (kind === "legacy")
    value.state = {
      ...value.state,
      filters: { ...value.state.filters, hiddenNodeIds: ["Ada"] },
    };
  if (kind === "mixed")
    value.state = {
      ...value.state,
      snapshot: {
        ...graph,
        nodes: [...graph.nodes, { id: "foreign", labels: [], properties: {} }],
      },
    };
  if (kind === "live")
    value.state = { ...value.state, sourceMode: "user-snapshot" };
  if (kind === "stale") value.revision = 2;
  f.overrides.set("workspaces.load", () => value);
  const before = structuredClone([...f.rows]);
  const tabs = await f.tabs();
  await tabs.initialize();
  await tabs.save({ includeFilters: true });
  expect(f.writes()).toEqual([]);
  expect([...f.rows]).toEqual(before);
  expect(tabs.summary().failure).not.toBeNull();
});

it.each(["source", "type", "malformed", "stale", "mixed", "live"])(
  "refuses explicit %s filter saves before writes",
  async (kind) => {
    const f = fixture();
    const tabs = await f.tabs();
    await tabs.initialize();
    const session = tabs.current();
    tabs
      .filter(session.key, "sample")
      .onFilterChange(
        kind === "source"
          ? { sourceId: "missing" }
          : kind === "type"
            ? { relationshipType: "missing" }
            : kind === "malformed"
              ? { sourceId: "x".repeat(1025) }
              : { sourceId: "Ada" },
      );
    if (kind === "stale") session.sample = structuredClone(graph);
    if (kind === "mixed") {
      session.sample = {
        ...graph,
        nodes: [...graph.nodes, { id: "foreign", labels: [], properties: {} }],
      };
      tabs.filter(session.key, "sample").onFilterChange({ sourceId: "Ada" });
    }
    if (kind === "live")
      tabs.updateView(session.key, { ...session.view, mode: "live" });
    await tabs.save({ includeFilters: true });
    expect(f.writes()).toEqual([]);
    expect(f.rows.size).toBe(0);
    expect(tabs.summary().failure).not.toBeNull();
  },
);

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
  expect(
    tabs.summary().tabs.find((tab) => tab.key === tabs.current().key)?.savedAt,
  ).toBeNull();
  expect(activeInvestigationStatus(tabs.summary())).toContain(
    "Saved time unknown",
  );
  expect(f.writes()).toEqual([]);
});

it("preserves last saved time and stale status after dirty edits and a failed save", async () => {
  const row = {
    ...stored("saved"),
    state: { ...sampleState(graph), savedAt: 1_700_000_000_000 },
  };
  const f = fixture([row]);
  const tabs = await f.tabs();
  await tabs.initialize();
  const key = tabs.current().key;
  const expired = tabs.filter(key, "sample");
  tabs.controller.edit(key, { name: "Unsaved name" });
  expect(activeInvestigationStatus(tabs.summary())).toContain("Unsaved edits");
  expect(activeInvestigationStatus(tabs.summary())).toContain("Stale");
  f.overrides.set("workspaces.save", () => {
    throw new Error("offline");
  });
  await tabs.save();
  expect(tabs.summary().tabs.find((tab) => tab.key === key)).toMatchObject({
    savedAt: 1_700_000_000_000,
    dirty: true,
    stale: true,
    status: "failed",
  });
  expect(activeInvestigationStatus(tabs.summary())).toContain(
    "retry the action",
  );
  expect(f.rows.get(row.id)).toEqual(row);
  const other = tabs.controller.create();
  expired.onFilterChange({ sourceId: "Ada" });
  expect(tabs.summary().failure).toBeNull();
  expect(
    tabs.summary().tabs.find((tab) => tab.key === other)?.savedAt,
  ).toBeNull();
  expect(tabs.filter(other, "sample").filter).toEqual({});
  await tabs.controller.activate(key);
  expect(tabs.summary().failure).toBe("unavailable");
});

it("shows catalog failure on the affected investigation without issuing writes", async () => {
  const f = fixture();
  f.overrides.set("workspaces.list", () => {
    throw new Error("offline");
  });
  const tabs = await f.tabs();
  await tabs.initialize();
  expect(tabs.summary().failure).toBe("unavailable");
  expect(activeInvestigationStatus(tabs.summary())).toContain(
    "retry the action",
  );
  expect(f.writes()).toEqual([]);
});

it("attributes late save acknowledgements to their real tab and keeps later edits unsaved", async () => {
  const f = fixture();
  const tabs = await f.tabs();
  await tabs.initialize();
  const a = tabs.current().key;
  const response = deferred<unknown>();
  const started = deferred<Parameters<WorkspaceOperations["save"]>[0]>();
  f.overrides.set("workspaces.save", (input) => {
    started.resolve(input as Parameters<WorkspaceOperations["save"]>[0]);
    return response.promise;
  });
  const saving = tabs.save();
  const request = await started.promise;
  const b = tabs.controller.create();
  await tabs.controller.activate(a);
  tabs.controller.edit(a, { name: "Later edit" });
  await tabs.controller.activate(b);
  response.resolve({
    id: request.id,
    name: request.name,
    revision: request.expectedRevision + 1,
    state: request.state,
  });
  await saving;
  expect(tabs.current().key).toBe(b);
  expect(tabs.summary().tabs.find((tab) => tab.key === b)).toMatchObject({
    dirty: true,
    savedAt: null,
  });
  expect(tabs.summary().tabs.find((tab) => tab.key === a)).toMatchObject({
    name: "Later edit",
    dirty: true,
    savedAt: (request.state as { savedAt?: number }).savedAt,
  });
  expect(f.calls.some((call) => call.path === "workspaces.setLayout")).toBe(
    false,
  );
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
