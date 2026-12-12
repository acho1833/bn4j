import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppRouter } from "../router";
import { emptyState, openWorkspaceStore } from ".";
import { workspaceInput } from "./api";
import { withLocalRequest } from "./node-boundary";
import { createLocalRequestHandler, REQUEST_BYTES } from "./transport";

const origin = "http://localhost:3000";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bn4j-api-"));
  directories.push(directory);
  const open = vi.fn(() => openWorkspaceStore({ directory }));
  const router = createAppRouter(undefined, open);
  const route = createLocalRequestHandler(router, origin);
  const handler = (request: Request) =>
    withLocalRequest(
      {
        method: request.method,
        url: request.url.slice(origin.length),
        headers: Object.fromEntries(request.headers),
        rawHeaders: [...request.headers].flat(),
        socket: { remoteAddress: "127.0.0.1" },
      } as IncomingMessage,
      origin,
      () => route(request),
    );
  async function request(
    procedure: string,
    input?: unknown,
    method = "POST",
    headers: Record<string, string> = {},
  ) {
    const url = `${origin}/api/trpc/${procedure}${method === "GET" && input !== undefined ? `?input=${encodeURIComponent(JSON.stringify(input))}` : ""}`;
    return handler(
      new Request(url, {
        method,
        headers: {
          host: "localhost:3000",
          origin,
          "content-type": "application/json",
          ...headers,
        },
        ...(method === "POST" ? { body: JSON.stringify(input) } : {}),
      }),
    );
  }
  const caller = router.createCaller({ trustedLocalWorkspace: true });
  return { directory, open, router, handler, request, caller };
}
const synthetic = (id: string) => ({
  ...emptyState,
  sourceMode: "synthetic" as const,
  snapshot: {
    nodes: [{ id, labels: ["Fixture"], properties: { name: id } }],
    relationships: [],
  },
});

