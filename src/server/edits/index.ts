import { createHash, randomUUID } from "node:crypto";
import { Data, Effect, Schema } from "effect";
import neo4j, { type Driver, type Transaction } from "neo4j-driver";
import type { PropertyValue } from "../../graph/model";

export type EditableValue = Extract<PropertyValue, string | boolean | null>;

const Text = Schema.String.check(
  Schema.makeFilter<string>((s) => s.length > 0 && s.length <= 1024),
);
const Identifier = Schema.String.check(
  Schema.makeFilter<string>((s) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(s)),
);
// Deliberately narrow first foundation: no lossy temporal, integer, float or array coercion.
const Scalar = Schema.Union([
  Schema.String.check(Schema.makeFilter<string>((s) => s.length <= 4096)),
  Schema.Boolean,
  Schema.Null,
]);
const Draft = Schema.Struct({
  kind: Schema.Literals(["node", "relationship"]),
  category: Identifier,
  key: Identifier,
  value: Text,
  property: Identifier,
  after: Scalar,
});
const Confirmation = Schema.Struct({
  token: Text,
  digest: Text,
  confirmed: Schema.Literal(true),
});
const Token = Schema.Struct({ token: Text });
type Draft = typeof Draft.Type;
export interface Authority {
  readonly connection: string;
  readonly database: string;
  readonly workspace: string;
  readonly session: string;
  /** Changes on reconnect, navigation, permission change or source replacement. */
  readonly revision: string;
  readonly source: "live" | "sample" | "snapshot";
  readonly canWrite: boolean;
}
export class EditFailure extends Data.TaggedError("EditFailure")<{
  readonly cleanupFailed?: boolean;
  readonly kind:
    | "disabled"
    | "unauthorized"
    | "validation"
    | "reload"
    | "expired"
    | "replay"
    | "busy"
    | "unavailable"
    | "unknown";
}> {}
export interface Review {
  readonly token: string;
  readonly digest: string;
  readonly target: string;
  readonly kind: Draft["kind"];
  readonly property: string;
  readonly before: EditableValue;
  readonly after: EditableValue;
  readonly expiresAt: number;
}
type Session = Pick<
  ReturnType<Driver["session"]>,
  "beginTransaction" | "close"
>;
type Tx = Pick<Transaction, "run" | "commit" | "rollback">;
export interface EditDriver {
  session(config: {
    database: string;
    defaultAccessMode: "WRITE" | "READ";
  }): Session;
}
interface Pending {
  readonly draft: Draft;
  readonly scope: string;
  readonly review: Review;
  readonly snapshot: string;
  readonly tx: Tx;
  readonly session: Session;
  timer: ReturnType<typeof setTimeout>;
}
const fail = (kind: EditFailure["kind"]): never => {
  throw new EditFailure({ kind });
};
const sanitize = (e: unknown) =>
  e instanceof EditFailure ? e : new EditFailure({ kind: "unavailable" });
