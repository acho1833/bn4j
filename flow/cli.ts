import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claim, github } from "./issues.ts";
import { launchArgs, manager, orca, preflight, usage } from "./orca.ts";
import { current, recover } from "./recovery.ts";
import { type Job, open, sol, targets, validate } from "./state.ts";
import {
  applyReading,
  arm,
  machine,
  measure,
  monitor,
  snapshot,
} from "./watch.ts";

const [action = "status", arg = "", owner = "", ...rest] =
  process.argv.slice(2);
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();
const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
const state = open(join(common, "bn4j.sqlite"));
const caller = process.env.ORCA_AGENT_SESSION_ID ?? "";
const print = (v: unknown) => console.log(JSON.stringify(v, null, 2));
function status() {
  const w = snapshot(state);
  return {
    ...state.control(),
    resources: machine(state),
    remaining: w.remaining,
    resetAt: w.reset ? new Date(Number(w.reset)).toISOString() : null,
    usageError: w.error,
    pendingReview: state
      .pending()
      .map(({ issue, tree, dispatch, released, evidence }) => ({
        issue,
        tree,
        dispatch,
        released,
        proof: JSON.parse(String(evidence)),
      })),
    monitorNotice: state.db
      .prepare(
        "SELECT at,event FROM history WHERE event LIKE 'notice %' ORDER BY rowid DESC LIMIT 1",
      )
      .get(),
    jobs: state.jobs().map((j) => ({
      ...j,
      reassess:
        Date.now() - Number(j.updated) >=
        targets[(JSON.parse(String(j.spec)) as Job).size][1] * 60000,
    })),
  };
}
function requireManager() {
  if (!caller || state.control().manager !== caller)
    throw Error("Not bound PM");
}
function stopAll() {
  let unresolved = false;
  for (const j of state.jobs()) {
    if (!j.dispatch) {
      console.error("Unresolved launch", j.tree);
      unresolved = true;
      continue;
    }
    const id = String(j.dispatch);
    const prev = state.db
      .prepare("SELECT 1 FROM history WHERE event=?")
      .get(`stop ${id}`);
    try {
      if (!prev) {
        state.db
          .prepare("INSERT INTO history VALUES(?,?,?)")
          .run(Date.now(), j.issue, `stop ${id}`);
        print(orca("orchestration", "worker-stop", "--dispatch", id, "--full"));
      }
    } catch (e) {
      console.error(e);
      unresolved = true;
    }
    try {
      const result = orca(
        "orchestration",
        "worker-show",
        "--dispatch",
        id,
        "--full",
      );
      print(result);
      if (
        result.observation?.status !== "exited" ||
        !result.observation?.exactWorker
      )
        unresolved = true;
    } catch (e) {
      console.error(e);
      unresolved = true;
    }
  }
  if (unresolved)
    throw Error("Shutdown not proven. Inspect Orca before recovery.");
}
async function dispatch(j: Job) {
  requireManager();
  validate(j);
  if (j.model !== sol) throw Error("The PM occupies the single Astra slot");
  if (state.control().mode !== "running") throw Error("Dispatch locked");
  if ((await measure(state)).held)
    throw Error("CPU or memory pressure. Wait for automatic recovery.");

  const tree = state.reserve(j, caller);
  const args = launchArgs(j, tree);
  try {
    try {
      if (state.control().mode !== "running")
        throw Error("Cancelled before claim");
      preflight(j.model, j.effort);
      if (state.control().mode !== "running" || (await measure(state)).held)
        throw Error("Held before worker start");
      claim(j, tree);
      if (state.control().mode !== "running")
        throw Error("Cancelled before worker start");
    } catch (error) {
      state.db
        .prepare("DELETE FROM jobs WHERE tree=? AND dispatch IS NULL")
        .run(tree);
      throw Error(
        `No launch. Reconcile issue labels before retry: ${String(error)}`,
      );
    }
    const r = orca(...args);
    print(r);
    const id = r.dispatch?.id ?? r.dispatchId;
    if (typeof id !== "string" || !id) throw Error("Missing dispatch ID");
    state.db
      .prepare("UPDATE jobs SET dispatch=?,checkpoint=? WHERE tree=?")
      .run(id, "receipt received", tree);
    if (["stopped", "quota"].includes(state.control().mode)) {
      stopAll();
      return;
    }
    const effective = r.launch?.effective;
    if (
      effective?.agent !== "codex" ||
      effective.model !== j.model ||
      effective.effort !== j.effort
    ) {
      state.change("pause");
      stopAll();
      throw Error("Unverified model receipt. Inspect before resuming.");
    }
    if (r.uncertain || r.state === "outcome_unknown")
      throw Error(`Uncertain launch. Inspect ${id} before continuing.`);
  } catch (e) {
    if (
      state.control().mode === "running" &&
      !String(e).includes("Held before worker start")
    ) {
      if (String(e).includes("Usage limit until")) {
        const token = String(snapshot(state).token);
        if (applyReading(state, usage(), token) === "hold") stopAll();
      } else state.change("pause");
    }
    throw e;
  }
}
try {
  switch (action) {
    case "resources":
      await measure(state);
      break;
    case "doctor": {
      await measure(state);
      const checks: Record<string, () => unknown> = {
        node: () => process.versions.node.startsWith("24."),
        git: () =>
          git("remote", "get-url", "origin") ===
          "https://github.com/acho1833/bn4j.git",
        skills: () =>
          [
            "pm",
            "dev",
            "qa",
            "debug",
            "expert",
            "caveman",
            "caveman-review",
            "verify-and-stop",
          ].every((s) => existsSync(`.agents/skills/bn4j-${s}/SKILL.md`)),
        tools: () => existsSync("node_modules/vitest/package.json"),
        orca: () => {
          preflight(sol, "medium");
          return true;
        },
        manager,
        docker: () =>
          execFileSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
            encoding: "utf8",
            timeout: 15000,
            stdio: ["ignore", "pipe", "pipe"],
          }).trim(),
      };
      for (const [k, test] of Object.entries(checks)) {
        try {
          const v = test();
          if (!v) throw Error("Unavailable");
          console.log(k, v);
        } catch (e) {
          console.error(k, String(e));
          process.exitCode = 1;
        }
      }
      break;
    }
    case "watch":
      await monitor(state, arg, stopAll);
      break;
    case "start":
      if (!caller || caller !== manager())
        throw Error("Start inside the authorized BN4J PM Bot home chat");
      preflight("gpt-6.3-astra", "high");
      state.change(action, caller);
      arm(state);
      break;
    case "stop":
      state.change("stop");
      if (arg === "--now") stopAll();
      break;
    case "resume":
      if (manager() !== state.control().manager)
        throw Error("PM session changed. Reconcile first.");
      preflight("gpt-6.3-astra", "high");
      state.change(action);
      arm(state);
      break;
    case "pause":
    case "quota":
      state.change(action);
      break;
    case "dispatch":
      await dispatch(JSON.parse(readFileSync(arg, "utf8")));
      break;
    case "checkpoint":
      state.checkpoint(Number(arg), owner, rest.join(" "));
      break;
    case "reconcile": {
      requireManager();
      const job = state.jobs().find((row) => row.tree === arg && !row.dispatch);
      if (!job || !owner)
        throw Error("Need the uncertain tree and its confirmed dispatch");
      const r = orca(
        "orchestration",
        "worker-show",
        "--dispatch",
        owner,
        "--full",
      );
      if (
        r.dispatch?.id !== owner ||
        !r.worker?.worktreeId?.endsWith(`/${arg}`)
      )
        throw Error("Worktree mismatch");
      state.db
        .prepare("UPDATE jobs SET dispatch=? WHERE tree=? AND dispatch IS NULL")
        .run(owner, arg);
      break;
    }
    case "inspect":
      print(orca("orchestration", "worker-show", "--dispatch", arg, "--full"));
      break;
    case "backlog":
      console.log(
        github("list", "--state", "open", "--json", "number,title,labels"),
      );
      break;
    case "recovery-check": {
      // Local Orca precheck. Never launch, change control state, or update GitHub here.
      const token = String(snapshot(state).token);
      if (
        state.control().mode !== "running" ||
        state.control().manager !== arg ||
        manager() !== arg ||
        state.jobs().some((j) => !j.dispatch) ||
        (await measure(state)).held ||
        usage().reset ||
        !current(state, token)
      ) {
        process.exitCode = 1;
        break;
      }
      recover(state, token);
      const s = status();
      if (
        !current(state, token) ||
        state.jobs().some((j) => !j.dispatch) ||
        !(
          s.pendingReview.length ||
          s.jobs.some((j) => j.reassess) ||
          state.jobs().filter((j) => j.role === "dev").length < 2 ||
          (s.monitorNotice && Date.now() - Number(s.monitorNotice.at) < 900000)
        )
      ) {
        process.exitCode = 1;
        break;
      }
      print("Check local BN4J handoffs and available capacity");
      break;
    }
    case "settle": {
      requireManager();
      const j = [...state.jobs(), ...state.pending()].find(
        (j) => j.dispatch === arg,
      );
      if (!j || !owner) throw Error("Provide dispatch and completion evidence");
      const r = orca(
        "orchestration",
        "worker-show",
        "--dispatch",
        arg,
        "--full",
      );
      if (
        !r.workerDone &&
        r.observation?.status !== "exited" &&
        !["completed", "stopped", "succeeded"].includes(r.dispatch?.status)
      )
        throw Error("Unsettled worker");
      if (!["review", "blocked"].includes(owner) || !rest.length)
        throw Error("Supply review or blocked and evidence");
      github(
        "edit",
        String(j.issue),
        "--remove-label",
        "in-progress",
        "--add-label",
        owner,
      );
      if (owner === "blocked")
        github("comment", String(j.issue), "--body", rest.join(" "));
      state.transaction(() => {
        state.db
          .prepare("INSERT INTO history VALUES(?,?,?)")
          .run(
            Date.now(),
            j.issue,
            JSON.stringify({ job: j, evidence: [owner, ...rest] }),
          );
        state.db.prepare("DELETE FROM handoffs WHERE dispatch=?").run(arg);
        state.db.prepare("DELETE FROM jobs WHERE dispatch=?").run(arg);
      });
      break;
    }
    case "precheck": {
      const s = status();
      if (s.mode === "running" && s.jobs.some((j) => j.reassess)) print(s);
      break;
    }
    case "status":
      break;
    default:
      throw Error("Unknown command");
  }
  if (action !== "precheck" && action !== "recovery-check") print(status());
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  state.db.close();
}
