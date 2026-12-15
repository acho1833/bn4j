import type { EntitySelection } from "../graph/inspector/selection";
import type { Graph } from "../graph/model";
import type { ProjectionFilter } from "../graph/model/projection";
import type { NeighborhoodScope, ReadClient } from "../graph/query";
import {
  createSessionHistory,
  type HistoryContext,
} from "../graph/query/history";
import type { SessionDraftValue } from "../graph/query/session-draft";
import {
  createWorkspaceQuery,
  type WorkspaceRequest,
} from "../graph/query/workspace";
import {
  restoreScene,
  type SceneScope,
  type SceneSnapshot,
  type SceneStateBinding,
  sceneScopeKey,
  snapshotPositions,
} from "../graph/view/scene-state";
import {
  sampleState,
  syntheticStateValidator,
} from "../graph/workspaces/client";
import { createWorkspaceController } from "../graph/workspaces/controller";
import type { WorkspaceOperations } from "../graph/workspaces/model";
import { decodeLayout, TabFailure } from "../graph/workspaces/model";
import type { TabStripState } from "../graph/workspaces/tab-strip-state";
import { readTabStripState } from "../graph/workspaces/tab-strip-state";

export interface InvestigationView {
  mode: "sample" | "live";
  selection: EntitySelection | null;
  direction: NeighborhoodScope["direction"];
  relationshipType: string;
  limit: number;
  detailsOpen: boolean;
}

interface InvestigationSceneMemory {
  graph: Graph;
  scope: SceneScope;
  snapshot?: SceneSnapshot;
}

interface InvestigationFilterMemory {
  graph: Graph;
  value: ProjectionFilter;
}

/** Runtime views stay in session memory. Saved navigation writes metadata only.
 * One mounted consumer owns the active graph. Closed investigations remain here.
 * Scene state and local filters use controlled bindings; other inspector state stays local.
 */
