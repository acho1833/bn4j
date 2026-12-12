import { afterEach, expect, it, vi } from "vitest";
import { orca, usage } from "./orca.ts";
import { recover } from "./recovery.ts";
import { resources } from "./resources.ts";
import { open, sol } from "./state.ts";
import { monitor } from "./watch.ts";

vi.mock("node:timers/promises", () => ({
  setTimeout: async () => {
    throw Error("end of tick");
  },
}));
vi.mock("./orca.ts", () => ({ orca: vi.fn(), usage: vi.fn() }));
vi.mock("./resources.ts", () => ({ resources: vi.fn() }));
const states: ReturnType<typeof open>[] = [];
afterEach(() => {
  for (const s of states.splice(0)) s.db.close();
  vi.resetAllMocks();
});
function setup() {
  const s = open(":memory:");
  states.push(s);
  s.change("start", "pm");
  s.db.exec("UPDATE watch SET token='one'");
  vi.mocked(usage).mockReturnValue({
    remaining: 65,
    reset: 0,
    observed: Date.now(),
  });
  vi.mocked(resources).mockResolvedValue({
    held: false,
    cpu: 20,
    memory: 50,
    at: Date.now(),
  });
  s.db.prepare("UPDATE watch SET remaining=65,observed=?").run(Date.now());
  s.db
    .prepare("INSERT INTO machine VALUES(1,?)")
    .run(JSON.stringify({ held: false }));
  const job = {
    issue: 88,
    role: "dev",
    size: "XS",
    model: sol,
    effort: "medium",
    objective: "fix",
    criteria: "green",
    scope: "x",
    context: "x",
    verify: "tests",
  } as const;
  const tree = s.reserve(job, "pm");
  s.db.exec("UPDATE jobs SET dispatch='ctx_1',updated=0");
  const tick = async () => {
    await expect(monitor(s, "one", () => {})).rejects.toThrow("end of tick");
  };
  return { s, tree, job, tick };
}
it("keeps monitoring after a rejected reminder, with one durable diagnostic", async () => {
  const { s, tick } = setup();
  vi.mocked(orca).mockImplementation(() => {
    throw Error("You are already in that chat; nothing was sent.");
  });
  await tick();
  expect(s.control().mode).toBe("running");
  await tick();
  expect(
    s.db
      .prepare("SELECT count(*) n FROM history WHERE event LIKE 'notice %'")
      .get()?.n,
  ).toBe(1);
});
it("frees a verified worker slot on the next recovery check even without a PM wake", async () => {
  const { s, job, tree } = setup();
  const result = completion(tree);
  vi.mocked(orca).mockImplementation((_, cmd) =>
    cmd === "worker-show" ? result.detail : { messages: [result.message] },
  );
  recover(s, "one", proof);
  recover(s, "one", proof);
  expect(s.jobs()).toHaveLength(0);
  expect(s.pending()).toHaveLength(1);
  expect(() => s.reserve({ ...job, issue: 88 }, "pm")).toThrow("Duplicate");
  expect(() => s.checkpoint(88, tree, "late")).toThrow();
  for (const issue of [89, 90]) s.reserve({ ...job, issue }, "pm");
  expect(() => s.reserve({ ...job, issue: 91 }, "pm")).toThrow("capacity");
});
function completion(tree: string) {
  const dispatch = {
    id: "ctx_1",
    runId: "run_1",
    taskId: "task_1",
    assigneeHandle: "worker",
    status: "completed",
    hostScope: { kind: "local" },
    failureCount: 0,
  };
  const worker = {
    startOptions: {
      launch: { effective: { agent: "codex", model: sol, effort: "medium" } },
    },
    dispatchId: dispatch.id,
    worktreeId: `repo::C:/Users/kchoj/orca/workspaces/bn4j/${tree}`,
    state: "succeeded",
    stage: "settled",
  };
  const observation = { status: "exited", exactWorker: true };
  const projection = {
    evidence: { durable: true },
    resource: { ownerDispatchId: dispatch.id, terminalState: "released" },
  };
  const payload = {
    taskId: dispatch.taskId,
    dispatchId: dispatch.id,
    outcome: "succeeded",
    reportPath: "fixture.md",
  };
  const message = {
    id: "msg_1",
    type: "worker_done",
    from_handle: "worker",
    to_handle: "run:run_1",
    run_id: "run_1",
    payload: JSON.stringify(payload),
    body: "Focused tests passed.",
  };
  return {
    detail: { dispatch, worker, observation, projection },
    message,
    payload,
  };
}

