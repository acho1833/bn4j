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
  const scope = { nodeId: graph.nodes[0].id, direction: "both", relationshipType: null } as const;
  live.setScope(scope); // call immediately on direction/type/source changes
  await live.neighborhood(scope, 100); // another explicit user action
}
live.cancel(); // also call on unmount; optional AbortSignal accepted by both reads
```

Read `getState()` immediately after starting a call for loading, and after awaiting
it for completion. Calls resolve with state carrying sanitized `read`, `merge` or
`validation` or `decode` errors; raw transport errors are never exposed. Cancel invalidates
responses even if transport ignores abort. Repeated in-flight calls share work;
new calls supersede older calls. No automatic retries or refetches occur.

Successful initial reads replace the live graph, including empty success. Failed
or cancelled reads and merges retain graph identity and last successful result.
`result.empty`, `noNewNeighbors`, `partial`, and `exhausted` are separate facts.
Initial partial reads have no continuation cursor in the existing server contract;
the UI must display that truncation. Neighborhood cursors advance only on successful
merges and are scoped to source, direction and relationship type. Filter changes
discard cursors without removing already useful graph data. Exhausted scopes do
not fetch again until invalidated. Display actual `result.execution.template` and
`parameters` as text, never executable Cypher or HTML. Limits remain 1–500.
