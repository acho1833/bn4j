# Local workspace store

Server-only, local single-user persistence; Node 24 `node:sqlite`, Effect and Schema.
There are no renderer, browser storage, routes or Neo4j dependencies.

The store remains independent of transport. The local API adapter described below
adds typed tRPC access without renderer or Neo4j calls.

```ts
const store = await Effect.runPromise(openWorkspaceStore());
try {
  const tab = await Effect.runPromise(store.create("Investigation"));
  const saved = await Effect.runPromise(
    store.save(tab.id, tab.revision, {
      name: tab.name,
      state: { ...emptyState, sourceMode: "synthetic", snapshot: chosenGraph },
    }),
  );
  // Keep saved.revision for the next edit. Reload and resolve conflicts explicitly.
  const layout = await Effect.runPromise(store.list());
  await Effect.runPromise(
    store.setLayout(layout.revision, [saved.id], saved.id),
  );
} finally {
  await Effect.runPromise(store.close());
}
```

`create` generates a stable UUID, appends a tab, activates it and increments the
layout revision. `save` atomically replaces one named tab's explicitly supplied
state and snapshot, incrementing only that tab's revision. `setLayout` requires
the complete permutation of existing IDs and an active member (or null when
empty). It checks a separate layout revision. `list` reads only metadata, never
graph JSON. `load` validates and returns one tab. Close is idempotent. This slice
does not delete tabs or automatically collect graph data from a live connection.

State version 1 stores source mode (`empty`, `synthetic`, `user-snapshot`),
schema-agnostic label/type and hidden-ID filters, a structured last successful
read scope (page or neighborhood, limit 1–500), camera, pins, positions and typed
exact-ID selection. A null snapshot is supported. Pins, positions and selection
must resolve in a supplied snapshot. Hidden filter IDs and read scope may refer
to unloaded data. Nodes and relationships have separate exact ID namespaces;
duplicates and missing endpoints fail. Parallel relationships and self-loops
remain separate records. Integer strings remain strings; unsafe numeric integers
fail validation. Graph properties are explicit user data, with no key blacklist
or schema assumptions. The caller must supply only synthetic or user-chosen
snapshots suitable for local persistence; this store cannot infer whether an
arbitrary graph property contains sensitive user data.

The integration must construct this allowlisted DTO deliberately: no spreading
connection objects, request objects, query drafts, headers or errors into state.
Unknown fields, driver/class instances, cycles and accessors fail validation.
There is no query text field and restore executes no queries. Errors contain only
a tagged kind, never input values, paths, underlying SQLite messages or logs.

Default location is `~/.bn4j/workspaces/workspaces.sqlite`. The optional directory
is trusted server configuration, never a request parameter. Git checkouts and
database-file symlinks are rejected. On Windows, the account's directory ACLs
govern access; POSIX directory creation requests mode 0700. This is not encrypted
storage. Always close in a finalizer; only open when ready to own the handle.

Exported `LIMITS`: 32 tabs; 2 MiB UTF-8 JSON per complete state; 10,000 nodes;
20,000 relationships; nesting depth 32; 200,000 visited values; 64 MiB SQLite main
database (page-size adjusted). All limits apply together. Names: 1–200 UTF-16 code
units; IDs: 1–1024; filter labels/types: 1–256; zoom: finite, >0 and ≤1000.
Temporary rollback journals can consume additional disk space. SQLite operations
are synchronous and local; lock timeout is 1000 ms. Each operation yields before
work so pre-existing Effect interruption is observed; once a transaction starts,
it completes or rolls back synchronously. A cancellation after commit cannot undo
a committed save; reload revisions when an outcome is uncertain.

Writes use parameterized values, `BEGIN IMMEDIATE` and full synchronous commits.
Failed validation, optimistic conflicts and interrupted SQL statements preserve
the previous state. Existing corrupt or unsupported tab state cannot be replaced
through save; unrelated valid tabs remain independently readable/writable.
Unsupported database versions and unknown unversioned schemas reject opening
without reset or migration. Do not delete/reset files on errors. Independent review is
required before integration or use.

Focused evidence: `pnpm exec vitest run src/server/workspaces/store.test.ts` uses
temporary on-disk databases, actual close/reopen, two simultaneous handles,
synthetic graphs, stale revisions and a SQLite abort trigger to prove rollback.

## Typed local API (#89, server slice of #52)

`AppRouter.workspaces` provides `list` and `load({ id })` queries, plus these
mutations:

- `create({ name })`: creates an empty saved investigation; never reads a graph.
- `save({ id, expectedRevision, name, state, approveLiveSnapshot })`: validates
  the complete plain DTO, then atomically saves one investigation. The boolean
  is mandatory; `user-snapshot` state requires `true` on every save. The caller
  must explain local snapshot persistence and obtain explicit user approval
  before supplying that value. Source classification is supplied by the caller;
  the server cannot determine whether arbitrary properties came from live data.
- `setLayout({ expectedRevision, ids, activeId })`: updates saved order and active
  ID independently of workspace revisions, using the complete saved ID set.

