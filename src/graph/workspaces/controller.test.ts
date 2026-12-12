import { describe, expect, it } from "vitest";
import { createWorkspaceController } from "./controller";
import {
  decodeState,
  type Layout,
  TabFailure,
  type Workspace,
  type WorkspaceOperations,
  type WorkspaceState,
} from "./model";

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
      { id: "a", labels: ["Person"], properties: { name: "Ada" } },
      { id: "b", labels: ["Person"], properties: { name: "Grace" } },
    ],
    relationships: [
      {
        id: "one",
        source: "a",
        target: "b",
        type: "KNOWS",
        properties: { year: 2020 },
      },
      {
        id: "two",
        source: "a",
        target: "b",
        type: "KNOWS",
        properties: { year: 2022 },
      },
    ],
  },
};
const saved = (id: string, revision = 0): Workspace => ({
  id,
  name: id,
  revision,
  state: structuredClone(sample),
});
function fixture(initial: Workspace[] = []) {
  const rows = new Map(initial.map((row) => [row.id, row]));
  let layout: Layout = {
    revision: 0,
    tabs: initial.map(({ id, name, revision }) => ({ id, name, revision })),
    activeId: initial[0]?.id ?? null,
  };
  const loads: string[] = [];
  const saves: Parameters<WorkspaceOperations["save"]>[0][] = [];
  const port: WorkspaceOperations = {
    async list() {
      return structuredClone(layout);
    },
    async load({ id }) {
      loads.push(id);
      return structuredClone(rows.get(id));
    },
    async create({ name }) {
      const row = { ...saved(`saved-${rows.size}`), name };
      rows.set(row.id, row);
      layout = {
        revision: layout.revision + 1,
        activeId: row.id,
        tabs: [...layout.tabs, { id: row.id, name, revision: 0 }],
      };
      return structuredClone(row);
    },
    async save(input) {
      saves.push(structuredClone(input));
      const row = rows.get(input.id);
      if (!row || row.revision !== input.expectedRevision)
        throw new TabFailure({ kind: "conflict" });
      const value = {
        id: input.id,
        name: input.name,
        revision: row.revision + 1,
        state: input.state,
      };
      rows.set(value.id, value);
      layout = {
        ...layout,
        tabs: layout.tabs.map((t) =>
          t.id === value.id
            ? { id: value.id, name: value.name, revision: value.revision }
            : t,
        ),
      };
      return structuredClone(value);
    },
    async setLayout(input) {
      if (input.expectedRevision !== layout.revision)
        throw new TabFailure({ kind: "conflict" });
      expect([...input.ids].sort()).toEqual([...rows.keys()].sort());
      layout = {
        revision: layout.revision + 1,
        activeId: input.activeId,
        tabs: input.ids.map((id) => {
          const row = rows.get(id) as Workspace;
          return { id, name: row.name, revision: row.revision };
        }),
      };
      return structuredClone(layout);
    },
  };
  return { port, loads, saves, rows };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
describe("independent workspace tabs", () => {
  it("shows Explore synchronously and never reads a live source or automatically saves", async () => {
    const f = fixture();
    const controller = createWorkspaceController(f.port, sample);
    expect(controller.getState().tabs[0]).toMatchObject({
      name: "Explore",
      source: "sample",
      state: sample,
    });
    await controller.initialize();
    expect(f.loads).toEqual([]);
    expect(f.saves).toEqual([]);
  });
  it("isolates two graphs, drafts, source, camera, pins, positions, filters and selection across switch/close/reopen", async () => {
    const f = fixture();
    const c = createWorkspaceController(f.port, sample);
    const a = c.getState().active;
    c.edit(a, {
      queryDraft: "sensitive literal",
      state: {
        ...sample,
        camera: { x: 50, y: 4, zoom: 2 },
        pins: ["a"],
        positions: [{ id: "a", x: 2, y: 3 }],
        selection: { kind: "relationship", id: "two" },
        filters: { ...sample.filters, hiddenRelationshipIds: ["one"] },
      },
    });
    const before = c.recover(a);
    const b = c.create("Other");
    c.edit(b, {
      queryDraft: "second",
      source: "live",
      state: {
        ...sample,
        snapshot: {
          nodes: [{ id: "z", labels: [], properties: {} }],
          relationships: [],
        },
      },
    });
    await c.activate(a);
    expect(c.recover(a)).toEqual(before);
    c.reorder([b, a]);
    c.close(a);
    await c.activate(a);
    expect(c.recover(a)).toEqual(before);
    expect(c.recover(b).state.snapshot?.nodes[0].id).toBe("z");
    expect(f.loads).toEqual([]);
    const escaped = c.getState();
    escaped.open.length = 0;
    expect(c.getState().open).toHaveLength(2);
    c.close(a);
    c.close(b);
    expect(c.recover(c.getState().active).name).toBe("Explore");
    expect(c.recover(a)).toEqual(before);
  });
  it("loads only last active snapshot and persists complete catalog despite closed views", async () => {
    const f = fixture([saved("b", 4), saved("a", 2), saved("closed")]);
    const c = createWorkspaceController(f.port, sample);
    await c.initialize();
    expect(f.loads).toEqual(["b"]);
    expect(c.recover("b")).toMatchObject({
      revision: 4,
      source: "sample",
      stale: true,
      savedAt: null,
    });
    await c.activate("a");
    c.reorder(["a", "b"]);
    c.close("b");
    await c.persistLayout();
    expect(c.getState().catalog.tabs.map((t) => t.id)).toEqual([
      "a",
      "b",
      "closed",
    ]);
    const reloaded = createWorkspaceController(f.port, sample);
    await reloaded.initialize();
    expect(reloaded.getState().active).toBe("a");
    expect(f.loads).toEqual(["b", "a", "a"]);
  });
  it("ignores delayed restore after switching and protects edits made during restore", async () => {
    const f = fixture([saved("a"), saved("b")]);
    const delay = deferred<unknown>();
    const started = deferred<void>();
    f.port.load = ({ id }) => {
      if (id === "a") {
        started.resolve();
        return delay.promise;
      }
      return Promise.resolve(saved(id));
    };
    const c = createWorkspaceController(f.port, sample);
    const first = c.initialize();
    await started.promise;
    await c.activate("b");
    c.edit("a", { queryDraft: "unsaved", state: sample });
    delay.resolve(saved("a", 9));
    await first;
    expect(c.getState().active).toBe("b");
    expect(c.recover("a")).toMatchObject({
      queryDraft: "unsaved",
      dirty: true,
      revision: 0,
    });
  });
  it("retains unsaved work on failed or malformed restore and catalog retrieval", async () => {
    const f = fixture([saved("a")]);
    const delay = deferred<unknown>();
    f.port.list = () => delay.promise;
    const c = createWorkspaceController(f.port, sample);
    const key = c.getState().active;
    const init = c.initialize();
    c.edit(key, { queryDraft: "keep" });
    delay.resolve({
      revision: 0,
      activeId: "a",
      tabs: [{ id: "a", name: "a", revision: 0 }],
    });
    await init;
    expect(c.getState().active).toBe(key);
    f.port.load = async () => ({
      ...saved("a"),
      state: {
        ...sample,
        snapshot: { nodes: [], relationships: sample.snapshot?.relationships },
      },
    });
    await c.activate("a");
    expect(c.recover("a").status).toBe("failed");
    expect(c.recover(key).queryDraft).toBe("keep");
    await c.activate(key);
    expect(c.recover(key).queryDraft).toBe("keep");
  });
  it("saves only approved DTOs and advances independent revisions; conflicts preserve edits", async () => {
    const f = fixture([saved("a", 2), saved("b", 7)]);
    const c = createWorkspaceController(f.port, sample, () => 123);
    await c.initialize();
    c.edit("a", { queryDraft: "secret", source: "live" });
    await c.save("a");
    expect(c.getState().failure).toBe("approval");
    expect(f.saves).toEqual([]);
    await c.save("a", true);
    expect(f.saves[0]).toEqual({
      id: "a",
      expectedRevision: 2,
      name: "a",
      state: { ...sample, sourceMode: "user-snapshot" },
      approveLiveSnapshot: true,
    });
    expect(c.recover("a")).toMatchObject({
      revision: 3,
      savedAt: 123,
      dirty: false,
      queryDraft: "secret",
    });
    expect(f.rows.get("b")?.revision).toBe(7);
    f.rows.set("a", saved("a", 20));
    c.edit("a", { queryDraft: "keep conflict" });
    await c.save("a", true);
    expect(c.recover("a")).toMatchObject({
      revision: 3,
      dirty: true,
      queryDraft: "keep conflict",
      status: "conflict",
    });
  });
  it("keeps edits made while saving and reuses created identity after a failed save", async () => {
    const f = fixture();
    const c = createWorkspaceController(f.port, sample);
    const key = c.getState().active;
    f.port.save = async () => {
      throw new TabFailure({ kind: "unavailable" });
    };
    await c.save(key);
    expect(c.recover(key)).toMatchObject({ savedId: "saved-0", dirty: true });
    expect(f.rows.size).toBe(1);
    const delayed = deferred<unknown>();
    f.port.save = () => delayed.promise;
    const pending = c.save(key);
    c.edit(key, {
      queryDraft: "newer",
      state: { ...sample, camera: { x: 9, y: 9, zoom: 3 } },
    });
    delayed.resolve(saved("saved-0", 1));
    await pending;
    expect(c.recover(key)).toMatchObject({
      dirty: true,
      revision: 1,
      queryDraft: "newer",
      state: { camera: { x: 9, y: 9, zoom: 3 } },
    });
    expect(f.rows.size).toBe(1);
  });
  it.each([
    { failed: false, edited: false },
    { failed: false, edited: true },
    { failed: true, edited: false },
    { failed: true, edited: true },
  ])(
    "blocks placeholder saves with failed=$failed edited=$edited",
    async ({ failed, edited }) => {
      const f = fixture([saved("a", 4)]);
      const delay = deferred<unknown>();
      const started = deferred<void>();
      f.port.load = () => {
        started.resolve();
        return delay.promise;
      };
      const c = createWorkspaceController(f.port, sample);
      const init = c.initialize();
      await started.promise;
      if (failed) {
        delay.resolve(undefined);
        await init;
      }
      if (edited)
        c.edit("a", {
          name: "Renamed",
          queryDraft: "keep this draft",
          state: sample,
        });
      try {
        await c.save("a");
        expect(f.saves).toEqual([]);
        expect(f.rows.get("a")).toEqual(saved("a", 4));
        if (edited) expect(c.recover("a").queryDraft).toBe("keep this draft");
      } finally {
        delay.resolve(saved("a", 4));
        await init;
      }
    },
  );
  it("rejects executable and malformed state without invoking getters", () => {
    let invoked = false;
    expect(() =>
      decodeState({
        get version() {
          invoked = true;
          return 1;
        },
      }),
    ).toThrow();
    expect(invoked).toBe(false);
    expect(() => decodeState({ ...sample, pins: ["missing"] })).toThrow();
    expect(() => decodeState({ ...sample, queryDraft: "secret" })).toThrow();
  });
});