const decode = <T>(schema: Schema.Codec<T, unknown>, value: unknown): T => {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(
      value,
    );
  } catch {
    return fail("validation");
  }
};
const fingerprint = (value: unknown): string => {
  if (neo4j.isInt(value)) return `integer:${value.toString()}`;
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value))
    return `float:${value}`;
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(",")}]`;
  if (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return `{${Object.keys(value)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${fingerprint((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  return fail("reload");
};
const pattern = (d: Draft) =>
  d.kind === "node" ? `(e:${d.category})` : `()-[e:${d.category}]->()`;
const projection = (d: Draft) =>
  `elementId(e) AS id, properties(e) AS props, ${d.kind === "node" ? "labels(e)" : "[type(e), elementId(startNode(e)), elementId(endNode(e))]"} AS shape`;
const select = (d: Draft) =>
  `MATCH ${pattern(d)} WHERE e.${d.key} = $value RETURN ${projection(d)} LIMIT 2`;
function row(result: Awaited<ReturnType<Tx["run"]>>) {
  if (result.records.length !== 1) return fail("reload");
  const record = result.records[0];
  const id = decode(Text, record.get("id"));
  const props = record.get("props") as Record<string, unknown>;
  const shape = record.get("shape");
  if (!props || Object.getPrototypeOf(props) !== Object.prototype)
    return fail("reload");
  if (Buffer.byteLength(fingerprint(props)) > 16384) return fail("reload");
  return { id, props, snapshot: fingerprint({ props, shape }) };
}

/** Disabled internal API. No route imports this module. Driver and authority are trusted server dependencies.
 * One service belongs to one authenticated server session, not to one HTTP request.
 * Credentials never enter requests, reviews or failures. Driver ownership stays with caller.
 */
export function createPropertyEditor(options: {
  enabled?: boolean;
  driver: EditDriver;
  authority: () => Authority;
}) {
  let pending: Pending | undefined;
  let opening = false;
  let executing = false;
  let reconciling = false;
  let cleanupFault = false;
  let closed = false;
  const outstanding = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const own = <T>(task: Promise<T>): Promise<T> => {
    outstanding.add(task);
    const settled = () => {
      outstanding.delete(task);
    };
    void task.then(settled, settled);
    return task;
  };
  // An uncertain commit permanently quarantines this service. A new review cannot silently retry it.
  let uncertain: { draft: Draft; scope: string; review: Review } | undefined;
  const authority = () => {
    if (typeof window !== "undefined" || options.enabled !== true || closed)
      return fail("disabled");
    const a = options.authority();
    if (a.source !== "live" || a.canWrite !== true) return fail("unauthorized");
    for (const v of [
      a.connection,
      a.database,
      a.workspace,
      a.session,
      a.revision,
    ])
      decode(Text, v);
    return {
      database: a.database,
      scope: JSON.stringify([
        a.connection,
        a.database,
        a.workspace,
        a.session,
        a.revision,
      ]),
    };
  };
  const cleanup = async (
    p: Pick<Pending, "tx" | "session">,
    rollback: boolean,
  ) => {
    let failed = false;
    if (rollback) {
      try {
        await p.tx.rollback();
      } catch {
        failed = true;
      }
    }
    try {
      await p.session.close();
    } catch {
      failed = true;
    }
    cleanupFault ||= failed;
    return failed;
  };
  const effect = <T>(f: () => Promise<T>, owned = true) =>
    Effect.uninterruptible(
      Effect.tryPromise({
        try: () => (owned ? own(f()) : f()),
        catch: (e) => {
          const error = sanitize(e);
          return cleanupFault
            ? new EditFailure({ kind: error.kind, cleanupFailed: true })
            : error;
        },
      }),
    );
  return {
    preview: (input: unknown): Effect.Effect<Review, EditFailure> =>
      effect(async () => {
        const a = authority();
        const draft = decode(Draft, input);
        if (draft.key === draft.property) return fail("validation");
        if (pending || opening || executing || reconciling) return fail("busy");
        if (uncertain) return fail("unknown");
        if (cleanupFault) return fail("unavailable");
        opening = true;
        const started = Date.now();
        let session: Session | undefined;
        let tx: Tx | undefined;
        try {
          session = options.driver.session({
            database: a.database,
            defaultAccessMode: "WRITE",
          });
          tx = session.beginTransaction({ timeout: 15000 });
          // This is the first identity lookup. No element ID supplied by a previous transaction is accepted.
          const found = row(
            await tx.run(select(draft), { value: draft.value }),
          );
          const before = decode(Scalar, found.props[draft.property] ?? null);
          if (authority().scope !== a.scope || closed) return fail("reload");
          const token = randomUUID();
          const expiresAt = started + 10000;
          if (Date.now() >= expiresAt) return fail("expired");
          const digest = createHash("sha256")
            .update(
              JSON.stringify([
                a.scope,
                token,
                found.id,
                draft,
                before,
                expiresAt,
              ]),
            )
            .digest("hex");
          const review: Review = Object.freeze({
            token,
            digest,
            target: found.id,
            kind: draft.kind,
            property: draft.property,
            before,
            after: draft.after,
            expiresAt,
          });
          const p: Pending = {
            draft,
            scope: a.scope,
            review,
            snapshot: found.snapshot,
            tx,
            session,
            timer: setTimeout(
              () => {
                if (pending === p) {
                  pending = undefined;
                  executing = true;
                  void own(
                    cleanup(p, true).finally(() => {
                      executing = false;
                    }),
                  );
                }
              },
              Math.max(0, expiresAt - Date.now()),
            ),
          };
          pending = p;
          return review;
        } catch (e) {
          if (session) {
            if (tx) await cleanup({ tx, session }, true);
            else {
              try {
                await session.close();
              } catch {
                cleanupFault = true;
              }
            }
          }
          throw e;
        } finally {
          opening = false;
        }
      }),
    commit: (
      input: unknown,
    ): Effect.Effect<
      { outcome: "committed"; review: Review; cleanupFailed: boolean },
      EditFailure
    > =>
      effect(async () => {
        const a = authority();
        const confirmation = decode(Confirmation, input);
        if (cleanupFault) return fail("unavailable");
        const p = pending;
        if (!p || p.review.token !== confirmation.token) return fail("replay");
        if (p.scope !== a.scope || p.review.digest !== confirmation.digest)
          return fail("unauthorized");
        // Consume synchronously, before I/O: duplicate clicks cannot enter this transaction.
        pending = undefined;
        executing = true;
        clearTimeout(p.timer);
        let committing = false;
        let cleanupFailed = false;
        try {
          if (Date.now() >= p.review.expiresAt) return fail("expired");
          const d = p.draft;
          // An empty additive map takes the entity write lock without reading or rewriting
          // a business property. Read the snapshot only after that lock is acquired.
          // Identity remains scoped to the SAME explicit transaction that produced the review.
          const locked = row(
            await p.tx.run(
              `MATCH ${pattern(d)} WHERE elementId(e) = $id SET e += $lock RETURN ${projection(d)}`,
              { id: p.review.target, lock: {} },
            ),
          );
          if (locked.id !== p.review.target || locked.snapshot !== p.snapshot)
            return fail("reload");
          const selected = row(await p.tx.run(select(d), { value: d.value }));
          if (selected.id !== locked.id || selected.snapshot !== p.snapshot)
            return fail("reload");
          if (authority().scope !== p.scope || Date.now() >= p.review.expiresAt)
            return fail("reload");
          const changed = row(
            await p.tx.run(
              `MATCH ${pattern(d)} WHERE elementId(e) = $id SET e.${d.property} = $after RETURN ${projection(d)}`,
              { id: p.review.target, after: d.after },
            ),
          );
          if (
            changed.id !== p.review.target ||
            fingerprint(changed.props[d.property] ?? null) !==
              fingerprint(d.after)
          )
            return fail("reload");
          if (authority().scope !== p.scope || Date.now() >= p.review.expiresAt)
            return fail("reload");
          committing = true;
          await p.tx.commit();
        } catch (e) {
          if (committing) {
            uncertain = { draft: p.draft, scope: p.scope, review: p.review };
            throw new EditFailure({ kind: "unknown" });
          }
          throw e;
        } finally {
          cleanupFailed = await cleanup(p, !committing);
          executing = false;
        }
        return {
          outcome: "committed",
          review: p.review,
          cleanupFailed,
        };
      }),
    /** Observation only: a new transaction cannot prove original identity or resolve an unknown acknowledgement.
     * Never labels a matching value as confirmed commit; never enables a retry.
     */
    reconcile: (
      input: unknown,
    ): Effect.Effect<
      {
        outcome: "unknown";
        observed: "before" | "after" | "other" | "missing-or-ambiguous";
      },
      EditFailure
    > =>
      effect(async () => {
        const a = authority();
        const token = decode(Token, input);
        const u = uncertain;
        if (!u || token.token !== u.review.token || u.scope !== a.scope)
          return fail("unauthorized");
        if (reconciling || executing || opening || pending) return fail("busy");
        if (cleanupFault) return fail("unavailable");
        reconciling = true;
        let session: Session | undefined;
        let tx: Tx | undefined;
        try {
          session = options.driver.session({
            database: a.database,
            defaultAccessMode: "READ",
          });
          tx = session.beginTransaction({ timeout: 4000 });
          const result = await tx.run(select(u.draft), {
            value: u.draft.value,
          });
          if (result.records.length !== 1)
            return { outcome: "unknown", observed: "missing-or-ambiguous" };
          const current = row(result).props[u.draft.property] ?? null;
          return {
            outcome: "unknown",
            observed:
              fingerprint(current) === fingerprint(u.review.after)
                ? "after"
                : fingerprint(current) === fingerprint(u.review.before)
                  ? "before"
                  : "other",
          };
        } finally {
          try {
            if (session) {
              if (tx) {
                if (await cleanup({ tx, session }, true)) fail("unavailable");
              } else {
                try {
                  await session.close();
                } catch {
                  cleanupFault = true;
                  fail("unavailable");
                }
              }
            }
            // A return from the try is released only after cleanup and this final check.
            if (authority().scope !== u.scope) fail("unauthorized");
          } finally {
            reconciling = false;
          }
        }
      }),
    close: (): Effect.Effect<void, EditFailure> =>
      effect(() => {
        closed = true;
        closing ??= (async () => {
          const p = pending;
          pending = undefined;
          if (p) {
            clearTimeout(p.timer);
            own(cleanup(p, true));
          }
          // Rejections belong to their original operation; disposal reports cleanup faults.
          while (outstanding.size) await Promise.allSettled([...outstanding]);
          if (cleanupFault) return fail("unavailable");
        })();
        return closing;
      }, false),
  };
}
