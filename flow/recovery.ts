import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { orca } from "./orca.ts";
import type { open } from "./state.ts";

type State = ReturnType<typeof open>;
type Row = ReturnType<State["jobs"]>[number];
const root = "C:/Users/kchoj/orca/workspaces/bn4j/";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", timeout: 5000 }).trim();
export function reportEvidence(tree: string, path: string) {
  // A worker supplies data, never commands or permission to read arbitrary files.
  if (!/^bn4j-\d+-\d+$/.test(tree)) return;
  const common = realpathSync.native(
    git(".", "rev-parse", "--path-format=absolute", "--git-common-dir"),
  );
  const local = relative(common, resolve(path));
  if (
    !local ||
    isAbsolute(local) ||
    local.split(sep).includes("..") ||
    local.includes(":") ||
    !local.endsWith(".md")
  )
    return;
  const file = resolve(common, local);
  if (realpathSync.native(file) !== file) return;
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size || stat.size > 2_000_000) return;
  const report = readFileSync(file, "utf8");
  if (!report.trim()) return;
  const cwd = root + tree;
  if (
    realpathSync.native(
      git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    ) !== common ||
    git(cwd, "rev-parse", "--show-toplevel") !== cwd ||
    git(cwd, "status", "--porcelain", "--untracked-files=normal")
  )
    return;
  return {
    head: git(cwd, "rev-parse", "HEAD"),
    report: local,
    digest: createHash("sha256").update(report).digest("hex"),
  };
}

// Treat a successful dispatch as evidence of worker exit only. QA may have found a blocker.
export function completion(j: Row, inspect = reportEvidence) {
  const id = String(j.dispatch),
    tree = String(j.tree);
  const r = orca("orchestration", "worker-show", "--dispatch", id, "--full");
  const { dispatch: d, worker: w, projection: p, observation: o } = r;
  const launch = w?.startOptions?.launch?.effective;
  if (
    !d?.runId ||
    !d.taskId ||
    !d.assigneeHandle ||
    d.id !== id ||
    d.hostScope?.kind !== "local" ||
    d.status !== "completed" ||
    d.failureCount !== 0 ||
    r.handedOnTo ||
    w?.dispatchId !== id ||
    w.state !== "succeeded" ||
    w.stage !== "settled" ||
    w.worktreeId?.split("::")[1] !== root + tree ||
    launch?.agent !== "codex" ||
    launch.model !== j.model ||
    launch.effort !== j.effort ||
    o?.status !== "exited" ||
    o.exactWorker !== true ||
    p?.evidence?.durable !== true ||
    p.resource?.ownerDispatchId !== id ||
    p.resource.terminalState !== "released"
  )
    return;
  const { messages } = orca(
    "orchestration",
    "inbox",
    "--run",
    d.runId,
    "--limit",
    "50",
    "--full",
  );
  for (const m of messages) {
    if (
      m.type !== "worker_done" ||
      !m.id ||
      m.from_handle !== d.assigneeHandle ||
      m.run_id !== d.runId ||
      m.to_handle !== `run:${d.runId}` ||
      !m.body?.trim()
    )
      continue;
    const data = JSON.parse(m.payload);
    if (data.dispatchId !== id || data.taskId !== d.taskId) continue;
    if (data.outcome !== "succeeded" || typeof data.reportPath !== "string")
      return;
    const evidence = inspect(tree, data.reportPath);
    if (evidence) return { message: m.id, task: d.taskId, ...evidence };
  }
}

export function current(s: State, token: string) {
  const watch = s.db.prepare("SELECT * FROM watch").get();
  const machine = s.db.prepare("SELECT reading FROM machine").get();
  return (
    !!token &&
    watch?.token === token &&
    s.control().mode === "running" &&
    !watch.error &&
    Number(watch.remaining) > 2 &&
    !watch.reset &&
    Date.now() - Number(watch.observed) <= 900000 &&
    !!machine &&
    JSON.parse(String(machine.reading)).held === false
  );
}

export function recover(s: State, token: string, inspect = reportEvidence) {
  if (!current(s, token) || s.jobs().some((j) => !j.dispatch)) return;
  for (const j of s.jobs()) {
    if (!current(s, token)) return;
    let proof: ReturnType<typeof completion>;
    try {
      proof = completion(j, inspect);
    } catch {
      // A failed inspection cannot establish completion. Preserve the slot for the PM.
      continue;
    }
    if (!proof) continue;
    const evidence = JSON.stringify(proof);
    s.transaction(() => {
      if (!current(s, token)) return;
      const found = s
        .jobs()
        .find(
          (row) =>
            row.dispatch === j.dispatch &&
            row.tree === j.tree &&
            row.updated === j.updated &&
            row.issue === j.issue,
        );
      if (
        !found ||
        s.db
          .prepare("SELECT 1 FROM history WHERE event=?")
          .get(`stop ${j.dispatch}`)
      )
        return;
      const now = Date.now();
      s.db
        .prepare("INSERT INTO handoffs VALUES(?,?,?)")
        .run(j.dispatch, now, evidence);
      s.db
        .prepare("INSERT INTO history VALUES(?,?,?)")
        .run(now, j.issue, `released ${j.dispatch}`);
    });
  }
}
