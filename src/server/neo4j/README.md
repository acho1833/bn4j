Server-only disposable Neo4j adapter. `createReader(serverEnvironment)` returns
`(unknownRequest, optionalAbortSignal) => Effect<GraphPage, ReadFailure>`.
Configuration requires `NEO4J_URI=bolt://127.0.0.1:17687`, `NEO4J_USERNAME`, and
`NEO4J_PASSWORD`. Keep these in server runtime environment; never pass request
fields to the factory. The Node builtin dependency and browser runtime guard
keep this adapter on the server. No arbitrary endpoint, database, or Cypher is accepted.

Only `{ operation: "graphPage", limit: 1..500 }` is supported. This is an initial
page, not cursor pagination. The fixed parameterized read uses READ access,
fetches `limit + 1` rows, and returns `recordCount` and `hasMore`. Each row has
one node and at most one outgoing edge plus its target, so a page contains at
most `2 * limit` distinct nodes and `limit` relationships. Isolated nodes are
included. Parallel edges and self-loops preserve their distinct element IDs.
Ordering uses opaque element IDs and is only stable while graph data is unchanged.

`page.graph` matches PR #9's plain `{ nodes, relationships }` contract without
importing that unmerged implementation. Nodes use `{ id, labels, properties }`;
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
