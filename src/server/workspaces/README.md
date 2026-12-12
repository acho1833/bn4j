# Local workspace store

Server-only, local single-user persistence; Node 24 `node:sqlite`, Effect and Schema.
There are no renderer, browser storage, routes or Neo4j dependencies.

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