describe("local workspace API", () => {
  it("persists two independent snapshots, order and active ID across request handles and reopen", async () => {
    const { request, caller, directory } = setup();
    const firstResponse = await request("workspaces.create", { name: "First" });
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()).result.data;
    const second = await caller.workspaces.create({ name: "Second" });
    expect(
      (
        await request("workspaces.save", {
          id: first.id,
          name: first.name,
          state: synthetic("a"),
          expectedRevision: 0,
          approveLiveSnapshot: false,
        })
      ).status,
    ).toBe(200);
    await caller.workspaces.save({
      id: second.id,
      name: "Second",
      state: synthetic("b"),
      expectedRevision: 0,
      approveLiveSnapshot: false,
    });
    const layout = await caller.workspaces.list();
    expect(layout.tabs.every((tab) => !("state" in tab))).toBe(true);
    expect(
      (
        await request("workspaces.setLayout", {
          expectedRevision: layout.revision,
          ids: [second.id, first.id],
          activeId: first.id,
        })
      ).status,
    ).toBe(200);
    const loaded = await request("workspaces.load", { id: first.id }, "GET");
    expect((await loaded.json()).result.data.state).toEqual(synthetic("a"));
    const listed = await request("workspaces.list", undefined, "GET");
    expect((await listed.json()).result.data.tabs).toEqual([
      { id: second.id, name: "Second", revision: 1 },
      { id: first.id, name: "First", revision: 1 },
    ]);
    const reopened = await Effect.runPromise(openWorkspaceStore({ directory }));
    try {
      expect(await Effect.runPromise(reopened.list())).toMatchObject({
        activeId: first.id,
        tabs: [{ id: second.id }, { id: first.id }],
      });
      expect((await Effect.runPromise(reopened.load(first.id))).state).toEqual(
        synthetic("a"),
      );
      expect((await Effect.runPromise(reopened.load(second.id))).state).toEqual(
        synthetic("b"),
      );
    } finally {
      await Effect.runPromise(reopened.close());
    }
  });

  it("returns explicit stale-save and layout conflicts and preserves state on SQLite failure and invalid input", async () => {
    const { caller, request, directory } = setup();
    const tab = await caller.workspaces.create({ name: "Safe" });
    const save = {
      id: tab.id,
      name: tab.name,
      state: synthetic("a"),
      expectedRevision: 0,
      approveLiveSnapshot: false,
    };
    const saved = await caller.workspaces.save(save);
    const stale = await request("workspaces.save", save);
    expect(stale.status).toBe(409);
    expect(await stale.text()).toContain("Workspace failed: conflict");
    await expect(
      caller.workspaces.setLayout({
        expectedRevision: 0,
        ids: [tab.id],
        activeId: tab.id,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const db = new DatabaseSync(join(directory, "workspaces.sqlite"));
    try {
      db.exec(
        "CREATE TRIGGER fail_save BEFORE UPDATE ON tabs BEGIN SELECT RAISE(ABORT, 'private-storage-detail'); END;",
      );
      const failure = await request("workspaces.save", {
        ...save,
        expectedRevision: 1,
        name: "Lost",
      });
      expect(failure.status).toBe(500);
      expect(await failure.text()).not.toMatch(
        /private-storage-detail|stack|cause|workspaces.sqlite/,
      );
      db.exec("DROP TRIGGER fail_save");
    } finally {
      db.close();
    }
    for (const invalid of [
      { ...save, expectedRevision: 1, password: "secret" },
      {
        ...save,
        expectedRevision: 1,
        state: { ...emptyState, query: "secret" },
      },
      {
        ...save,
        expectedRevision: 1,
        state: { ...synthetic("a"), sourceMode: "user-snapshot" },
      },
      {
        ...save,
        expectedRevision: 1,
        state: { ...synthetic("a"), pins: ["missing"] },
      },
    ])
      expect((await request("workspaces.save", invalid)).status).toBe(400);
    expect(await caller.workspaces.load({ id: tab.id })).toEqual(saved);
    expect((await caller.workspaces.list()).revision).toBe(1);
  });

  it("fails closed for untrusted access before opening storage", async () => {
    const { request, open, router, handler } = setup();
    const rejectedHeaders: Record<string, string>[] = [
      { origin: "http://attacker.invalid" },
      { origin: "null" },
      { host: "attacker.invalid" },
      { "sec-fetch-site": "cross-site" },
      { forwarded: "for=127.0.0.1" },
      { "x-forwarded-host": "localhost:3000" },
    ];
    for (const headers of rejectedHeaders)
      expect(
        (
          await request(
            "workspaces.create",
            { name: "Blocked" },
            "POST",
            headers,
          )
        ).status,
      ).toBe(403);
    expect(
      (
        await createLocalRequestHandler(router)(
          new Request(`${origin}/api/trpc/workspaces.list`),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          new Request("http://remote.invalid/api/trpc/workspaces.list", {
            headers: { host: "localhost:3000", origin },
          }),
        )
      ).status,
    ).toBe(403);
    await expect(
      router.createCaller({}).workspaces.list(),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(open).not.toHaveBeenCalled();
  });

  it("bounds streamed bytes before parsing and rejects malformed requests without mutation", async () => {
    const { handler, request, open, caller } = setup();
    const tab = await caller.workspaces.create({ name: "Preserved" });
    open.mockClear();
    const headers = {
      host: "localhost:3000",
      origin,
      "content-type": "application/json",
    };
    for (const [body, status] of [
      ["{", 400],
      ["x".repeat(REQUEST_BYTES + 1), 413],
    ] as const) {
      expect(
        (
          await handler(
            new Request(`${origin}/api/trpc/workspaces.create`, {
              method: "POST",
              headers,
              body,
            }),
          )
        ).status,
      ).toBe(status);
    }
    expect(
      (
        await request("workspaces.create", { name: "No" }, "POST", {
          "content-length": String(REQUEST_BYTES + 1),
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await request("workspaces.create", { name: "No" }, "POST", {
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await request("workspaces.create", { name: "No" }, "POST", {
          "content-encoding": "gzip",
        })
      ).status,
    ).toBe(400);
    expect(open).not.toHaveBeenCalled();
    expect(await caller.workspaces.load({ id: tab.id })).toEqual(tab);
  });

  it("does not open storage for existing read validation or unknown procedures", async () => {
    const { request, open } = setup();
    const response = await request(
      "initial",
      { limit: 1, password: "private-value" },
      "GET",
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Read failed: validation");
    expect((await request("private-value", {})).status).toBe(404);
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects accessors and class snapshots without invoking user code", () => {
    const getter = vi.fn(() => emptyState);
    const value = {
      id: "one",
      expectedRevision: 0,
      name: "Name",
      approveLiveSnapshot: true,
    };
    Object.defineProperty(value, "state", { enumerable: true, get: getter });
    expect(() => workspaceInput.save(value)).toThrow(
      "Workspace failed: validation",
    );
    expect(getter).not.toHaveBeenCalled();
    expect(() =>
      workspaceInput.save({
        id: "one",
        expectedRevision: 0,
        name: "Name",
        approveLiveSnapshot: false,
        state: new Date(),
      }),
    ).toThrow();
  });

  it("requires POST origin, permits browser same-origin GET, and rejects mutation GET", async () => {
    const { handler, open } = setup();
    const url = `${origin}/api/trpc/workspaces.create`;
    expect(
      (
        await handler(
          new Request(url, {
            method: "POST",
            headers: {
              host: "localhost:3000",
              "content-type": "application/json",
            },
            body: JSON.stringify({ name: "No" }),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          new Request(
            `${url}?input=${encodeURIComponent(JSON.stringify({ name: "No" }))}`,
            {
              headers: {
                host: "localhost:3000",
                "sec-fetch-site": "same-origin",
              },
            },
          ),
        )
      ).status,
    ).toBe(405);
    expect(open).not.toHaveBeenCalled();
    const response = await handler(
      new Request(`${origin}/api/trpc/workspaces.list`, {
        headers: { host: "localhost:3000", "sec-fetch-site": "same-origin" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
