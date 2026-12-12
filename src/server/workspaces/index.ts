import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect, Schema } from "effect";
import {
  decode,
  emptyState,
  Id,
  LIMITS,
  Name,
  validateState,
  WorkspaceFailure,
  type WorkspaceState,
} from "./state";

export {
  emptyState,
  LIMITS,
  WorkspaceFailure,
  type WorkspaceState,
} from "./state";
export interface Tab {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
}
export interface Layout {
  readonly revision: number;
  readonly activeId: string | null;
  readonly tabs: readonly Tab[];
}
export interface Workspace extends Tab {
  readonly state: WorkspaceState;
}
export interface WorkspaceStore {
  list(): Effect.Effect<Layout, WorkspaceFailure>;
  create(name: unknown): Effect.Effect<Workspace, WorkspaceFailure>;
  load(id: string): Effect.Effect<Workspace, WorkspaceFailure>;
  save(
    id: string,
    expectedRevision: number,
    input: { readonly name: string; readonly state: WorkspaceState },
  ): Effect.Effect<Workspace, WorkspaceFailure>;
  setLayout(
    expectedRevision: number,
    ids: readonly string[],
    activeId: string | null,
  ): Effect.Effect<Layout, WorkspaceFailure>;
  close(): Effect.Effect<void, WorkspaceFailure>;
}
const Revision = Schema.Number.check(
  Schema.makeFilter<number>(
    (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER,
  ),
);
function sanitize(error: unknown): WorkspaceFailure {
  return error instanceof WorkspaceFailure
    ? error
    : new WorkspaceFailure({ kind: "storage" });
}

/** Trusted server configuration only. Never pass request fields to this factory. */
export function openWorkspaceStore(
  options: { readonly directory?: string } = {},
): Effect.Effect<WorkspaceStore, WorkspaceFailure> {
  return Effect.flatMap(Effect.yieldNow, () =>
    Effect.try({
      try: () => {
        if (typeof window !== "undefined")
          throw new WorkspaceFailure({ kind: "configuration" });
        const directory = resolve(
          options.directory ?? join(homedir(), ".bn4j", "workspaces"),
        );
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const canonical = realpathSync(directory);
        // A Git checkout (including linked worktrees) is never a storage destination.
        for (let parent = canonical; ; parent = dirname(parent)) {
          if (existsSync(join(parent, ".git")))
            throw new WorkspaceFailure({ kind: "configuration" });
          if (parent === dirname(parent)) break;
        }
        const file = join(canonical, "workspaces.sqlite");
        if (existsSync(file) && realpathSync(file) !== file)
          throw new WorkspaceFailure({ kind: "configuration" });
        if (existsSync(file) && statSync(file).size > LIMITS.databaseBytes)
          throw new WorkspaceFailure({ kind: "limit" });
        const db = new DatabaseSync(file, { timeout: 1000 });
        try {
          const version = db.prepare("PRAGMA user_version").get()?.user_version;
          if (version !== 0 && version !== 1)
            throw new WorkspaceFailure({ kind: "version" });
          if (version === 0) {
            if (
              db
                .prepare(
                  "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
                )
                .all().length
            )
              throw new WorkspaceFailure({ kind: "version" });
            db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE tabs (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, position INTEGER NOT NULL, state TEXT NOT NULL, snapshot TEXT);
          CREATE TABLE layout (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, active_id TEXT);
          INSERT INTO layout VALUES (1,0,NULL);
          PRAGMA user_version=1;
          COMMIT;`);
          }
          if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
            throw new WorkspaceFailure({ kind: "storage" });
          const pageSize = Number(
            db.prepare("PRAGMA page_size").get()?.page_size,
          );
          const maxPages = Math.floor(LIMITS.databaseBytes / pageSize);
          if (!Number.isSafeInteger(maxPages) || maxPages < 1)
            throw new WorkspaceFailure({ kind: "storage" });
          db.exec(
            `PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA max_page_count=${maxPages};`,
          );
        } catch (error) {
          db.close();
          throw error;
        }
        let closed = false;
        const run = <T>(
          operation: () => T,
        ): Effect.Effect<T, WorkspaceFailure> =>
          Effect.flatMap(Effect.yieldNow, () =>
            Effect.try({
              try: () => {
                if (closed) throw new WorkspaceFailure({ kind: "closed" });
                return operation();
              },
              catch: sanitize,
            }),
          );
        const transaction = <T>(operation: () => T): T => {
          db.exec("BEGIN IMMEDIATE");
          try {
            const result = operation();
            db.exec("COMMIT");
            return result;
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        };
        const list = (): Layout => {
          const row = db
            .prepare("SELECT revision,active_id FROM layout WHERE singleton=1")
            .get();
          if (!row) throw new WorkspaceFailure({ kind: "storage" });
          const tabs = db
            .prepare("SELECT id,name,revision FROM tabs ORDER BY position")
            .all()
            .map((tab) => ({
              id: decode(Id, tab.id),
              name: decode(Name, tab.name),
              revision: decode(Revision, tab.revision),
            }));
          const activeId = decode(Schema.NullOr(Id), row.active_id);
          if (
            tabs.length > LIMITS.workspaces ||
            (activeId !== null && !tabs.some((t) => t.id === activeId)) ||
            (tabs.length > 0 && activeId === null)
          )
            throw new WorkspaceFailure({ kind: "storage" });
          return { revision: decode(Revision, row.revision), activeId, tabs };
        };
        const load = (id: string): Workspace => {
          decode(Id, id);
          const row = db
            .prepare("SELECT name,revision,state,snapshot FROM tabs WHERE id=?")
            .get(id);
          if (!row) throw new WorkspaceFailure({ kind: "missing" });
          if (
            typeof row.state !== "string" ||
            (row.snapshot !== null && typeof row.snapshot !== "string")
          )
            throw new WorkspaceFailure({ kind: "storage" });
          if (
            Buffer.byteLength(row.state) +
              (typeof row.snapshot === "string"
                ? Buffer.byteLength(row.snapshot)
                : 0) >
            LIMITS.bytes
          )
            throw new WorkspaceFailure({ kind: "limit" });
          const state = validateState({
            ...JSON.parse(row.state),
            snapshot: row.snapshot === null ? null : JSON.parse(row.snapshot),
          });
          return {
            id,
            name: decode(Name, row.name),
            revision: decode(Revision, row.revision),
            state,
          };
        };
        return {
          list: () => run(() => transaction(list)),
          create: (input) =>
            run(() =>
              transaction(() => {
                const name = decode(Name, input);
                const layout = list();
                if (layout.tabs.length >= LIMITS.workspaces)
                  throw new WorkspaceFailure({ kind: "limit" });
                const id = randomUUID();
                const { snapshot: _, ...state } = emptyState;
                db.prepare("INSERT INTO tabs VALUES (?,?,0,?,?,NULL)").run(
                  id,
                  name,
                  layout.tabs.length,
                  JSON.stringify(state),
                );
                db.prepare(
                  "UPDATE layout SET revision=revision+1,active_id=? WHERE singleton=1",
                ).run(id);
                return load(id);
              }),
            ),
          load: (id) => run(() => load(id)),
          save: (id, expectedRevision, input) =>
            run(() => {
              decode(Id, id);
              decode(Revision, expectedRevision);
              const validated = decode(
                Schema.Struct({ name: Name, state: Schema.Unknown }),
                input,
              );
              const { snapshot, ...state } = validateState(validated.state);
              return transaction(() => {
                // Validate current state too: corrupt/unsupported rows are never overwritten.
                if (load(id).revision !== expectedRevision)
                  throw new WorkspaceFailure({ kind: "conflict" });
                const result = db
                  .prepare(
                    "UPDATE tabs SET name=?,revision=revision+1,state=?,snapshot=? WHERE id=? AND revision=?",
                  )
                  .run(
                    validated.name,
                    JSON.stringify(state),
                    snapshot === null ? null : JSON.stringify(snapshot),
                    id,
                    expectedRevision,
                  );
                if (result.changes !== 1)
                  throw new WorkspaceFailure({ kind: "conflict" });
                return load(id);
              });
            }),
          setLayout: (expectedRevision, ids, activeId) =>
            run(() =>
              transaction(() => {
                decode(Revision, expectedRevision);
                const order = decode(Schema.Array(Id), ids);
                decode(Schema.NullOr(Id), activeId);
                const current = list();
                if (current.revision !== expectedRevision)
                  throw new WorkspaceFailure({ kind: "conflict" });
                if (
                  order.length !== current.tabs.length ||
                  new Set(order).size !== order.length ||
                  current.tabs.some((t) => !order.includes(t.id)) ||
                  (order.length === 0
                    ? activeId !== null
                    : !order.includes(activeId ?? ""))
                )
                  throw new WorkspaceFailure({ kind: "validation" });
                for (const [index, id] of order.entries())
                  db.prepare("UPDATE tabs SET position=? WHERE id=?").run(
                    index,
                    id,
                  );
                db.prepare(
                  "UPDATE layout SET revision=revision+1,active_id=? WHERE singleton=1",
                ).run(activeId);
                return list();
              }),
            ),
          close: () =>
            Effect.try({
              try: () => {
                if (!closed) {
                  db.close();
                  closed = true;
                }
              },
              catch: sanitize,
            }),
        };
      },
      catch: sanitize,
    }),
  );
}
