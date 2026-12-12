import { DatabaseSync } from "node:sqlite";
export const sol = "gpt-6.1-sol",
  astra = "gpt-6.3-astra";
export const targets = { XS: [3, 5], S: [5, 10], M: [15, 25], L: [30, 45] };
export type Job = {
  issue: number;
  role: "dev" | "qa" | "expert";
  size: keyof typeof targets;
  objective: string;
  criteria: string;
  scope: string;
  context: string;
  verify: string;
  model: string;
  effort: string;
  reason?: string;
  category?: string;
};
export function validate(job: Job) {
  const { issue, role, size, model, effort, reason, category } = job;
  if (
    !Number.isSafeInteger(issue) ||
    issue < 1 ||
    !["dev", "qa", "expert"].includes(role) ||
    !Object.hasOwn(targets, size) ||
    [job.objective, job.criteria, job.scope, job.context, job.verify].some(
      (v) => typeof v !== "string" || !v.trim(),
    )
  )
    throw Error("Incomplete assignment");
  if (model === sol && ["medium", "low"].includes(effort)) return;
  if (
    model === astra &&
    effort === "medium" &&
    role === "expert" &&
    [
      "critical-architecture",
      "exceptional-difficulty",
      "data-integrity",
      "critical-security",
    ].includes(category ?? "") &&
    typeof reason === "string" &&
    reason.trim().length >= 12
  )
    return;
  throw Error("Model policy denied");
}
export function open(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS control(mode TEXT, manager TEXT);
 INSERT INTO control SELECT 'stopped','' WHERE NOT EXISTS(SELECT 1 FROM control);
 CREATE TABLE IF NOT EXISTS machine(id INTEGER PRIMARY KEY,reading TEXT);
 CREATE TABLE IF NOT EXISTS watch(id INTEGER PRIMARY KEY,token TEXT,reset INTEGER,remaining REAL,observed INTEGER,error TEXT);
 INSERT OR IGNORE INTO watch VALUES(1,'',0,NULL,0,'');
 CREATE TABLE IF NOT EXISTS jobs(issue INTEGER PRIMARY KEY, role TEXT, model TEXT, effort TEXT, tree TEXT UNIQUE, spec TEXT, started INTEGER, updated INTEGER, checkpoint TEXT, dispatch TEXT UNIQUE);
 CREATE TABLE IF NOT EXISTS handoffs(dispatch TEXT PRIMARY KEY, released INTEGER, evidence TEXT);
 CREATE TABLE IF NOT EXISTS history(at INTEGER, issue INTEGER, event TEXT);`);
  function control() {
    return db.prepare("SELECT * FROM control").get() as {
      mode: string;
      manager: string;
    };
  }
  function jobs() {
    return db
      .prepare(
        "SELECT * FROM jobs WHERE dispatch IS NULL OR dispatch NOT IN (SELECT dispatch FROM handoffs)",
      )
      .all();
  }
  function pending() {
    return db
      .prepare(
        "SELECT jobs.*,handoffs.released,handoffs.evidence FROM jobs JOIN handoffs USING(dispatch)",
      )
      .all();
  }
  function transaction<T>(body: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = body();
      db.exec("COMMIT");
      return value;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function change(action: string, manager = "") {
    transaction(() => {
      const { mode } = control();
      let next: string;
      if (action === "stop") next = "stopped";
      else if (action === "pause" && ["quota", "running"].includes(mode))
        next = "paused";
      else if (action === "quota" && mode === "running") next = "quota";
      else if (action === "resume" && ["paused", "quota"].includes(mode))
        next = "running";
      else if (action === "start" && mode === "stopped" && !jobs().length)
        next = "running";
      else throw Error("Invalid transition or unresolved jobs");
      if (["stop", "pause"].includes(action))
        db.exec("UPDATE watch SET token=''");
      db.prepare("UPDATE control SET mode=?,manager=?").run(
        next,
        action === "start" ? manager : control().manager,
      );
    });
  }
  function reserve(job: Job, manager: string) {
    validate(job);
    return transaction(() => {
      const c = control(),
        active = jobs();
      if (!manager || c.manager !== manager || c.mode !== "running")
        throw Error("Dispatch locked");
      if (
        active.length >= 3 ||
        [...active, ...pending()].some((j) => j.issue === job.issue) ||
        active.filter((j) => j.role === job.role).length >=
          (job.role === "dev" ? 2 : 1) ||
        (job.model === astra && active.some((j) => j.model === astra))
      )
        throw Error("Duplicate or capacity");
      const now = Date.now(),
        tree = `bn4j-${job.issue}-${now}`;
      db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,NULL)").run(
        job.issue,
        job.role,
        job.model,
        job.effort,
        tree,
        JSON.stringify(job),
        now,
        now,
        "launch uncertain until receipt",
      );
      db.prepare("INSERT INTO history VALUES(?,?,?)").run(
        now,
        job.issue,
        JSON.stringify({ tree, ...job }),
      );
      return tree;
    });
  }
  function checkpoint(issue: number, tree: string, note: string) {
    if (
      !note.trim() ||
      !db
        .prepare(
          "UPDATE jobs SET checkpoint=?,updated=? WHERE issue=? AND tree=? AND (dispatch IS NULL OR dispatch NOT IN (SELECT dispatch FROM handoffs))",
        )
        .run(note, Date.now(), issue, tree).changes
    )
      throw Error("Wrong owner or empty note");
  }
  return {
    db,
    control,
    jobs,
    pending,
    change,
    reserve,
    transaction,
    checkpoint,
  };
}
