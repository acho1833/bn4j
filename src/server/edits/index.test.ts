import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Authority,
  createPropertyEditor,
  type EditDriver,
  EditFailure,
} from "./index";

const initial: Authority = {
  connection: "local",
  database: "neo4j",
  workspace: "tab1",
  session: "session1",
  revision: "1",
  source: "live",
  canWrite: true,
};
const draft = {
  kind: "node",
  category: "Person",
  key: "key",
  value: "alice",
  property: "name",
  after: "Reviewed",
};
const run = Effect.runPromise;
function fixture(enabled = true) {
  let authority = { ...initial };
  let stored: Record<string, unknown> = {
    key: "alice",
    name: "Before",
    untouched: true,
  };
  let working = { ...stored };
  let count = 1;
  let identity = "tx-scoped-id";
  let commitFailure = false;
  let writeFailure = false;
  const queries: string[] = [];
  const sessions: string[] = [];
  const rollback = vi.fn(async () => {
    working = { ...stored };
  });
  const close = vi.fn(async () => {});
  const commit = vi.fn(async () => {
    stored = { ...working };
    if (commitFailure) throw Error("secret credential in driver error");
  });
  const driver = {
    session: (config: { defaultAccessMode: string }) => {
      sessions.push(config.defaultAccessMode);
      working = { ...stored };
      return {
        close,
        beginTransaction: () => ({
          rollback,
          commit,
          run: async (query: string, params: Record<string, unknown>) => {
            queries.push(query);
            if (query.includes(" = $after")) {
              if (writeFailure) throw Error("secret");
              working.name = params.after;
            } else if (query.includes(" SET ")) working = { ...stored };
            else if (config.defaultAccessMode === "READ")
              working = { ...stored };
            const rows = Array.from({ length: count }, () => ({
              get: (key: string) =>
                key === "id"
                  ? identity
                  : key === "props"
                    ? { ...working }
                    : ["Person"],
            }));
            return { records: rows };
          },
        }),
      };
    },
  } as unknown as EditDriver;
  const editor = createPropertyEditor({
    enabled,
    driver,
    authority: () => authority,
  });
  return {
    editor,
    queries,
    sessions,
    commit,
    rollback,
    close,
    stored: () => stored,
    scope: (patch: Partial<Authority>) => {
      authority = { ...authority, ...patch };
    },
    conflict: () => {
      stored.name = "Conflict";
    },
    ambiguous: () => {
      count = 2;
    },
    deleted: () => {
      count = 0;
    },
    recreated: () => {
      identity = "replacement";
    },
    loseAck: () => {
      commitFailure = true;
    },
    failWrite: () => {
      writeFailure = true;
    },
  };
}
async function failure(
  effect: Effect.Effect<unknown, EditFailure>,
  kind: EditFailure["kind"],
) {
  const result = await run(Effect.flip(effect));
  expect(result).toBeInstanceOf(EditFailure);
  expect(result.kind).toBe(kind);
  expect(JSON.stringify(result)).not.toContain("secret");
}
afterEach(() => vi.useRealTimers());
describe("disabled internal property editing", () => {
  it("produces a no-op review without writing and closes it without committing", async () => {
    const f = fixture();
    const review = await run(f.editor.preview({ ...draft, after: "Before" }));
    expect(review.before).toBe(review.after);
    expect(f.queries.every((query) => !query.includes("SET"))).toBe(true);
    await run(f.editor.close());
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.rollback).toHaveBeenCalledTimes(1);
    expect(f.stored().name).toBe("Before");
  });
  it("retains confirmed outcome when session cleanup fails and blocks reuse", async () => {
    const f = fixture();
    const review = await run(f.editor.preview(draft));
    f.close.mockRejectedValueOnce(Error("secret"));
    const result = await run(
      f.editor.commit({
        token: review.token,
        digest: review.digest,
        confirmed: true,
      }),
    );
    expect(result.outcome).toBe("committed");
    expect(result.cleanupFailed).toBe(true);
    expect(f.stored().name).toBe("Reviewed");
    await failure(f.editor.preview(draft), "unavailable");
    await failure(f.editor.close(), "unavailable");
  });
  it("defaults disabled and rejects sample, snapshot and insufficient permissions without a session", async () => {
    const disabled = fixture(false);
    await failure(disabled.editor.preview(draft), "disabled");
    expect(disabled.sessions).toEqual([]);
    for (const patch of [
      { source: "sample" },
      { source: "snapshot" },
      { canWrite: false },
    ] as Partial<Authority>[]) {
      const f = fixture();
      f.scope(patch);
      await failure(f.editor.preview(draft), "unauthorized");
      expect(f.sessions).toEqual([]);
    }
  });
  it("previews without SET and commits exactly reviewed property in same transaction", async () => {
    const f = fixture();
    const review = await run(f.editor.preview(draft));
    expect(review.before).toBe("Before");
    expect(f.queries).toHaveLength(1);
    expect(f.queries[0]).not.toContain("SET");
    expect(f.stored().name).toBe("Before");
    const result = await run(
      f.editor.commit({
        token: review.token,
        digest: review.digest,
        confirmed: true,
      }),
    );
    expect(result.outcome).toBe("committed");
    expect(f.sessions).toEqual(["WRITE"]);
    expect(f.stored()).toEqual({
      key: "alice",
      name: "Reviewed",
      untouched: true,
    });
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it("rejects altered values, identifiers, target IDs and unsupported scalar types", async () => {
    for (const input of [
      { ...draft, property: "name` SET x" },
      { ...draft, after: 42 },
      { ...draft, target: "old-id" },
      { ...draft, property: "key" },
    ]) {
      const f = fixture();
      await failure(f.editor.preview(input), "validation");
      expect(f.sessions).toEqual([]);
    }
  });
  it("binds confirmation to every active authority field and reviewed digest", async () => {
    for (const field of [
      "connection",
      "database",
      "workspace",
      "session",
      "revision",
    ] as const) {
      const f = fixture();
      const r = await run(f.editor.preview(draft));
      f.scope({ [field]: "other" });
      await failure(
        f.editor.commit({ token: r.token, digest: r.digest, confirmed: true }),
        "unauthorized",
      );
      expect(f.commit).not.toHaveBeenCalled();
      await run(f.editor.close());
    }
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    await failure(
      f.editor.commit({ token: r.token, digest: "altered", confirmed: true }),
      "unauthorized",
    );
    await failure(
      f.editor.commit({ token: r.token, digest: r.digest, confirmed: false }),
      "validation",
    );
    await run(f.editor.close());
  });
  it("blocks ambiguity, conflict, deletion and recreation and rolls back", async () => {
    const a = fixture();
    a.ambiguous();
    await failure(a.editor.preview(draft), "reload");
    expect(a.rollback).toHaveBeenCalledTimes(1);
    for (const change of [
      "conflict",
      "ambiguous",
      "deleted",
      "recreated",
    ] as const) {
      const f = fixture();
      const r = await run(f.editor.preview(draft));
      f[change]();
      await failure(
        f.editor.commit({ token: r.token, digest: r.digest, confirmed: true }),
        "reload",
      );
      expect(f.rollback).toHaveBeenCalledTimes(1);
      expect(f.commit).not.toHaveBeenCalled();
    }
  });
  it("consumes token before duplicate clicks reach I/O", async () => {
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    const input = { token: r.token, digest: r.digest, confirmed: true };
    const first = run(f.editor.commit(input));
    await failure(f.editor.commit(input), "replay");
    await first;
    await failure(f.editor.commit(input), "replay");
    expect(f.commit).toHaveBeenCalledTimes(1);
  });
  it("rolls back failure before commit and preserves draft", async () => {
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    f.failWrite();
    await failure(
      f.editor.commit({ token: r.token, digest: r.digest, confirmed: true }),
      "unavailable",
    );
    expect(f.stored().name).toBe("Before");
    expect(r.after).toBe("Reviewed");
    expect(f.rollback).toHaveBeenCalledTimes(1);
  });
  it("never retries lost acknowledgement; reads observation without claiming identity or commit", async () => {
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    f.loseAck();
    await failure(
      f.editor.commit({ token: r.token, digest: r.digest, confirmed: true }),
      "unknown",
    );
    await failure(f.editor.preview(draft), "unknown");
    expect(await run(f.editor.reconcile({ token: r.token }))).toEqual({
      outcome: "unknown",
      observed: "after",
    });
    expect(f.sessions).toEqual(["WRITE", "READ"]);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await failure(f.editor.preview(draft), "unknown");
  });
  it("expires pending reviews and closes idle transaction", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    await vi.advanceTimersByTimeAsync(10001);
    await failure(
      f.editor.commit({ token: r.token, digest: r.digest, confirmed: true }),
      "replay",
    );
    expect(f.rollback).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it("does not multiply parallel relationship targets; relationship preview uses directed pattern", async () => {
    const f = fixture();
    const r = await run(
      f.editor.preview({ ...draft, kind: "relationship", category: "KNOWS" }),
    );
    expect(f.queries[0]).toContain("()-[e:KNOWS]->()");
    expect(r.kind).toBe("relationship");
    await run(f.editor.close());
  });
});