`list` returns metadata only. `load` returns only the chosen saved state. No
procedure accepts paths, connection settings, credentials or query text, deletes
state, connects to a database, or executes a graph query. Graph property values
remain explicitly selected user data under the store contract above. Unknown
fields, invalid snapshots and unapproved live snapshots fail before store open.
Conflicts return HTTP 409 / tRPC `CONFLICT` with `Workspace failed: conflict`;
reload and reconcile explicitly. Other errors expose only allowlisted kinds,
without underlying storage errors, paths, stacks, request fields or logs.

Workspace access is **disabled by default**. Trusted server configuration
`BN4J_TRUSTED_LOCAL_ORIGIN` may declare one exact loopback origin, for example
`http://127.0.0.1:3000`, only when deployment independently binds the listener to
loopback and forbids remote proxies or tunnels. This setting is a deployment
assertion, not authentication. Next's Fetch `Request` does not expose the socket
peer, so Host/Origin alone cannot prove a local peer. Do not enable this adapter
on a remotely reachable listener, behind a proxy, or in an unverified deployment.
#52 owns that deployment decision; this change does not set the variable.

The supported local application entry point is `node src/server/local-app.ts`
(`pnpm dev`). It binds only loopback. After a normal Next build,
`pnpm start` selects production mode; standalone output and external Next launchers
are not supported for workspace access. The launcher currently supports direct
HTTP only and rejects HTTPS configuration rather than assuming a TLS proxy is
trusted. `BN4J_WORKSPACE_DIRECTORY` is optional trusted server configuration for
the store directory; it is never populated from requests. Tests must set it to
an explicit fresh disposable directory outside Git, rather than use the default.
The custom development server selects Next's supported Webpack mode; Turbopack's
hermetic root does not follow a reused dependency junction outside the checkout.

Before calling Next, this entry point inspects the actual Node socket and original
raw headers. It requires a loopback peer, exact configured Host, matching socket
protocol, origin-form canonical URL and same-origin evidence. Duplicate headers,
inconsistent parsed/raw headers, and any original forwarding or real-IP metadata
deny workspace trust, including loopback-looking values. Next 16.5.1 itself adds
forwarding headers; the late Fetch route accepts only consistent framework values
inside the original request's server-owned `AsyncLocalStorage` context. No client
header grants trust. A server-global symbol shares that context across the launcher
and Next's bundled route in the same Node process. URL, method and security headers
must still match the captured request. Concurrent requests have separate contexts.
Pinned NextURL also rewrites loopback IP URL hostnames to `localhost`. The Fetch
boundary accepts only that exact transformation of the captured original URL;
it validates origin and Host against the original evidence, never against an
arbitrary late alias. Scheme, port, path, query and security headers stay bound.

Ordinary `next dev`, `next start`, another process, middleware rewrites and proxy
deployments have no supported provenance guarantee and remain denied when proof
is missing or inconsistent. All code in this Node process is trusted; this is not
a sandbox against malicious server modules. A local process can make a matching
same-origin request, so this is a single-user transport boundary, not account
authentication. Never expose the listener through a proxy or tunnel. A local
relay that removes all proxy metadata and presents a fresh loopback request
is indistinguishable from another local process; the no-proxy prerequisite must
be enforced independently. A successful
local test does not verify an external deployment or production build. Independent
adapter retest and separate changed-risk boundary review are required before
integration; deployment still requires its own direct-loopback verification.

When enabled with original Node evidence, URL origin and Host must match the configured origin. POST requires
an exact matching Origin. GET requires either that Origin or `Sec-Fetch-Site:
same-origin` with no Origin. Cross-site fetch metadata, forwarding headers,
remote hosts and missing trust configuration or Node proof fail closed. Server-side callers
also need explicitly trusted context; request data must never populate that flag.
Workspace responses use `Cache-Control: no-store`. The shared request boundary
counts actual streamed POST bytes before tRPC parses JSON, caps complete request
bodies and URLs at 2 MiB, checks declared lengths, and rejects encoded bodies and
non-JSON POSTs. The complete DTO envelope also counts against the store's 2 MiB
validation budget, so available snapshot space is slightly smaller than 2 MiB.
These checks preserve the existing read procedures. Unrelated reads never open
or create the workspace store. Each workspace operation acquires and finalizes
its own handle; injected factories point tests exclusively at disposable paths.

#52 must keep **open tabs** separately from this **saved catalog**. Closing a UI
tab removes only its open-view membership; it must not call a deletion operation
or remove that ID from `setLayout`'s complete saved set. Reopening loads that ID
without rerunning queries. Keep unsaved drafts recoverable in memory, separate
from explicitly approved persisted state. The saved active ID is an existing
catalog member; when all views close, #52 chooses or creates Explore explicitly.
Open-view membership, draft recovery, saved timestamps/staleness presentation and
Docker volume wiring are left to #52; they are not added to state version 1 here.

`api.test.ts` exercises the request boundary and injected disposable SQLite,
including isolated snapshots, reopen/order/active ID, independent revisions,
SQLite abort rollback, invalid/live-unapproved input, actual body byte limits,
untrusted origins/hosts/proxy headers, safe errors and unrelated-read regression.
`node-boundary.test.ts` runs the pinned Next BaseServer normalization and actual
NextRequestAdapter with an injected synthetic catalog, including exact lifecycle,
proxy/remote/duplicate controls and async context isolation. This in-process test
does not replace independent verification of the actual local entry point.
