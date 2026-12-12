import type { EntitySelection } from "../graph/inspector/selection";
import type { Graph } from "../graph/model";
import type { NeighborhoodScope, ReadClient } from "../graph/query";
import {
  createWorkspaceQuery,
  type WorkspaceRequest,
} from "../graph/query/workspace";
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

/** Session memory only. Switching never reads or writes storage or a live source.
 * One mounted consumer owns the active graph. Closed investigations remain here.
 * Scene/inspector private view state needs a separate controlled-state API.
 */
export function createSampleTabs(sample: Graph, client: ReadClient) {
  let serial = 0;
  let generation = 0;
  let active = "";
  let open: string[] = [];
  const sessions = new Map<
    string,
    {
      key: string;
      name: string;
      sample: Graph;
      live: ReturnType<typeof createWorkspaceQuery>;
      view: InvestigationView;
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
    sessions.set(key, {
      key,
      name: "Explore",
      sample,
      live: createWorkspaceQuery(client),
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
      await session.live.run(request);
      if (active !== key || token !== generation) return false;
      const next = session.live.getState();
      if (next.status === "success" && next.result !== prior) {
        if (session.view.mode === "sample") session.view.selection = null;
        session.view.mode = "live";
      }
      return true;
    },
  };
}
