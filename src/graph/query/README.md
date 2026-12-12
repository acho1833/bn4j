# Live query boundary for #7

`createLiveQuery(client)` accepts the real `TRPCClient<AppRouter>` read procedures.
It starts with an empty live `Graph` and never loads implicitly. Keep sample mode
separate; explicitly switch to live mode before displaying this session's graph.
Never seed it with sample IDs. Keep camera, pins and selection in the existing UI
state. This boundary retains one graph, no graph history or second query cache.
TanStack Query is unnecessary here: retry, refetch and pagination are explicit.

```ts
import { createTRPCClient, httpLink } from "@trpc/client";
import type { AppRouter } from "../../server/router";
import type { Graph } from "../model";
import { createLiveQuery } from ".";

const client = createTRPCClient<AppRouter>({
  links: [httpLink({ url: "/api/trpc" })], // #7 supplies its actual read route
});
const live = createLiveQuery(client);
await live.initial({ limit: 100 }); // explicit user action after switching mode
const graph: Graph = live.getState().graph;
if (graph.nodes[0]) {
  const scope = {
    nodeId: graph.nodes[0].id,
    direction: "both",
    relationshipType: null,
  } as const;
  live.setScope(scope); // call immediately on direction/type/source changes
  await live.neighborhood(scope, 100); // another explicit user action
}
live.cancel(); // also call on unmount; optional AbortSignal accepted by both reads
```

Read `getState()` immediately after starting a call for loading, and after awaiting
it for completion. Calls resolve with state carrying sanitized `read`, `merge` or
`validation` or `decode` errors; raw transport errors are never exposed. Cancel invalidates
responses even if transport ignores abort. Identical in-flight requests share work;
changed requests, including limit changes, supersede older calls. Changing only the
limit preserves the scope's cursor. No automatic retries or refetches occur.

Successful initial reads replace the live graph, including empty success. Failed
or cancelled reads and merges retain graph identity and last successful result.
Scope changes also retain that result without issuing a read. The retained result
describes the last successful request, which may differ from the current selection
or pending request. It has no structured scope/request identity: the UI must retain
that provenance alongside it and must not use retained `exhausted` or
`noNewNeighbors` flags to disable reads for a newly selected scope. Cancellation
and failure statuses do not turn retained result metadata into a new result.
`result.empty`, `noNewNeighbors`, `partial`, and `exhausted` are separate facts.
Initial partial reads have no continuation cursor in the existing server contract;
the UI must display that truncation. Neighborhood cursors advance only on successful
merges and are scoped to source, direction and relationship type. Filter changes
discard cursors without removing already useful graph data. Exhausted scopes do
not fetch again until invalidated. Display actual `result.execution.template` and
`parameters` as text, never executable Cypher or HTML. Limits remain 1–500.

`createWorkspaceQuery` in `workspace.ts` adds request provenance for the rendered
workspace. It keeps the latest attempted request separate from the successful
request attached to retained results. Its page scope is invalidated immediately
on source/direction/type changes; changing the page size retains continuation.
`setScope(null)` clears paging when selection leaves a node. Neither controller
fetches on selection. The UI suggests relationship types from loaded records and
accepts exact types for unseen data; no database-wide type catalog exists in the
current server interface. Initial truncation requires neighborhood exploration.