export function createSampleTabs(
  sample: Graph,
  client: ReadClient,
  operations?: () => WorkspaceOperations,
) {
  const history = createSessionHistory();
  // This client has one server-configured connection/database for its lifetime.
  // Identities never contain configuration, database names or credentials.
  const connection = Symbol();
  const database = Symbol();
  // tRPC methods are callable proxies: binding one invokes a remote "bind"
  // procedure. Adapt at the app boundary before history observes the reads.
  const reads: ReadClient = {
    initial: { query: (...args) => client.initial.query(...args) },
    neighborhood: { query: (...args) => client.neighborhood.query(...args) },
  };
  let serial = 0;
  let generation = 0;
  let sceneSerial = 0;
  let active = "";
  let open: string[] = [];
  let edits = 0;
  let pendingActivation = 0;
  let persistence: ReturnType<typeof createWorkspaceController> | undefined;
  let initialized = false;
  let initialization: Promise<void> | undefined;
  let catalogLoaded = false;
  let writeTail = Promise.resolve();
  let navigation = 0;
  let navigationFailure: TabFailure["kind"] | null = null;
  const failures = new Map<string, TabFailure["kind"] | null>();
  const identities = new Map<string, string>();
  const hydrated = new Set<string>();
  // Snapshot saves and navigation metadata share one serial lane. A failed
  // metadata write stops automatic attempts until an explicit save succeeds.
  function enqueueWrite(work: () => Promise<void>) {
    writeTail = writeTail.then(work);
    return writeTail;
  }
  function persistNavigation() {
    const request = ++navigation;
    if (!initialized || !persistence) return Promise.resolve();
    const candidate = persistence
      .getState()
      .tabs.find((tab) => tab.key === identities.get(active));
    if (!candidate?.savedId || candidate.revision === 0)
      return Promise.resolve();
    return enqueueWrite(async () => {
      if (request !== navigation || navigationFailure || pendingActivation)
        return;
      const p = persistence;
      if (!p) return;
      const owner = active;
      const state = p.getState();
      const id = identities.get(owner);
      const tab = state.tabs.find((tab) => tab.key === id);
      // Never create or save a snapshot to make a local tab persistable.
      if (
        state.active !== id ||
        !tab?.savedId ||
        !tab.restored ||
        tab.revision === 0 ||
        !state.catalog.tabs.some((entry) => entry.id === tab.savedId)
      )
        return;
      try {
        p.reorder(open.map(identity));
        await p.persistLayout();
        navigationFailure = p.getState().failure;
      } catch (error) {
        navigationFailure =
          error instanceof TabFailure ? error.kind : "unavailable";
      }
    });
  }
  function touch(key = active) {
    edits++;
    const id = identities.get(key);
    const tab = persistence?.getState().tabs.find((tab) => tab.key === id);
    if (id && tab && persistence) {
      persistence.edit(id, {
        name: current(key).name,
        source: current(key).view.mode === "live" ? "live" : "sample",
      });
      return !tab.dirty;
    }
    return false;
  }
  function attach() {
    if (persistence) return persistence;
    if (!operations) throw new TabFailure({ kind: "unavailable" });
    const port = operations();
    persistence = createWorkspaceController(
      {
        ...port,
        async list() {
          const layout = decodeLayout(await port.list());
          catalogLoaded = true;
          return layout;
        },
      },
      sampleState(sample),
    );
    let first = true;
    for (const session of sessions.values()) {
      const id = first ? persistence.getState().active : persistence.create();
      first = false;
      identities.set(session.key, id);
      if (edits || session.name !== "Explore")
        persistence.edit(id, { name: session.name });
    }
    for (const [key, id] of identities)
      if (!open.includes(key)) persistence.close(id);
    const id = identities.get(active);
    if (id) void persistence.activate(id);
    return persistence;
  }
  function identity(key: string) {
    const p = attach();
    let id = identities.get(key);
    if (!id || !p.getState().tabs.some((tab) => tab.key === id)) {
      id = p.create();
      identities.set(key, id);
      p.edit(id, { name: current(key).name });
    }
    return id;
  }
  function adopt() {
    if (!persistence) return;
    const state = persistence.getState();
    const tab = state.tabs.find((tab) => tab.key === state.active);
    if (!tab) return;
    let key = [...identities].find(([, id]) => id === tab.key)?.[0];
    if (!key) {
      open = open.filter((key) =>
        state.tabs.some((tab) => tab.key === identities.get(key)),
      );
      key = create(false);
      identities.set(key, tab.key);
    }
    active = key;
    if (!open.includes(key)) open.push(key);
    current(key).name = tab.name;
    if (tab.status === "failed" || tab.status === "conflict")
      failures.set(key, state.failure ?? "unavailable");
    if (!tab.restored || tab.status !== "ready" || hydrated.has(key)) return;
    failures.delete(key);
    hydrated.add(key);
    const session = current(key);
    session.name = tab.name;
    if (!tab.savedId) return;
    session.sample = tab.state.snapshot as Graph;
    session.view.selection = tab.state.selection;
    session.filters.sample = {
      graph: session.sample,
      value: { ...tab.state.exploreProjection },
    };
    const scope = {
      investigationId: key,
      sourceId: "sample",
      graphId: `graph:${++sceneSerial}`,
    };
    session.scenes.sample = {
      graph: session.sample,
      scope,
      snapshot: {
        scope,
        camera: {
          x: tab.state.camera.x,
          y: tab.state.camera.y,
          scale: tab.state.camera.zoom,
        },
        positions: snapshotPositions(
          restoreScene(session.sample, scope, {
            scope,
            camera: {
              x: tab.state.camera.x,
              y: tab.state.camera.y,
              scale: tab.state.camera.zoom,
            },
            positions: tab.state.positions.map((position) => ({
              ...position,
              pinned: tab.state.pins.includes(position.id),
            })),
          }).positions,
        ),
      },
    };
  }
  const sessions = new Map<
    string,
    {
      key: string;
      name: string;
      sample: Graph;
      live: ReturnType<typeof createWorkspaceQuery>;
      drafts: Record<InvestigationView["mode"], SessionDraftValue>;
      view: InvestigationView;
      scenes: Partial<
        Record<InvestigationView["mode"], InvestigationSceneMemory>
      >;
      sceneSource: InvestigationView["mode"] | null;
      sceneGeneration: number;
      filters: Partial<
        Record<InvestigationView["mode"], InvestigationFilterMemory>
      >;
    }
  >();
  function current(key = active) {
    const session = sessions.get(key);
    if (!session) throw new TabFailure({ kind: "validation" });
    return session;
  }
  function leave() {
    generation++;
    pendingActivation = 0;
    if (active) current().live.cancel();
  }
  async function reconcileOpen() {
    if (!persistence) return;
    // Rejected restores keep their catalog row but cannot own an invisible tab.
    const ids = open.map(identity);
    for (const id of persistence.getState().open)
      if (!ids.includes(id)) persistence.close(id);
    persistence.reorder(ids);
    const id = identity(active);
    if (persistence.getState().active !== id) await persistence.activate(id);
  }
  function create(register = true) {
    leave();
    const key = `explore:${++serial}`;
    const tab = Symbol();
    const liveContext: HistoryContext = Object.freeze({
      tab,
      source: Object.freeze({ kind: "live", connection, database }),
    });
    const offlineContext: HistoryContext = Object.freeze({
      tab,
      source: Object.freeze({ kind: "offline", snapshot: Symbol() }),
    });
    sessions.set(key, {
      key,
      name: "Explore",
      sample,
      live: createWorkspaceQuery(reads, {
        session: history,
        context: liveContext,
      }),
      drafts: {
        sample: { context: offlineContext, text: "" },
        live: { context: liveContext, text: "" },
      },
      scenes: {},
      sceneSource: null,
      sceneGeneration: 0,
      filters: {},
      view: {
        mode: "sample",
        selection: null,
        direction: "both",
        relationshipType: "",
        limit: 25,
        detailsOpen: false,
      },
    });
    open = [...open, key];
    active = key;
    // Local investigations already own their runtime view, even after a save.
    // Only create(false) placeholders may hydrate from persisted snapshots.
    if (register) hydrated.add(key);
    if (persistence && register) {
      const state = persistence.getState();
      const spare = state.tabs.find(
        (tab) => !tab.savedId && ![...identities.values()].includes(tab.key),
      );
      identities.set(key, spare?.key ?? persistence.create());
    }
    return key;
  }
  create();
  const controller = {
    create: () => create(),
    async activate(key: string) {
      if (key.startsWith("saved:")) {
        const p = attach();
        leave();
        const token = generation;
        const edit = edits;
        pendingActivation = token;
        await p.activate(key.slice(6));
        if (pendingActivation === token) pendingActivation = 0;
        const accepted = token === generation && edit === edits;
        if (accepted) adopt();
        if (!pendingActivation) await reconcileOpen();
        if (accepted) await persistNavigation();
        return;
      }
      current(key);
      if (key === active && !pendingActivation) return;
      leave();
      active = key;
      if (!open.includes(key)) open = [...open, key];
      if (persistence) {
        const token = generation;
        const edit = edits;
        pendingActivation = token;
        await persistence.activate(identity(key));
        if (pendingActivation === token) pendingActivation = 0;
        const accepted = token === generation && edit === edits;
        if (accepted) adopt();
        if (!pendingActivation) await reconcileOpen();
        if (accepted) await persistNavigation();
      }
    },
    edit(key: string, change: { name?: string }) {
      const session = current(key);
      if (change.name !== undefined) {
        if (!change.name.trim() || change.name.length > 200)
          throw new TabFailure({ kind: "validation" });
        session.name = change.name;
        touch(key);
      }
    },
    close(key: string) {
      current(key);
      open = open.filter((id) => id !== key);
      edits++;
      if (persistence) persistence.close(identity(key));
      if (key === active) {
        leave();
        active = open.at(-1) ?? "";
        if (!active) create();
      }
      return persistNavigation();
    },
    reorder(keys: readonly string[]) {
      if (
        keys.length !== open.length ||
        new Set(keys).size !== keys.length ||
        open.some((key) => !keys.includes(key))
      )
        throw new TabFailure({ kind: "validation" });
      open = [...keys];
      edits++;
      if (persistence) persistence.reorder(keys.map(identity));
      return persistNavigation();
    },
    async restoreActive() {
      /* All session investigations are already in memory. */
      await writeTail;
    },
  };
  return {
    controller,
    touch,
    consumerKey() {
      // First hydration replaces placeholder hooks with the adopted saved view.
      return `${active}:${hydrated.has(active) ? "hydrated" : "placeholder"}`;
    },
    updateView(key: string, view: InvestigationView) {
      const session = current(key);
      if (JSON.stringify(session.view) === JSON.stringify(view)) return;
      const edited =
        JSON.stringify({ ...session.view, detailsOpen: view.detailsOpen }) !==
        JSON.stringify(view);
      session.view = view;
      // Disclosure stays in session memory without editing the investigation.
      if (edited) touch(key);
    },
    async initialize() {
      if (initialization) return initialization;
      initialization = (async () => {
        const owner = active;
        try {
          const p = attach();
          const token = generation;
          const edit = edits;
          await p.initialize();
          initialized = catalogLoaded;
          if (!initialized)
            failures.set(owner, p.getState().failure ?? "unavailable");
          if (token === generation && edit === edits) adopt();
          else {
            // A late initialization can have a different controller active tab.
            // Keep its metadata, but align open views with intervening local work.
            const ids = open.map(identity);
            for (const id of p.getState().open)
              if (!ids.includes(id)) p.close(id);
            p.reorder(ids);
            await p.activate(identity(active));
          }
        } catch {
          failures.set(owner, "unavailable");
        }
      })();
      return initialization;
    },
    save(options: { includeFilters?: boolean } = {}) {
      const owner = active;
      const requestedGeneration = generation;
      const requestedEdits = edits;
      return enqueueWrite(async () => {
        if (
          owner !== active ||
          requestedGeneration !== generation ||
          requestedEdits !== edits
        ) {
          failures.set(owner, "busy");
          return;
        }
        let failure: TabFailure["kind"] | null = null;
        try {
          const session = current();
          // Refuse before create, save or layout writes. Never silently drop filters.
          const filter = session.filters.sample?.value;
          if (
            session.view.mode !== "sample" ||
            (filter &&
              Object.keys(filter).length > 0 &&
              !options.includeFilters) ||
            (session.filters.sample &&
              session.filters.sample.graph !== session.sample)
          ) {
            failure = "approval";
            touch();
            return;
          }
          if (!initialized) {
            failure = "unavailable";
            return;
          }
          const p = attach();
          if (p.getState().busy) {
            failure = "busy";
            return;
          }
          const key = active;
          const edit = edits;
          const activation = generation;
          const memory = session.scenes.sample?.snapshot;
          const state = syntheticStateValidator(sample)({
            ...sampleState(session.sample),
            ...(options.includeFilters
              ? { exploreProjection: filter ?? {} }
              : {}),
            selection: session.view.selection,
            camera: memory
              ? {
                  x: memory.camera.x,
                  y: memory.camera.y,
                  zoom: memory.camera.scale,
                }
              : { x: 0, y: 0, zoom: 1 },
            pins:
              memory?.positions.filter((p) => p.pinned).map((p) => p.id) ?? [],
            positions:
              memory?.positions.map(({ id, x, y }) => ({ id, x, y })) ?? [],
          });
          const id = identity(key);
          const existing = p.getState().tabs.find((tab) => tab.key === id);
          if (!existing?.restored) {
            failure = "unavailable";
            return;
          }
          await p.activate(id);
          if (active !== key || edits !== edit || generation !== activation) {
            failure = "busy";
            return;
          }
          p.edit(id, { name: session.name, state, source: "sample" });
          await p.save(id);
          failure = p.getState().failure;
          if (
            !failure &&
            active === key &&
            edits === edit &&
            generation === activation
          ) {
            // Include closed and unvisited catalog IDs; persistence never deletes.
            p.reorder(open.map(identity));
            await p.persistLayout();
            failure = p.getState().failure;
            if (!failure) navigationFailure = null;
          }
        } catch (error) {
          failure = error instanceof TabFailure ? error.kind : "unavailable";
        } finally {
          failures.set(owner, failure);
        }
      });
    },
    current,
    history,
    /** Local projection only. Old mounts, sources, graphs and edits cannot emit. */
    filter(key: string, source: InvestigationView["mode"]) {
      const session = current(key);
      if (key !== active || source !== session.view.mode)
        throw new TabFailure({ kind: "validation" });
      const graph =
        source === "sample" ? session.sample : session.live.getState().graph;
      let memory = session.filters[source];
      if (!memory || memory.graph !== graph) {
        memory = { graph, value: {} };
        session.filters[source] = memory;
      }
      const owner = memory;
      const value = owner.value;
      const activation = generation;
      return {
        filter: value,
        onFilterChange(next: ProjectionFilter) {
          const canonical =
            source === "sample"
              ? session.sample
              : session.live.getState().graph;
          if (
            active !== key ||
            generation !== activation ||
            session.view.mode !== source ||
            session.filters[source] !== owner ||
            owner.graph !== graph ||
            canonical !== graph ||
            owner.value !== value
          )
            return;
          owner.value = { ...next };
          touch(key);
        },
      };
    },
    /** A binding expires on tab/source exit or a newer edit, including A/B/A. */
    draft(key: string, source: InvestigationView["mode"]) {
      const session = current(key);
      const value = session.drafts[source];
      const activation = generation;
      return {
        session: history,
        context: value.context,
        value,
        onChange(next: SessionDraftValue) {
          if (
            active !== key ||
            generation !== activation ||
            session.view.mode !== source ||
            session.drafts[source] !== value ||
            next.context !== value.context
          )
            return;
          session.drafts[source] = { context: value.context, text: next.text };
          touch(key);
        },
      };
    },
    showSample(key: string) {
      if (key !== active) return;
      leave();
      const session = current(key);
      session.view.mode = "sample";
      session.view.selection = null;
      touch(key);
    },
    /** Full canonical graph only: evidence projections must not own placement. */
    scene(
      key: string,
      source: InvestigationView["mode"],
      onDirty?: () => void,
    ) {
      const session = current(key);
      if (key !== active || source !== session.view.mode)
        throw new TabFailure({ kind: "validation" });
      const graph =
        source === "sample" ? session.sample : session.live.getState().graph;
      let memory = session.scenes[source];
      if (!memory || memory.graph !== graph) {
        memory = {
          graph,
          scope: {
            investigationId: key,
            sourceId: source,
            graphId: `graph:${++sceneSerial}`,
          },
        };
        session.scenes[source] = memory;
        session.sceneGeneration++;
      }
      if (session.sceneSource !== source) {
        session.sceneSource = source;
        session.sceneGeneration++;
      }
      const owner = memory;
      const activation = generation;
      const sceneGeneration = session.sceneGeneration;
      const sceneState: SceneStateBinding = {
        scope: owner.scope,
        initialState: owner.snapshot,
        onChange(snapshot, origin) {
          const canonical =
            source === "sample"
              ? session.sample
              : session.live.getState().graph;
          if (
            active !== key ||
            generation !== activation ||
            session.view.mode !== source ||
            session.sceneGeneration !== sceneGeneration ||
            session.scenes[source] !== owner ||
            owner.graph !== graph ||
            canonical !== graph ||
            !snapshot?.scope ||
            sceneScopeKey(snapshot.scope) !== sceneScopeKey(owner.scope)
          )
            return;
          // Scene memoizes placements; camera frames retain references in O(1).
          const previous = owner.snapshot;
          const samePositions =
            previous &&
            (previous.positions === snapshot.positions ||
              (previous.positions.length === snapshot.positions.length &&
                previous.positions.every((p, index) => {
                  const next = snapshot.positions[index];
                  return (
                    p.id === next.id &&
                    p.x === next.x &&
                    p.y === next.y &&
                    p.pinned === next.pinned
                  );
                })));
          const same =
            samePositions &&
            previous.camera.x === snapshot.camera.x &&
            previous.camera.y === snapshot.camera.y &&
            previous.camera.scale === snapshot.camera.scale;
          if (!same) {
            owner.snapshot = snapshot;
            // The renderer emits its initial geometry on mount. That baseline
            // must not cancel metadata restore or mark a saved view dirty.
            // Automatic fitting also establishes the camera baseline, but any
            // simultaneous placement or pin change remains an actual edit.
            if (
              previous &&
              !(origin === "initial-fit" && samePositions) &&
              touch(key)
            )
              onDirty?.();
          }
        },
      };
      return { graph, sceneState };
    },
    summary(): TabStripState {
      if (persistence) {
        const state = readTabStripState(persistence);
        const runtimeKey = (id: string) =>
          [...identities].find(([, value]) => value === id)?.[0] ??
          `saved:${id}`;
        const represented = persistence
          .getState()
          .tabs.filter((tab) => [...identities.values()].includes(tab.key))
          .flatMap((tab) => (tab.savedId ? [tab.savedId] : []));
        return {
          ...state,
          active,
          open: [...open],
          failure: failures.get(active) ?? navigationFailure,
          tabs: [...sessions.values()].map((session) => {
            const tab = state.tabs.find(
              (tab) => tab.key === identities.get(session.key),
            );
            return {
              dirty: true,
              status: "ready" as const,
              savedAt: null,
              stale: false,
              ...tab,
              key: session.key,
              name: session.name,
              source: session.view.mode,
            };
          }),
          closed: [
            ...[...sessions.values()]
              .filter((session) => !open.includes(session.key))
              .map(({ key, name }) => ({ key, name })),
            ...state.closed
              .filter(
                (tab) =>
                  ![...identities.values()].includes(tab.key) &&
                  !represented.includes(tab.key),
              )
              .map((tab) => ({ ...tab, key: runtimeKey(tab.key) })),
          ],
        };
      }
      return {
        active,
        open: [...open],
        failure: null,
        tabs: [...sessions.values()].map(({ key, name, view }) => ({
          key,
          name,
          source: view.mode,
          dirty: true,
          status: "ready",
          savedAt: null,
          stale: false,
        })),
        closed: [...sessions.values()]
          .filter(({ key }) => !open.includes(key))
          .map(({ key, name }) => ({ key, name })),
      };
    },
    async run(key: string, request: WorkspaceRequest) {
      if (key !== active) return false;
      const session = current(key);
      const token = generation;
      const prior = session.live.getState().result;
      const priorGraph = session.live.getState().graph;
      await session.live.run(request);
      if (active !== key || token !== generation) return false;
      const next = session.live.getState();
      if (next.status === "success" && next.result !== prior) {
        const filter = session.filters.live;
        if (
          request.operation === "neighborhood" &&
          filter?.graph === priorGraph
        ) {
          filter.graph = next.graph;
        } else {
          delete session.filters.live;
        }
        const memory = session.scenes.live;
        if (
          request.operation === "neighborhood" &&
          memory?.graph === priorGraph
        ) {
          // Accepted expansion shares identities; unrelated replacements do not.
          memory.graph = next.graph;
        } else {
          delete session.scenes.live;
        }
        if (session.view.mode === "sample") {
          generation++;
          session.view.selection = null;
        }
        session.view.mode = "live";
        touch(key);
      }
      return true;
    },
  };
}
