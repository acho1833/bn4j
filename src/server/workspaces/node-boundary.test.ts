import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { createAppRouter } from "../router";
import type { WorkspaceStore } from ".";
import { withLocalRequest } from "./node-boundary";
import { createLocalRequestHandler } from "./transport";

const require = createRequire(import.meta.url);
const BaseServer = require("next/dist/server/base-server.js").default;
const {
  NodeNextRequest,
  NodeNextResponse,
} = require("next/dist/server/base-http/node.js");
const {
  NextRequestAdapter,
} = require("next/dist/server/web/spec-extension/adapters/next-request.js");
const { addRequestMeta } = require("next/dist/server/request-meta.js");
const origin = "http://localhost:3000";
const path = "/api/trpc/workspaces.list";
const catalog = {
  revision: 7,
  activeId: "qa99",
  tabs: [{ id: "qa99", name: "Synthetic QA 99", revision: 2 }],
};

function incoming(headers: Record<string, string> = {}, peer = "127.0.0.1") {
  const all = {
    host: "localhost:3000",
    "sec-fetch-site": "same-origin",
    ...headers,
  };
  return {
    method: "GET",
    url: path,
    headers: all,
    rawHeaders: Object.entries(all).flat(),
    socket: { remoteAddress: peer, encrypted: false },
  } as unknown as IncomingMessage;
}

async function normalize(
  raw: IncomingMessage,
  localOrigin = origin,
): Promise<Request> {
  const request = new NodeNextRequest(raw);
  const response = new NodeNextResponse({ setHeader() {}, headersSent: false });
  const boundary = {
    hostname: new URL(localOrigin).hostname,
    port: Number(new URL(localOrigin).port),
    attachRequestMeta(req: unknown) {
      addRequestMeta(req, "initURL", localOrigin + path);
    },
    async handleRSCRequest() {
      return true;
    },
  };
  await BaseServer.prototype.handleRequestImpl.call(
    boundary,
    request,
    response,
  );
  return NextRequestAdapter.fromNodeNextRequest(
    request,
    new AbortController().signal,
  );
}

function fixture() {
  const calls: string[] = [];
  const open = () => {
    calls.push("open");
    return Effect.succeed({
      list: () => {
        calls.push("list");
        return Effect.succeed(catalog);
      },
      close: () => {
        calls.push("close");
        return Effect.void;
      },
    } as unknown as WorkspaceStore);
  };
  const router = createAppRouter(undefined, open);
  return { calls, router, handler: createLocalRequestHandler(router, origin) };
}

it("acceptance: original Node proof survives real pinned Next normalization and adapter", async () => {
  for (const headers of [{}, { origin }] as Record<string, string>[]) {
    const { handler, calls } = fixture();
    const raw = incoming(headers);
    const response = await withLocalRequest(raw, origin, async () =>
      handler(await normalize(raw)),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: { data: catalog } });
    expect(calls).toEqual(["open", "list", "close"]);
  }
});

it("accepts only pinned Next loopback URL normalization with exact original origin and Host", async () => {
  const ipOrigin = "http://127.0.0.1:3000";
  const { router, calls } = fixture();
  const handler = createLocalRequestHandler(router, ipOrigin);
  const raw = incoming({ host: "127.0.0.1:3000", origin: ipOrigin });
  await withLocalRequest(raw, ipOrigin, async () => {
    const adapted = await normalize(raw, ipOrigin);
    expect(adapted.url).toBe(origin + path);
    const response = await handler(adapted);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: { data: catalog } });
    for (const url of [
      "http://localhost:3001",
      "https://localhost:3000",
      "http://remote.invalid:3000",
    ])
      expect(
        (await handler(new Request(url + path, { headers: adapted.headers })))
          .status,
      ).toBe(403);
    const changed = new Request(adapted.url, { headers: adapted.headers });
    changed.headers.set("host", "localhost:3000");
    expect((await handler(changed)).status).toBe(403);
  });
  const mismatch = incoming({ host: "localhost:3000", origin: ipOrigin });
  expect(
    (
      await withLocalRequest(mismatch, ipOrigin, async () =>
        handler(await normalize(mismatch, ipOrigin)),
      )
    ).status,
  ).toBe(403);
  expect(calls).toEqual(["open", "list", "close"]);
});

it("denies absent proof and original proxy, remote, duplicate, inconsistent and ambiguous inputs", async () => {
  const { handler, calls, router } = fixture();
  expect((await handler(await normalize(incoming()))).status).toBe(403);
  const cases = [
    incoming({
      "x-forwarded-host": "localhost:3000",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "http",
      "x-forwarded-for": "127.0.0.1",
    }),
    incoming({ "x-forwarded-for": "127.0.0.1" }),
    incoming({ "x-forwarded-host": "localhost:3000" }),
    incoming({ forwarded: "for=127.0.0.1" }),
    incoming({ "x-real-ip": "127.0.0.1" }),
    incoming({}, "192.0.2.123"),
    incoming({ origin: "http://evil.invalid" }),
    incoming({ "sec-fetch-site": "cross-site" }),
    incoming({ host: "remote.invalid" }),
  ];
  const duplicate = incoming();
  duplicate.rawHeaders.push("Host", "localhost:3000");
  cases.push(duplicate);
  const inconsistent = incoming();
  inconsistent.rawHeaders[1] = "remote.invalid";
  cases.push(inconsistent);
  const absolute = incoming();
  absolute.url = origin + path;
  expect(
    (
      await withLocalRequest(absolute, origin, () =>
        handler(
          new Request(origin + path, {
            headers: absolute.headers as Record<string, string>,
          }),
        ),
      )
    ).status,
  ).toBe(403);
  const encrypted = incoming();
  Object.assign(encrypted.socket, { encrypted: true });
  cases.push(encrypted);
  for (const raw of cases) {
    const response = await withLocalRequest(raw, origin, async () =>
      handler(await normalize(raw)),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Request failed");
  }
  const raw = incoming();
  await withLocalRequest(raw, origin, async () => {
    const request = await normalize(raw);
    expect((await createLocalRequestHandler(router)(request)).status).toBe(403);
    const altered = new Request(request.url, { headers: request.headers });
    altered.headers.set("x-forwarded-for", "192.0.2.123");
    expect((await handler(altered)).status).toBe(403);
    expect(
      (
        await handler(
          new Request(`${origin}${path}?batch=1`, { headers: request.headers }),
        )
      ).status,
    ).toBe(403);
  });
  expect(calls).toEqual([]);
});

it("keeps concurrent proof request scoped and clears it after dispatch", async () => {
  const { handler, calls } = fixture();
  const good = incoming();
  const bad = incoming({}, "192.0.2.1");
  const results = await Promise.all(
    [good, bad].map((raw) =>
      withLocalRequest(raw, origin, async () => {
        await Promise.resolve();
        return (await handler(await normalize(raw))).status;
      }),
    ),
  );
  expect(results).toEqual([200, 403]);
  expect((await handler(await normalize(incoming()))).status).toBe(403);
  expect(calls).toEqual(["open", "list", "close"]);
});
