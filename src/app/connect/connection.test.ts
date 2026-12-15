import { describe, expect, it, vi } from "vitest";
import {
  changeScheme,
  createConnection,
  parseEndpoint,
  schemes,
} from "./connection";

function deferred() {
  let resolve: (value: unknown) => void = () => {};
  let reject: (value: unknown) => void = () => {};
  const promise = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
describe("endpoint boundary", () => {
  it.each(schemes)("replaces padded mixed-case URLs with %s", (scheme) => {
    const changed = changeScheme(" \tNEO4J+S://graph.example:7777 \n", scheme);
    expect(changed).toBe(`${scheme}://graph.example:7777`);
    expect(parseEndpoint(changed)).toBe(changed);
    expect(
      parseEndpoint(
        changeScheme(" bolt://user:synthetic@graph.example ", scheme),
      ),
    ).toBeNull();
  });
  it.each(schemes)("preserves %s and explicit ports", (scheme) => {
    expect(parseEndpoint(` ${scheme}://graph.example:7687/ `)).toBe(
      `${scheme}://graph.example:7687`,
    );
    expect(parseEndpoint(`${scheme}://localhost:80`)).toBe(
      `${scheme}://localhost:80`,
    );
    expect(parseEndpoint(`${scheme}://[::1]:7687`)).toBe(
      `${scheme}://[::1]:7687`,
    );
  });
  it.each([
    "",
    "graph.example",
    "http://graph.example",
    "bolt://",
    "bolt://user:synthetic@graph.example",
    "bolt://user@graph.example",
    "bolt://graph.example:0",
    "bolt://graph.example:65536",
    "bolt://graph.example:",
    "bolt://graph.example:abc",
    "bolt://graph.example/path",
    "bolt://graph.example?password=synthetic",
    "bolt://graph.example#fragment",
    "bolt://graph.example\\other",
    "bolt://graph .example",
    "bolt://%40graph.example",
    "neo4j://bolt://graph.example",
    "bolt://graph.example\n:7687",
    null,
    42,
  ])("rejects malformed input %#", (value) => {
    expect(parseEndpoint(value)).toBeNull();
  });
  it("replaces rather than duplicates schemes", () => {
    expect(changeScheme("neo4j+s://graph.example:7777", "bolt+ssc")).toBe(
      "bolt+ssc://graph.example:7777",
    );
    expect(changeScheme("graph.example:7777", "neo4j+s")).toBe(
      "neo4j+s://graph.example:7777",
    );
    expect(changeScheme("https://graph.example", "bolt")).toBe(
      "bolt://graph.example",
    );
  });
});
describe("injected connection lifecycle", () => {
  it("reads host status once", async () => {
    let reads = 0;
    const result = {
      get status() {
        return ++reads <= 2 ? "authentication" : "connected";
      },
    };
    const connect = vi
      .fn()
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce({ status: "connected" });
    const controller = createConnection(connect);
    await controller.submit("bolt://graph.example", "demo", "synthetic-only");
    expect(controller.getState().status).toBe("failed");
    expect(controller.getState().message).toBe(
      "Sign-in failed. Check your username and enter your password again.",
    );
    expect(controller.getState().focus).toBe("password");
    expect(reads).toBe(1);
    expect(JSON.stringify(controller.getState())).not.toContain(
      "synthetic-only",
    );
    await controller.submit("bolt://graph.example", "demo", "synthetic-only");
    expect(connect).toHaveBeenCalledTimes(2);
    expect(controller.getState().status).toBe("connected");
    expect(controller.getState().focus).toBe("connect");
    expect(reads).toBe(1);
  });
  it("contains resolved decoding exceptions and malformed values, then permits another submit", async () => {
    const marker = "synthetic-secret-decoding-only";
    const hostile = {
      get status(): string {
        throw Error(marker);
      },
    };
    for (const result of [hostile, null, undefined, 42, { status: marker }]) {
      const connect = vi
        .fn()
        .mockResolvedValueOnce(result)
        .mockResolvedValueOnce({ status: "connected" });
      const controller = createConnection(connect);
      const completed = await controller
        .submit("bolt://graph.example", "demo", marker)
        .then(
          () => true,
          () => false,
        );
      expect(completed).toBe(true);
      expect(controller.getState().status).toBe("failed");
      expect(controller.getState().focus).toBe("password");
      expect(controller.getState().message).toContain("Check the URL");
      expect(JSON.stringify(controller.getState())).not.toContain(marker);
      await controller.submit("bolt://graph.example", "demo", marker);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(controller.getState().status).toBe("connected");
    }
  });
  it("ignores stale decoding exceptions after cancellation while a newer request is pending", async () => {
    const old = deferred();
    const newer = deferred();
    const connect = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(newer.promise);
    const controller = createConnection(connect);
    const first = controller
      .submit("bolt://old.example", "demo", "synthetic-only")
      .then(
        () => true,
        () => false,
      );
    controller.cancel();
    const second = controller.submit(
      "bolt://new.example",
      "demo",
      "synthetic-only",
    );
    const pending = controller.getState();
    old.resolve({
      get status() {
        throw Error("synthetic-secret-decoding-only");
      },
    });
    expect(await first).toBe(true);
    expect(controller.getState()).toBe(pending);
    newer.resolve({ status: "connected" });
    await second;
    expect(controller.getState().status).toBe("connected");
  });
  it("never invokes the boundary for invalid fields or echoes input", async () => {
    const connect = vi.fn();
    const controller = createConnection(connect);
    await controller.submit(
      "bolt://user:synthetic@graph.example",
      "demo",
      "synthetic-only",
    );
    expect(controller.getState().focus).toBe("endpoint");
    expect(JSON.stringify(controller.getState())).not.toContain("synthetic");
    await controller.submit("bolt://graph.example", "", "synthetic-only");
    expect(controller.getState().focus).toBe("username");
    await controller.submit("bolt://graph.example", "demo", "");
    expect(controller.getState().focus).toBe("password");
    expect(connect).not.toHaveBeenCalled();
  });
  it("submits once synchronously, announces pending, and publishes safe success", async () => {
    const task = deferred();
    const connect = vi.fn(() => task.promise);
    const controller = createConnection(connect);
    const changed = vi.fn();
    const unsubscribe = controller.subscribe(changed);
    const first = controller.submit(
      "neo4j+s://graph.example:7777",
      " demo ",
      "synthetic-only",
    );
    const second = controller.submit(
      "bolt://other.example",
      "demo",
      "synthetic-only",
    );
    expect(controller.getState().status).toBe("pending");
    await second;
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0]).toBeDefined();
    task.resolve({ status: "connected" });
    await first;
    expect(controller.getState().status).toBe("connected");
    expect(JSON.stringify(controller.getState())).not.toContain(
      "synthetic-only",
    );
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
  it.each(["connected", "authentication"])(
    "ignores late %s after cancellation and a newer request",
    async (status) => {
      const old = deferred();
      const newer = deferred();
      const signals: AbortSignal[] = [];
      const controller = createConnection((_request, signal) => {
        signals.push(signal);
        return signals.length === 1 ? old.promise : newer.promise;
      });
      const first = controller.submit(
        "bolt://old.example",
        "demo",
        "synthetic-only",
      );
      controller.cancel();
      expect(signals[0].aborted).toBe(true);
      expect(controller.getState().status).toBe("cancelled");
      const second = controller.submit(
        "bolt://new.example",
        "demo",
        "synthetic-only",
      );
      newer.resolve({ status: "connected" });
      await second;
      const state = controller.getState();
      old.resolve({ status });
      await first;
      expect(controller.getState()).toBe(state);
    },
  );
  it("sanitizes thrown, rejected and malformed responses without reading raw errors", async () => {
    const hostile = {
      get message() {
        throw Error("must not read");
      },
    };
    for (const connect of [
      () => {
        throw hostile;
      },
      () => Promise.reject(hostile),
      async () => ({ password: "synthetic-only" }),
    ]) {
      const controller = createConnection(connect);
      await controller.submit("bolt://graph.example", "demo", "synthetic-only");
      expect(controller.getState().status).toBe("failed");
      expect(controller.getState().focus).toBe("password");
      expect(controller.getState().message).toContain("Check the URL");
      expect(JSON.stringify(controller.getState())).not.toContain(
        "synthetic-only",
      );
    }
  });
  it("gives actionable authentication recovery and ignores rejection after disposal", async () => {
    const controller = createConnection(async () => ({
      status: "authentication",
    }));
    await controller.submit("bolt://graph.example", "demo", "synthetic-only");
    expect(controller.getState().message).toContain("Check your username");
    const task = deferred();
    const disposed = createConnection(() => task.promise);
    const first = disposed.submit(
      "bolt://graph.example",
      "demo",
      "synthetic-only",
    );
    disposed.cancel(false);
    const state = disposed.getState();
    task.reject(Error("synthetic raw driver error"));
    await first;
    expect(disposed.getState()).toBe(state);
  });
});
