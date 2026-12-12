Server-only disposable Neo4j adapter. `createReader(serverEnvironment)` returns
`(unknownRequest, optionalAbortSignal) => Effect<GraphPage, ReadFailure>`.
Configuration requires `NEO4J_URI=bolt://127.0.0.1:17687`, `NEO4J_USERNAME`, and
`NEO4J_PASSWORD`. Keep these in server runtime environment; never pass request
fields to the factory. The Node builtin dependency and browser runtime guard
keep this adapter on the server. No arbitrary endpoint, database, or Cypher is accepted.

`{ operation: "graphPage", limit: 1..500 }` returns a fixed initial
page, not cursor pagination. The fixed parameterized read uses READ access,
fetches `limit + 1` rows, and returns `recordCount` and `hasMore`. Each row has
one node and at most one outgoing edge plus its target, so a page contains at
most `2 * limit` distinct nodes and `limit` relationships. Isolated nodes are
included. Parallel edges and self-loops preserve their distinct element IDs.
Ordering uses opaque element IDs and is only stable while graph data is unchanged.

`page.graph` uses the merged model's plain `{ nodes, relationships }` contract
and imports its types. Nodes use `{ id, labels, properties }`;
relationships use `{ id, type, source, target, properties }`. Integers outside
JavaScript's safe range become decimal strings. Unsupported spatial or temporal
property values produce a typed `decode` failure instead of silently losing data.

Failures expose only `ReadFailure.kind`: validation, configuration, connection,
authentication, timeout, cancelled, or decode. Driver messages, causes and
credentials never enter returned errors. Explicit abort signals produce typed
cancellation; Effect interruption also triggers resource cleanup. Each read owns
and closes its session and driver, including failures and cancellation. Query
timeout is 4 seconds, wall timeout and connection acquisition timeout 5 seconds;
cleanup is awaited and can extend total elapsed time.

Run focused tests with `pnpm exec vitest run src/server/neo4j`. For the read-only
live smoke test set `BN4J_NEO4J_ENV_FILE` to the ignored local `.env` file path.
Only the smoke test loads that file, at runtime; it always selects the fixed
disposable endpoint and never writes fixtures or prints credentials.

## tRPC and neighborhood pages

The Node App Router handler at `/api/trpc/[trpc]` exposes two query procedures.
Import `AppRouter` as a type from `src/server/router.ts` for a typed client.
`initial({ limit })` returns the fixed initial read above.
`neighborhood({ nodeId, direction, relationshipType, limit, cursor })` expands a
selected node. All fields are required; `relationshipType: null` means all types,
and `cursor: null` starts paging. Direction is `incoming`, `outgoing` or `both`.
Node IDs are nonempty opaque strings up to 1024 characters, relationship types
up to 256, cursors up to 16384, and limits are integers from 1 through 500.
Control characters and unknown fields are rejected before connecting. Request
strings enter parameters only; direction chooses one of three fixed templates.

Each response includes `graph`, row `recordCount`, `hasMore`,
`execution: { template, parameters }` and
`paging: { limit, hasMore, nextCursor }`. Safe parameters describe the executed
query, including the one extra fetched row. The initial read reports truncation
with `hasMore` and always has `nextCursor: null`; it cannot resume. Neighborhood
reads return a continuation cursor only when another relationship exists.
An isolated node or exhausted cursor returns the selected node without edges
(one row); a missing node returns no rows. Graph counts come from graph arrays.

Neighborhood pages sort by unique relationship element ID and resume strictly
after the last returned relationship. `DISTINCT n, r, m` removes duplicate
undirected matches without collapsing parallel relationship identities. Self
loops appear once in each applicable direction. Cursors validate version and
bind node ID, direction and type; changing those requires a new first page.
Page size can change between requests. Cursors are bounded, encoded navigation
state, not authorization or snapshots. Data must remain stable across pages;
concurrent writes or recreated database element IDs invalidate that guarantee.

The handler propagates the HTTP request signal and tRPC signal into the same
adapter cleanup paths. tRPC errors retain distinct sanitized failure messages;
wire responses omit stacks, causes and request paths. No write procedures exist.
`pnpm exec vitest run src/server/ src/app/api/` covers a disposable in-memory
15-edge driver fixture, all directions, parallel edges, self-loops, multi-page
graph merging, boundary validation, cancellation and HTTP redaction. This does
not execute Cypher against Neo4j; the optional smoke test above remains separate.
