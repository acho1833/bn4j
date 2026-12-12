import { createLiveQuery, type NeighborhoodScope, type ReadClient } from ".";

export type WorkspaceRequest =
  | { operation: "initial"; limit: number }
  | { operation: "neighborhood"; scope: NeighborhoodScope; limit: number };
export const scopeIdentity = (scope: NeighborhoodScope) =>
  JSON.stringify([scope.nodeId, scope.direction, scope.relationshipType]);

/** UI provenance belongs to the request that actually produced the retained data. */
export function createWorkspaceQuery(client: ReadClient) {
  const live = createLiveQuery(client);
  let request: WorkspaceRequest | null = null;
  let successful: WorkspaceRequest | null = null;
  let pageScope: string | null = null;
  let currentScope: string | null = null;
  let generation = 0;
  function setScope(scope: NeighborhoodScope | null) {
    const key = scope ? scopeIdentity(scope) : null;
    if (key !== currentScope) {
      generation++;
      pageScope = null;
      currentScope = key;
      live.setScope(scope);
    }
  }
  return {
    getState: () => ({ ...live.getState(), request, successful, pageScope }),
    setScope,
    cancel() {
      generation++;
      live.cancel();
    },
    async run(next: WorkspaceRequest) {
      if (next.operation === "neighborhood") setScope(next.scope);
      const token = ++generation;
      request = next;
      const prior = live.getState().result;
      await (next.operation === "initial"
        ? live.initial({ limit: next.limit })
        : live.neighborhood(next.scope, next.limit));
      if (token !== generation) return;
      const state = live.getState();
      if (state.status === "success" && state.result !== prior) {
        successful = next;
        pageScope =
          next.operation === "neighborhood" ? scopeIdentity(next.scope) : null;
        if (next.operation === "initial") currentScope = null;
      }
    },
  };
}