const proof = () => ({
  report: "fixture.md",
  head: "test",
  digest: "verified",
});
it.each([
  "mismatched tree",
  "wrong dispatch",
  "unknown exit",
  "failure",
  "missing receipt",
  "missing report",
  "wrong sender",
  "wrong model",
  "stale token",
  "hold",
  "quota",
  "manual pause",
  "manual stop",
  "stop requested",
  "changed checkpoint",
  "lookup error",
])("retains work on %s", (reason) => {
  const { s, tree } = setup();
  const { detail, message } = completion(tree);
  if (reason === "mismatched tree") detail.worker.worktreeId += "0";
  if (reason === "wrong dispatch") detail.dispatch.id = "ctx_2";
  if (reason === "unknown exit") detail.observation.exactWorker = false;
  if (reason === "failure")
    message.payload = message.payload.replace("succeeded", "failed");
  if (reason === "wrong sender") message.from_handle = "other";
  if (reason === "wrong model")
    detail.worker.startOptions.launch.effective.model = "other";
  if (reason === "stop requested")
    s.db.prepare("INSERT INTO history VALUES(1,88,?)").run("stop ctx_1");
  if (reason === "quota") s.change("quota");
  if (reason === "hold")
    s.db
      .prepare("UPDATE machine SET reading=?")
      .run(JSON.stringify({ held: true }));
  vi.mocked(orca).mockImplementation((_, cmd) => {
    if (reason === "lookup error") throw Error("unavailable");
    if (cmd === "worker-show") return detail;
    if (reason === "manual pause") s.change("pause");
    if (reason === "manual stop") s.change("stop");
    if (reason === "changed checkpoint") s.checkpoint(88, tree, "changed");
    return { messages: reason === "missing receipt" ? [] : [message] };
  });
  recover(
    s,
    reason === "stale token" ? "old" : "one",
    reason === "missing report" ? () => undefined : proof,
  );
  expect(s.jobs()).toHaveLength(1);
  expect(s.pending()).toHaveLength(0);
});
it("records a recovered capacity notice once on the local Home item", async () => {
  const { s, tick } = setup();
  s.db.exec("DELETE FROM jobs");
  vi.mocked(resources).mockResolvedValueOnce({
    held: true,
    cpu: 92,
    memory: 50,
    at: Date.now(),
  });
  vi.mocked(orca).mockReturnValue({
    items: [{ number: 10, chat: { id: "pm", kind: "home" } }],
  });
  await tick();
  await tick();
  await tick();
  expect(
    vi.mocked(orca).mock.calls.filter((a) => a[2] === "comment"),
  ).toHaveLength(1);
  expect(
    s.db
      .prepare("SELECT event FROM history WHERE event LIKE 'notice posted %'")
      .get(),
  ).toBeDefined();
});
it("preserves a pause concurrent with notification delivery", async () => {
  const { s } = setup();
  vi.mocked(orca).mockImplementation(() => {
    s.change("pause");
    return { items: [] };
  });
  await monitor(s, "one", () => {});
  expect(s.control().mode).toBe("paused");
  expect(orca).toHaveBeenCalledTimes(1);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("survives a restart and overlapping recovery checks without double release", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow43-"));
  const path = join(dir, "flow.sqlite");
  const a = open(path),
    b = open(path);
  try {
    const { job } = setup();
    a.change("start", "pm");
    const tree = a.reserve(job, "pm");
    a.db.exec("UPDATE jobs SET dispatch='ctx_1'");
    a.db
      .prepare("UPDATE watch SET token='one',remaining=80,observed=?")
      .run(Date.now());
    a.db
      .prepare("INSERT INTO machine VALUES(1,?)")
      .run(JSON.stringify({ held: false }));
    const result = completion(tree);
    vi.mocked(orca).mockImplementation((_, cmd) =>
      cmd === "worker-show"
        ? result.detail
        : { messages: [result.message, result.message] },
    );
    recover(a, "one", () => {
      recover(b, "one", proof);
      return proof();
    });
    const after = open(path);
    try {
      expect(after.pending()).toHaveLength(1);
      expect(after.jobs()).toHaveLength(0);
      expect(
        after.db
          .prepare("SELECT event FROM history WHERE event LIKE 'released %'")
          .all(),
      ).toHaveLength(1);
    } finally {
      after.db.close();
    }
  } finally {
    a.db.close();
    b.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it("does not clear a shutdown failure or a quota hold", async () => {
  const { s } = setup();
  vi.mocked(usage).mockReturnValue({
    remaining: 2,
    reset: Date.now() + 5000,
    observed: Date.now(),
  });
  await expect(
    monitor(s, "one", () => {
      throw Error("Shutdown not proven");
    }),
  ).rejects.toThrow("end of tick");
  expect(s.control().mode).toBe("paused");
  recover(s, "one", proof);
  expect(s.jobs()).toHaveLength(1);
});
