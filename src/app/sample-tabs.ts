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
  type SceneScope,
  type SceneSnapshot,
  type SceneStateBinding,
  sceneScopeKey,
} from "../graph/view/scene-state";
import { TabFailure } from "../graph/workspaces/model";
import type { TabStripState } from "../graph/workspaces/tab-strip-state";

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

/** Session memory only. Switching never reads or writes storage or a live source.
 * One mounted consumer owns the active graph. Closed investigations remain here.
 * Scene state and local filters use controlled bindings; other inspector state stays local.
 */
export function createSampleTabs(sample: Graph, client: ReadClient) {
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
    if (active) current().live.cancel();
  }
  function create() {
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
    return key;
  }
  create();
  const controller = {
    create,
    async activate(key: string) {
      current(key);
      if (key === active) return;
      leave();
      active = key;
      if (!open.includes(key)) open = [...open, key];
    },
    edit(key: string, change: { name?: string }) {
      const session = current(key);
      if (change.name !== undefined) {
        if (!change.name.trim() || change.name.length > 200)
          throw new TabFailure({ kind: "validation" });
        session.name = change.name;
      }
    },
    close(key: string) {
      current(key);
      open = open.filter((id) => id !== key);
      if (key === active) {
        leave();
        active = open.at(-1) ?? "";
        if (!active) create();
      }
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
      /* All session investigations are already in memory. */
    },
  };
  return {
    controller,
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
        },
      };
    },
    showSample(key: string) {
      if (key !== active) return;
      leave();
      const session = current(key);
      session.view.mode = "sample";
      session.view.selection = null;
    },
    /** Full canonical graph only: evidence projections must not own placement. */
    scene(key: string, source: InvestigationView["mode"]) {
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
        onChange(snapshot) {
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
          owner.snapshot = snapshot;
        },
      };
      return { graph, sceneState };
    },
    summary(): TabStripState {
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
      }
      return true;
    },
  };
}
