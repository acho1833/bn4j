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
  const driverClose = vi.fn(async () => {});
  const rollback = vi.fn(async () => {
    working = { ...stored };
  });
  const close = vi.fn(async () => {});
  const read = vi.fn(async () => {});
  const commit = vi.fn(async () => {
    stored = { ...working };
    if (commitFailure) throw Error("secret credential in driver error");
  });
  const driver = {
    close: driverClose,
    session: (config: { defaultAccessMode: string }) => {
      sessions.push(config.defaultAccessMode);
      working = { ...stored };
      return {
        close,
        beginTransaction: () => ({
          rollback,
          commit,
          run: async (query: string, params: Record<string, unknown>) => {
            await read();
            queries.push(query);
            if (query.includes(" = $after")) {
              if (writeFailure) throw Error("secret");
              working.name = params.after;
            } else if (query.includes("SET e.name = e.name")) {
              // The old locking query reads before waiting and restores that stale value.
              working = { ...stored, name: working.name };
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
    read,
    driverClose,
    stored: () => stored,
    scope: (patch: Partial<Authority>) => {
      authority = { ...authority, ...patch };
    },
    conflict: () => {
      stored.name = "Conflict";
    },
    restore: () => {
      stored.name = "Before";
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
function gate() {
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    wait: async () => {
      enter();
      await held;
    },
  };
}
const confirmation = (r: { token: string; digest: string }) => ({
  token: r.token,
  digest: r.digest,
  confirmed: true,
});
describe("owned edit lifecycle", () => {
  it("admits another review only after successful cleanup settles", async () => {
    const f = fixture();
    const r = await run(f.editor.preview(draft));
    const g = gate();
    f.close.mockImplementationOnce(g.wait);
    const operation = run(f.editor.commit(confirmation(r)));
    await g.entered;
    try {
      await failure(f.editor.preview(draft), "busy");
    } finally {
      g.release();
      await operation;
    }
    const next = await run(f.editor.preview(draft));
    expect(await run(f.editor.commit(confirmation(next)))).toMatchObject({
      outcome: "committed",
      cleanupFailed: false,
    });
    expect(f.commit).toHaveBeenCalledTimes(2);
    expect(f.rollback).not.toHaveBeenCalled();
    await run(f.editor.close());
  });
  for (const expires of [false, true])
    it(`keeps cleanup busy and latches faults (expiry=${expires})`, async () => {
      if (expires) vi.useFakeTimers();
      const f = fixture();
      const r = await run(f.editor.preview(draft));
      const g = gate();
      f.close.mockImplementationOnce(async () => {
        await g.wait();
        throw Error("secret");
      });
      const operation = expires
        ? undefined
        : run(f.editor.commit(confirmation(r)));
      if (expires) await vi.advanceTimersByTimeAsync(10001);
      await g.entered;
      try {
        await failure(f.editor.preview(draft), "busy");
      } finally {
        g.release();
      }
      if (operation)
        expect(await operation).toMatchObject({
          outcome: "committed",
          cleanupFailed: true,
        });
      if (operation) {
        await failure(f.editor.preview(draft), "unavailable");
        await failure(f.editor.commit(confirmation(r)), "unavailable");
      }
      await failure(f.editor.close(), "unavailable");
      expect(f.commit).toHaveBeenCalledTimes(expires ? 0 : 1);
      expect(f.sessions).toHaveLength(1);
    });
  for (const lost of [false, true])
    it(`close drains acknowledgement and cleanup (lost=${lost})`, async () => {
      const f = fixture();
      const r = await run(f.editor.preview(draft));
      const ack = gate(),
        cleanup = gate();
      f.commit.mockImplementationOnce(async () => {
        await ack.wait();
        if (lost) throw Error("secret");
      });
      f.close.mockImplementationOnce(cleanup.wait);
      const commit = run(Effect.result(f.editor.commit(confirmation(r))));
      await ack.entered;
      let disposed = false;
      const first = run(f.editor.close()).then(() => {
        disposed = true;
      });
      const second = run(f.editor.close());
      try {
        await failure(f.editor.preview(draft), "disabled");
        expect(disposed).toBe(false);
        ack.release();
        await cleanup.entered;
        await failure(f.editor.preview(draft), "disabled");
        expect(disposed).toBe(false);
      } finally {
        ack.release();
        cleanup.release();
        await Promise.all([commit, first, second]);
      }
      const result = await commit;
      expect(result).toMatchObject(
        lost
          ? { _tag: "Failure", failure: { kind: "unknown" } }
          : { _tag: "Success", success: { outcome: "committed" } },
      );
      expect(f.commit).toHaveBeenCalledTimes(1);
      expect(f.rollback).not.toHaveBeenCalled();
      expect(f.close).toHaveBeenCalledTimes(1);
      expect(f.driverClose).not.toHaveBeenCalled();
    });
  for (const stage of ["preview", "rollback", "expiry"] as const)
    it(`close drains ${stage}`, async () => {
      const f = fixture();
      const g = gate();
      if (stage === "expiry") vi.useFakeTimers();
      let preview: Promise<unknown> | undefined;
      if (stage === "preview") {
        f.read.mockImplementationOnce(g.wait);
        preview = run(Effect.result(f.editor.preview(draft)));
      } else {
        await run(f.editor.preview(draft));
        f.rollback.mockImplementationOnce(g.wait);
      }
      if (stage === "expiry") await vi.advanceTimersByTimeAsync(10001);
      let disposed = false;
      const first = run(f.editor.close()).then(() => {
        disposed = true;
      });
      await g.entered;
      const second = run(f.editor.close());
      try {
        await failure(f.editor.preview(draft), "disabled");
        expect(disposed).toBe(false);
      } finally {
        g.release();
        await Promise.all([preview, first, second]);
      }
      expect(f.rollback).toHaveBeenCalledTimes(1);
      expect(f.close).toHaveBeenCalledTimes(1);
    });
  for (const stage of ["read", "close"] as const)
    for (const change of ["unchanged", "scope", "revoke", "dispose"] as const)
      it(`withholds stale reconciliation at ${stage} after ${change}`, async () => {
        const f = fixture();
        const r = await run(f.editor.preview(draft));
        f.loseAck();
        await failure(f.editor.commit(confirmation(r)), "unknown");
        const g = gate();
        f[stage].mockImplementationOnce(g.wait);
        const observation = run(
          Effect.result(f.editor.reconcile({ token: r.token })),
        );
        await g.entered;
        if (change === "scope") f.scope({ workspace: "tab2", revision: "2" });
        if (change === "revoke") f.scope({ canWrite: false, revision: "2" });
        const closing =
          change === "dispose" ? run(f.editor.close()) : undefined;
        g.release();
        const result = await observation;
        await closing;
        try {
          expect(result).toMatchObject(
            change === "unchanged"
              ? {
                  _tag: "Success",
                  success: { outcome: "unknown", observed: "after" },
                }
              : {
                  _tag: "Failure",
                  failure: {
                    kind:
                      change === "scope"
                        ? "unauthorized"
                        : change === "revoke"
                          ? "unauthorized"
                          : "disabled",
                  },
                },
          );
          if (change === "unchanged")
            await failure(f.editor.preview(draft), "unknown");
          expect(f.commit).toHaveBeenCalledTimes(1);
          expect(f.queries.filter((q) => q.includes(" = $after"))).toHaveLength(
            1,
          );
          expect(f.rollback).toHaveBeenCalledTimes(1);
          expect(f.close).toHaveBeenCalledTimes(2);
        } finally {
          await run(f.editor.close());
        }
      });
  for (const observed of ["before", "other", "missing-or-ambiguous"] as const)
    for (const changed of [false, true])
      it(`rechecks ${observed} after cleanup (scope changed=${changed})`, async () => {
        const f = fixture();
        const r = await run(f.editor.preview(draft));
        f.loseAck();
        await failure(f.editor.commit(confirmation(r)), "unknown");
        if (observed === "before") f.restore();
        else if (observed === "other") f.conflict();
        else f.deleted();
        const g = gate();
        f.close.mockImplementationOnce(g.wait);
        const observation = run(
          Effect.result(f.editor.reconcile({ token: r.token })),
        );
        await g.entered;
        if (changed) f.scope({ revision: "2" });
        g.release();
        try {
          expect(await observation).toMatchObject(
            changed
              ? { _tag: "Failure", failure: { kind: "unauthorized" } }
              : { _tag: "Success", success: { outcome: "unknown", observed } },
          );
          expect(f.commit).toHaveBeenCalledTimes(1);
          expect(f.rollback).toHaveBeenCalledTimes(1);
          if (!changed) await failure(f.editor.preview(draft), "unknown");
        } finally {
          await run(f.editor.close());
        }
      });
});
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
  it.each(["node", "relationship"])(
    "preserves a concurrent %s commit when acquiring the lock",
    async (kind) => {
      const f = fixture();
      const review = await run(f.editor.preview({ ...draft, kind }));
      f.conflict();
      await failure(
        f.editor.commit({
          token: review.token,
          digest: review.digest,
          confirmed: true,
        }),
        "reload",
      );
      expect(f.stored()).toEqual({
        key: "alice",
        name: "Conflict",
        untouched: true,
      });
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.rollback).toHaveBeenCalledTimes(1);
    },
  );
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
