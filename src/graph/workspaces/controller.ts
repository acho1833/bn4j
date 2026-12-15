import { Effect } from "effect";
import {
  decodeLayout,
  decodeState,
  decodeWorkspace,
  type Layout,
  plainCopy,
  TabFailure,
  type WorkspaceOperations,
  type WorkspaceState,
} from "./model";

export interface Investigation {
  readonly key: string;
  readonly savedId: string | null;
  /** New local state or a successfully restored saved state; edits cannot grant this. */
  readonly restored: boolean;
  readonly revision: number;
  readonly name: string;
  readonly state: WorkspaceState;
  readonly queryDraft: string;
  readonly source: "sample" | "live" | "offline" | "empty";
  readonly dirty: boolean;
  readonly edit: number;
  readonly savedAt: number | null;
  readonly stale: boolean;
  readonly status: "ready" | "loading" | "failed" | "conflict";
}

/** In-memory owner only. The supplied sample is never read from a live source.
 * No browser storage, logging, query execution or automatic snapshot writes.
 * Closed views remain recoverable for this controller's lifetime.
 */
export function createWorkspaceController(
  operations: WorkspaceOperations,
  sample: WorkspaceState,
  now: () => number = Date.now,
) {
  const seed = decodeState(sample);
  if (seed.sourceMode !== "synthetic" || !seed.snapshot?.nodes.length)
    throw new TabFailure({ kind: "validation" });
  let serial = 0;
  let generation = 0;
  let busy = false;
  let initialized = false;
  let layout: Layout = { revision: 0, activeId: null, tabs: [] };
  const drafts = new Map<string, Investigation>();
  let open: string[] = [];
  let active = "";
  let failure: TabFailure["kind"] | null = null;
  function explore(name = "Explore") {
    if (!name.length || name.length > 200)
      throw new TabFailure({ kind: "validation" });
    const key = `local:${++serial}`;
    drafts.set(key, {
      key,
      savedId: null,
      restored: true,
      revision: 0,
      name,
      state: decodeState(seed),
      queryDraft: "",
      source: "sample",
      dirty: true,
      edit: 0,
      savedAt: null,
      stale: false,
      status: "ready",
    });
    open.push(key);
    active = key;
    generation++;
    return key;
  }
  explore();
  const current = (key: string) => {
    const tab = drafts.get(key);
    if (!tab) throw new TabFailure({ kind: "validation" });
    return tab;
  };
  function put(tab: Investigation) {
    drafts.set(tab.key, tab);
  }
  async function attempt<T>(work: () => Promise<T>): Promise<T | null> {
    return Effect.runPromise(
      Effect.tryPromise({
        try: work,
        catch: (error) =>
          error instanceof TabFailure
            ? error
            : new TabFailure({ kind: "unavailable" }),
      }).pipe(
        Effect.match({
          onSuccess: (value) => {
            failure = null;
            return value;
          },
          onFailure: (error) => {
            failure = error.kind;
            return null;
          },
        }),
      ),
    );
  }
  async function restore(key: string) {
    const before = current(key);
    if (!before.savedId || before.dirty || before.status === "ready") return;
    const token = ++generation;
    put({ ...before, status: "loading" });
    const loaded = await attempt(async () => {
      const value = decodeWorkspace(
        await operations.load({ id: before.savedId as string }),
      );
      if (value.id !== before.savedId || value.revision < before.revision)
        throw new TabFailure({ kind: "validation" });
      return value;
    });
    // Switching away invalidates results, including switch-away-and-back races.
    if (
      token !== generation ||
      active !== key ||
      current(key).edit !== before.edit
    )
      return;
    if (!loaded) {
      put({ ...current(key), status: "failed" });
      return;
    }
    put({
      ...before,
      name: loaded.name,
      revision: loaded.revision,
      state: loaded.state,
      savedAt: loaded.state.savedAt ?? null,
      restored: true,
      source:
        loaded.state.sourceMode === "synthetic"
          ? "sample"
          : loaded.state.sourceMode === "empty"
            ? "empty"
            : "offline",
      stale: loaded.state.snapshot !== null,
      status: "ready",
    });
  }
  function placeholder(id: string) {
    if (drafts.has(id)) return;
    const tab = layout.tabs.find((t) => t.id === id);
    if (!tab) throw new TabFailure({ kind: "validation" });
    put({
      key: id,
      savedId: id,
      restored: false,
      revision: tab.revision,
      name: tab.name,
      state: {
        ...decodeState(seed),
        sourceMode: "empty",
        snapshot: null,
        pins: [],
        positions: [],
        selection: null,
      },
      queryDraft: "",
      source: "empty",
      dirty: false,
      edit: 0,
      savedAt: null,
      stale: false,
      status: "loading",
    });
  }
  async function activate(key: string) {
    if (!drafts.has(key)) placeholder(key);
    generation++;
    active = key;
    if (!open.includes(key)) open.push(key);
    await restore(key);
  }
  return {
    getState: () =>
      structuredClone({
        active,
        open,
        tabs: [...drafts.values()],
        catalog: layout,
        failure,
        busy,
      }),
    create: explore,
    activate,
    async initialize() {
      if (initialized) return;
      initialized = true;
      const initial = active;
      const result = await attempt(async () =>
        decodeLayout(await operations.list()),
      );
      if (!result) return;
      layout = result;
      // Never replace work entered while catalog retrieval was pending.
      if (
        result.activeId &&
        active === initial &&
        current(initial).edit === 0 &&
        open.length === 1
      ) {
        open = [];
        drafts.delete(initial);
        await activate(result.activeId);
      }
    },
    edit(
      key: string,
      change: {
        name?: string;
        state?: WorkspaceState;
        queryDraft?: string;
        source?: Investigation["source"];
      },
    ) {
      const tab = current(key);
      const name = change.name ?? tab.name;
      if (!name.length || name.length > 200)
        throw new TabFailure({ kind: "validation" });
      const state = change.state ? decodeState(change.state) : tab.state;
      put({
        ...tab,
        name,
        state,
        queryDraft: change.queryDraft ?? tab.queryDraft,
        source: change.source ?? tab.source,
        dirty: true,
        edit: tab.edit + 1,
        status: "ready",
      });
    },
    close(key: string) {
      current(key);
      open = open.filter((id) => id !== key);
      if (active === key) {
        generation++;
        active = open.at(-1) ?? "";
        if (!active) explore();
      }
      // Activation is explicit so a synchronous close never starts an unnoticed load.
    },
    reorder(keys: readonly string[]) {
      if (
        keys.length !== open.length ||
        new Set(keys).size !== keys.length ||
        open.some((key) => !keys.includes(key))
      )
        throw new TabFailure({ kind: "validation" });
      open = [...keys];
    },
    async restoreActive() {
      await restore(active);
    },
    async persistLayout() {
      if (busy) {
        failure = "busy";
        return;
      }
      const savedActive = current(active).savedId;
      if (!savedActive) {
        failure = "validation";
        return;
      }
      busy = true;
      try {
        const ordered = open
          .map((key) => current(key).savedId)
          .filter((id): id is string => id !== null);
        const ids = [
          ...ordered,
          ...layout.tabs.map((t) => t.id).filter((id) => !ordered.includes(id)),
        ];
        const result = await attempt(async () =>
          decodeLayout(
            await operations.setLayout({
              expectedRevision: layout.revision,
              ids,
              activeId: savedActive,
            }),
          ),
        );
        if (result) layout = result;
      } finally {
        busy = false;
      }
    },
    /** Explicit user action. UI must explain unencrypted local storage first.
     * queryDraft and source connection details are never part of the DTO.
     */
    async save(key: string, approveLiveSnapshot = false) {
      if (busy) {
        failure = "busy";
        return;
      }
      const before = current(key);
      if (!before.restored) {
        failure = "unavailable";
        return;
      }
      if (
        (before.source === "live" ||
          before.state.sourceMode === "user-snapshot") &&
        !approveLiveSnapshot
      ) {
        failure = "approval";
        return;
      }
      const state = decodeState({
        ...before.state,
        ...(before.source === "sample" &&
        before.state.sourceMode === "synthetic"
          ? { savedAt: now() }
          : {}),
        sourceMode:
          before.source === "live" ? "user-snapshot" : before.state.sourceMode,
      });
      busy = true;
      try {
        let id = before.savedId;
        let revision = before.revision;
        if (!id) {
          const created = await attempt(async () =>
            decodeWorkspace(await operations.create({ name: before.name })),
          );
          if (!created) return;
          id = created.id;
          revision = created.revision;
          // Preserve identity even if the following save fails; never create duplicates on retry.
          put({ ...current(key), savedId: id, revision });
          const listed = await attempt(async () =>
            decodeLayout(await operations.list()),
          );
          if (!listed) return;
          layout = listed;
        }
        const savedId = id;
        const result = await attempt(async () => {
          const saved = decodeWorkspace(
            await operations.save({
              id: savedId,
              expectedRevision: revision,
              name: before.name,
              state,
              approveLiveSnapshot,
            }),
          );
          if (saved.id !== savedId || saved.revision !== revision + 1)
            throw new TabFailure({ kind: "validation" });
          return saved;
        });
        const latest = current(key);
        if (!result) {
          put({
            ...latest,
            status: failure === "conflict" ? "conflict" : "failed",
          });
          return;
        }
        put({
          ...latest,
          revision: result.revision,
          savedAt:
            before.source === "sample" ? (result.state.savedAt ?? null) : now(),
          dirty: latest.edit !== before.edit,
          stale: latest.source === "live" ? false : latest.stale,
          status: "ready",
        });
        layout = {
          ...layout,
          tabs: layout.tabs.map((t) =>
            t.id === result.id
              ? { id: result.id, name: result.name, revision: result.revision }
              : t,
          ),
        };
      } finally {
        busy = false;
      }
    },
    // Explicitly exposed only for safe integration assertions, never persistence.
    recover: (key: string) => plainCopy(current(key)) as Investigation,
  };
}
