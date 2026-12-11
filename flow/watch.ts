import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { orca, usage } from "./orca.ts";
import { resources } from "./resources.ts";
import { type Job, type open, targets } from "./state.ts";

type State = ReturnType<typeof open>;
export function machine(s: State) {
  return JSON.parse(
    String(
      s.db.prepare("SELECT reading FROM machine WHERE id=1").get()?.reading ??
        "null",
    ),
  );
}
export async function measure(s: State) {
  const prev = machine(s);
  const r = await resources(prev?.held);
  s.db
    .prepare("INSERT OR REPLACE INTO machine VALUES(1,?)")
    .run(JSON.stringify(r));
  return { ...r, recovered: prev?.held && !r.held };
}
export function snapshot(s: State) {
  const row = s.db.prepare("SELECT * FROM watch").get();
  if (!row) throw Error("Missing usage state");
  return row;
}
export function arm(s: State) {
  const token = randomUUID();
  s.db.prepare("UPDATE watch SET token=?").run(token);
  const child = spawn(process.execPath, [process.argv[1], "watch", token], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}
export function applyReading(
  s: State,
  reading: ReturnType<typeof usage>,
  token: string,
  now = Date.now(),
) {
  return s.transaction(() => {
    const w = snapshot(s),
      c = s.control();
    if (!token || w.token !== token || !["running", "quota"].includes(c.mode))
      return "exit";
    const { reset, remaining, observed } = reading;
    if (
      c.mode === "quota" &&
      (now < Number(w.reset) || observed < Number(w.reset))
    )
      return "wait";
    s.db
      .prepare("UPDATE watch SET reset=?,remaining=?,observed=?,error=''")
      .run(reset, remaining, observed);
    if (reset && c.mode === "running") {
      s.db.exec("UPDATE control SET mode='quota'");
      return "hold";
    }
    if (!reset && c.mode === "quota") {
      s.db.exec("UPDATE control SET mode='running'");
      return "wake";
    }
    return "wait";
  });
}
export async function monitor(s: State, token: string, halt: () => void) {
  while (token && snapshot(s).token === token) {
    const reset = Number(snapshot(s).reset);
    if (reset > Date.now() && s.control().mode === "quota") {
      await sleep(Math.min(60000, reset - Date.now() + 1000));
      continue;
    }
    let sending = false;
    try {
      const load = await measure(s);
      const result = applyReading(s, usage(), token);
      if (result === "exit") return;
      if (result === "hold") halt();
      const stale = s
        .jobs()
        .filter(
          (j) =>
            Date.now() - Number(j.updated) >=
              targets[(JSON.parse(String(j.spec)) as Job).size][1] * 60000 &&
            !s.db
              .prepare("SELECT 1 FROM history WHERE event=?")
              .get(`late ${j.tree} ${j.updated}`),
        );

      if (
        (result === "wake" || load.recovered || stale.length > 0) &&
        !load.held &&
        snapshot(s).token === token &&
        s.control().mode === "running"
      ) {
        sending = true;
        for (const j of stale)
          s.db
            .prepare("INSERT INTO history VALUES(?,?,?)")
            .run(Date.now(), j.issue, `late ${j.tree} ${j.updated}`);
        orca(
          "orchestration",
          "send",
          "--to",
          `orca_session_id:${s.control().manager}`,
          "--subject",
          stale.length ? "BN4J progress review due" : "BN4J capacity restored",
          "--body",
          "Check pnpm bn4j status and reconcile interrupted dispatches before continuing the authorized batch.",
        );
      }
    } catch (e) {
      s.transaction(() => {
        if (snapshot(s).token !== token) return;
        s.db.prepare("UPDATE watch SET error=?").run(String(e));
        if (String(e).includes("Shutdown not proven") || sending) {
          s.db.exec(
            "UPDATE control SET mode='paused'; UPDATE watch SET token=''",
          );
          return;
        }
        if (s.control().mode === "running")
          s.db.exec("UPDATE control SET mode='quota'");
      });
    }
    await sleep(60000);
  }
}
