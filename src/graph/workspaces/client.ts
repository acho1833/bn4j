import type { Graph } from "../model";
import {
  decodeLayout,
  decodeState,
  decodeWorkspace,
  TabFailure,
  type WorkspaceOperations,
  type WorkspaceState,
} from "./model";

/** Structural tRPC port. Call proxies directly: Function.bind is a procedure. */
export interface WorkspaceClient {
  list: { query: WorkspaceOperations["list"] };
  load: { query: WorkspaceOperations["load"] };
  create: { mutate: WorkspaceOperations["create"] };
  save: { mutate: WorkspaceOperations["save"] };
  setLayout: { mutate: WorkspaceOperations["setLayout"] };
}

export function sampleState(graph: Graph): WorkspaceState {
  return decodeState({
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
    snapshot: graph,
  });
}

/** This partial consumer supports only the approved built-in fixture and view.
 * Unsupported records remain untouched, including their layout membership.
 */
export function syntheticStateValidator(sample: Graph) {
  // Compare both sides after the same strict decoding. Schema field order may
  // differ from the built-in graph's object construction order.
  const approved = JSON.stringify(sampleState(sample).snapshot);
  function supported(input: unknown) {
    const state = decodeState(input);
    if (
      state.sourceMode !== "synthetic" ||
      JSON.stringify(state.snapshot) !== approved ||
      Object.values(state.filters).some((ids) => ids.length > 0) ||
      state.lastSuccessfulRead !== null ||
      state.camera.zoom < 0.2 ||
      state.camera.zoom > 4 ||
      state.pins.some(
        (id) => !state.positions.some((position) => position.id === id),
      ) ||
      state.positions.some((p) => Math.abs(p.x) > 1e9 || Math.abs(p.y) > 1e9)
    )
      throw new TabFailure({ kind: "approval" });
    return state;
  }
  return supported;
}

export function syntheticOperations(client: WorkspaceClient, sample: Graph) {
  const supported = syntheticStateValidator(sample);
  const known = new Set<string>();
  async function invoke<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TabFailure) throw error;
      // tRPC errors are owned transport objects, never persisted or logged.
      const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
      throw new TabFailure({
        kind: code === "CONFLICT" ? "conflict" : "unavailable",
      });
    }
  }
  const operations: WorkspaceOperations = {
    list: () =>
      invoke(async () => {
        const layout = decodeLayout(await client.list.query());
        for (const tab of layout.tabs) known.add(tab.id);
        return layout;
      }),
    load: (input) =>
      invoke(async () => {
        const value = decodeWorkspace(await client.load.query(input));
        supported(value.state);
        return value;
      }),
    create: (input) =>
      invoke(async () => {
        const value = decodeWorkspace(await client.create.mutate(input));
        // Creation must be a fresh empty record, never adopt an existing snapshot.
        if (
          known.has(value.id) ||
          value.revision !== 0 ||
          value.name !== input.name ||
          value.state.sourceMode !== "empty" ||
          value.state.snapshot !== null
        )
          throw new TabFailure({ kind: "validation" });
        known.add(value.id);
        return value;
      }),
    save: (input) =>
      invoke(async () => {
        supported(input.state);
        if (input.approveLiveSnapshot)
          throw new TabFailure({ kind: "approval" });
        const value = decodeWorkspace(await client.save.mutate(input));
        supported(value.state);
        if (
          value.name !== input.name ||
          JSON.stringify(value.state) !== JSON.stringify(input.state)
        )
          throw new TabFailure({ kind: "validation" });
        return value;
      }),
    setLayout: (input) =>
      invoke(async () => {
        const layout = decodeLayout(await client.setLayout.mutate(input));
        if (
          layout.revision !== input.expectedRevision + 1 ||
          layout.activeId !== input.activeId ||
          JSON.stringify(layout.tabs.map((tab) => tab.id)) !==
            JSON.stringify(input.ids)
        )
          throw new TabFailure({ kind: "validation" });
        return layout;
      }),
  };
  return operations;
}
