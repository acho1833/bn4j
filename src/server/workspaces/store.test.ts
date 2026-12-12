import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  emptyState,
  LIMITS,
  openWorkspaceStore,
  type WorkspaceState,
  type WorkspaceStore,
} from "./index";

const run = Effect.runPromise;
const directories: string[] = [];
const stores: WorkspaceStore[] = [];
function directory() {
  const path = mkdtempSync(join(tmpdir(), "bn4j-workspaces-"));
  directories.push(path);
  return path;
}
async function open(path = directory()) {
  const store = await run(openWorkspaceStore({ directory: path }));
  stores.push(store);
  return store;
}
afterEach(async () => {
  for (const store of stores.splice(0)) await run(store.close());
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
const snapshot: WorkspaceState = {
  ...emptyState,
  sourceMode: "synthetic",
  snapshot: {
    nodes: [
      {
        id: "node:α|1",
        labels: ["Anything"],
        properties: {
          integer: "9223372036854775807",
          nested: { values: [true, null, 1.25] },
        },
      },
    ],
    relationships: ["r:1", "r:2"].map((id) => ({
      id,
      source: "node:α|1",
      target: "node:α|1",
      type: "ANY",
      properties: {},
    })),
  },
  filters: {
    nodeLabels: ["Anything"],
    relationshipTypes: ["ANY"],
    hiddenNodeIds: [],
    hiddenRelationshipIds: ["r:2"],
  },
  lastSuccessfulRead: {
    operation: "neighborhood",
    nodeId: "node:α|1",
    direction: "both",
    relationshipType: null,
    limit: 50,
  },
  camera: { x: -12.5, y: 9, zoom: 2 },
  pins: ["node:α|1"],
  positions: [{ id: "node:α|1", x: 2, y: 3 }],
  selection: { kind: "relationship", id: "r:2" },
};
async function kind<A>(effect: Effect.Effect<A, { kind: string }>) {
  return (await run(Effect.flip(effect))).kind;
}

describe("local workspace SQLite store", () => {
  it("reopens two independent named tabs, active order and exact snapshot identities", async () => {
    const path = directory();
    const store = await open(path);
    const a = await run(store.create("A ' ; DROP TABLE tabs;"));
    const b = await run(store.create("B"));
    await run(store.save(a.id, 0, { name: a.name, state: snapshot }));
    const layout = await run(store.list());
    await run(store.setLayout(layout.revision, [b.id, a.id], a.id));
    await run(store.close());
    const reopened = await open(path);
    expect((await run(reopened.list())).tabs.map((t) => t.id)).toEqual([
      b.id,
      a.id,
    ]);
    expect((await run(reopened.list())).activeId).toBe(a.id);
    expect((await run(reopened.load(a.id))).state).toEqual(snapshot);
    expect((await run(reopened.load(b.id))).state).toEqual(emptyState);
    await run(
      reopened.save(b.id, 0, {
        name: "renamed",
        state: { ...emptyState, camera: { x: 5, y: 6, zoom: 3 } },
      }),
    );
    expect((await run(reopened.load(a.id))).state).toEqual(snapshot);
  });
  it("rejects stale saves across real handles and stale layout revisions", async () => {
    const path = directory();
    const first = await open(path);
    const second = await open(path);
    const tab = await run(first.create("one"));
    const layout = await run(first.list());
    await run(second.save(tab.id, 0, { name: "winner", state: snapshot }));
    expect(
      await kind(first.save(tab.id, 0, { name: "loser", state: emptyState })),
    ).toBe("conflict");
    await run(second.setLayout(layout.revision, [tab.id], tab.id));
    expect(await kind(first.setLayout(layout.revision, [tab.id], tab.id))).toBe(
      "conflict",
    );
    expect((await run(first.load(tab.id))).name).toBe("winner");
  });
  it.each([
    [{ ...emptyState, version: 2 }, "version"],
    [{ ...emptyState, headers: { authorization: "secret" } }, "validation"],
    [{ ...emptyState, rawQuery: "MATCH (n) RETURN n" }, "validation"],
    [{ ...emptyState, camera: { x: NaN, y: 0, zoom: 1 } }, "validation"],
    [{ ...snapshot, pins: ["wrong"] }, "validation"],
    [{ ...snapshot, selection: { kind: "node", id: "r:2" } }, "validation"],
    [
      { ...snapshot, snapshot: { ...snapshot.snapshot, nodes: [] } },
      "validation",
    ],
    [
      {
        ...emptyState,
        sourceMode: "empty",
        snapshot: { nodes: [], relationships: [] },
      },
      "validation",
    ],
    [
      {
        ...snapshot,
        snapshot: {
          ...snapshot.snapshot,
          relationships: [
            snapshot.snapshot?.relationships[0],
            snapshot.snapshot?.relationships[0],
          ],
        },
      },
      "validation",
    ],
    [{ ...emptyState, camera: { x: 0, y: 0, zoom: 0 } }, "validation"],
    [
      { ...emptyState, filters: { ...emptyState.filters, password: "secret" } },
      "validation",
    ],
    [
      {
        ...snapshot,
        snapshot: {
          nodes: [
            {
              id: "a",
              labels: [],
              properties: { value: Number.MAX_SAFE_INTEGER + 1 },
            },
          ],
          relationships: [],
        },
      },
      "validation",
    ],
  ])(
    "preserves prior state after invalid input %#",
    async (state, expected) => {
      const store = await open();
      const tab = await run(store.create("valid"));
      await run(store.save(tab.id, 0, { name: "valid", state: snapshot }));
      expect(
        await kind(
          store.save(tab.id, 1, {
            name: "bad",
            state: state as WorkspaceState,
          }),
        ),
      ).toBe(expected);
      expect(await run(store.load(tab.id))).toEqual({
        ...tab,
        revision: 1,
        state: snapshot,
      });
    },
  );
  it("bounds bytes, graph counts, recursion and tab counts explicitly", async () => {
    const store = await open();
    const tab = await run(store.create("tab"));
    const graph = {
      nodes: [
        {
          id: "a",
          labels: [],
          properties: { large: "x".repeat(LIMITS.bytes) },
        },
      ],
      relationships: [],
    };
    expect(
      await kind(
        store.save(tab.id, 0, {
          name: "large",
          state: { ...snapshot, snapshot: graph },
        }),
      ),
    ).toBe("limit");
    const many = {
      nodes: Array.from({ length: LIMITS.nodes + 1 }, (_, n) => ({
        id: String(n),
        labels: [],
        properties: {},
      })),
      relationships: [],
    };
    expect(
      await kind(
        store.save(tab.id, 0, {
          name: "many",
          state: { ...snapshot, snapshot: many },
        }),
      ),
    ).toBe("limit");
    let deep: unknown = null;
    for (let n = 0; n < LIMITS.depth + 1; n++) deep = { child: deep };
    expect(
      await kind(
        store.save(tab.id, 0, {
          name: "deep",
          state: { ...emptyState, extra: deep } as WorkspaceState,
        }),
      ),
    ).toBe("limit");
    for (let n = 1; n < LIMITS.workspaces; n++)
      await run(store.create(String(n)));
    expect(await kind(store.create("overflow"))).toBe("limit");
    expect((await run(store.load(tab.id))).revision).toBe(0);
  });
  it("rolls back an interrupted statement, preserves other tabs and survives reopen", async () => {
    const path = directory();
    const store = await open(path);
    const a = await run(store.create("a"));
    const b = await run(store.create("b"));
    const raw = new DatabaseSync(join(path, "workspaces.sqlite"));
    raw.exec(
      "CREATE TRIGGER interrupt_save AFTER UPDATE ON tabs BEGIN SELECT RAISE(ABORT,'private graph error'); END",
    );
    const error = await run(
      Effect.flip(store.save(a.id, 0, { name: "changed", state: snapshot })),
    );
    expect(error.kind).toBe("storage");
    expect(JSON.stringify(error)).not.toContain("private graph error");
    raw.close();
    await run(store.close());
    const reopened = await open(path);
    expect(await run(reopened.load(a.id))).toEqual(a);
    expect(await run(reopened.load(b.id))).toEqual(b);
  });
  it("does no work for pre-interrupted Effect", async () => {
    const store = await open();
    const tab = await run(store.create("a"));
    await expect(
      run(store.save(tab.id, 0, { name: "bad", state: snapshot }), {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toBeDefined();
    expect(await run(store.load(tab.id))).toEqual(tab);
  });
  it("lists metadata without decoding graphs; refuses overwriting corrupt or unsupported state", async () => {
    const path = directory();
    const store = await open(path);
    const tab = await run(store.create("a"));
    const raw = new DatabaseSync(join(path, "workspaces.sqlite"));
    raw
      .prepare("UPDATE tabs SET snapshot=? WHERE id=?")
      .run("broken json", tab.id);
    expect((await run(store.list())).tabs[0].id).toBe(tab.id);
    expect(
      await kind(
        store.save(tab.id, 0, { name: "replacement", state: snapshot }),
      ),
    ).toBe("storage");
    raw
      .prepare("UPDATE tabs SET snapshot=NULL,state=? WHERE id=?")
      .run('{"version":2}', tab.id);
    expect(
      await kind(
        store.save(tab.id, 0, { name: "replacement", state: snapshot }),
      ),
    ).toBe("version");
    raw.close();
  });
  it("does not reset corrupt or future databases", async () => {
    const corrupt = directory();
    const file = join(corrupt, "workspaces.sqlite");
    writeFileSync(file, "not sqlite");
    expect(await kind(openWorkspaceStore({ directory: corrupt }))).toBe(
      "storage",
    );
    expect(readFileSync(file, "utf8")).toBe("not sqlite");
    const future = directory();
    const raw = new DatabaseSync(join(future, "workspaces.sqlite"));
    raw.exec("PRAGMA user_version=9");
    raw.close();
    expect(await kind(openWorkspaceStore({ directory: future }))).toBe(
      "version",
    );
  });
  it("rejects invalid ordering, missing IDs and operations after close", async () => {
    const store = await open();
    const a = await run(store.create("a"));
    const b = await run(store.create("b"));
    const layout = await run(store.list());
    for (const [ids, active] of [
      [[a.id, a.id], a.id],
      [[a.id], a.id],
      [[a.id, b.id], "missing"],
    ] as const)
      expect(await kind(store.setLayout(layout.revision, ids, active))).toBe(
        "validation",
      );
    expect(await kind(store.load("missing"))).toBe("missing");
    expect(await run(store.list())).toEqual(layout);
    await run(store.close());
    await run(store.close());
    expect(await kind(store.list())).toBe("closed");
  });
  it("rejects storage inside the checkout", async () => {
    expect(await kind(openWorkspaceStore({ directory: process.cwd() }))).toBe(
      "configuration",
    );
  });
});
