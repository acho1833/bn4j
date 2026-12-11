import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { astra, type Job, open, sol, validate } from "./state.ts";

const job: Job = {
  issue: 1,
  role: "dev",
  size: "XS",
  model: sol,
  effort: "medium",
  objective: "check",
  criteria: "green",
  scope: "fixture",
  context: "smoke",
  verify: "targeted",
};
it("allows only explicit pairs and recorded critical consultations", () => {
  for (const effort of ["medium", "low"]) validate({ ...job, effort });
  const consultation: Job = {
    ...job,
    role: "expert",
    model: astra,
    category: "data-integrity",
    reason: "Risk of irreversible loss",
  };
  validate(consultation);
  for (const model of ["gpt-6.2", "gpt-6.2-sol", "unknown", astra])
    expect(() => validate({ ...job, model })).toThrow();
  for (const effort of ["low", "high", "xhigh", "max", "ultra"])
    expect(() => validate({ ...consultation, effort })).toThrow();
  expect(() => validate({ ...job, effort: "high" })).toThrow();
  expect(() => validate({ ...consultation, reason: "" })).toThrow();
});
it("coordinates two clients and recovers interrupted work", () => {
  const dir = mkdtempSync(join(tmpdir(), "bn4j-")),
    file = join(dir, "test.db");
  const a = open(file),
    b = open(file);
  try {
    const launch = (issue: number) => b.reserve({ ...job, issue }, "pm");
    a.change("start", "pm");
    expect(() => b.change("start", "other")).toThrow();
    expect(() => b.reserve(job, "other")).toThrow();
    const tree = a.reserve(job, "pm");
    expect(() => launch(1)).toThrow();
    expect(() => a.checkpoint(1, "wrong", "hello")).toThrow();
    b.checkpoint(1, tree, "red test");
    a.change("pause");
    expect(() => launch(2)).toThrow();
    a.change("resume");
    launch(2);
    expect(() => launch(3)).toThrow();
    a.reserve({ ...job, issue: 3, role: "qa" }, "pm");
    expect(() =>
      a.reserve({ ...job, issue: 4, role: "expert" }, "pm"),
    ).toThrow();
    b.change("quota");
    expect(b.control().mode).toBe("quota");
    a.change("stop");
    expect(() => a.change("resume")).toThrow();
    expect(() => a.change("start", "pm")).toThrow();
    expect(() => launch(4)).toThrow();
    const c = open(file);
    try {
      expect(c.control().mode).toBe("stopped");
      expect(c.jobs()[0].checkpoint).toBe("red test");
    } finally {
      c.db.close();
    }
  } finally {
    a.db.close();
    b.db.close();
    rmSync(dir, { recursive: true });
  }
});

import { ready } from "./issues.ts";
import { launchArgs } from "./orca.ts";

it("accepts only matching ready issues and routes explicit Sol settings", () => {
  const issue = {
    number: 1,
    state: "OPEN",
    labels: [{ name: "ready" }],
    body: "## Acceptance criteria\ngreen\n## Context\nnotes",
  };
  ready(issue, job);
  for (const change of [
    { number: 2 },
    { state: "CLOSED" },
    { body: "no criteria" },
    { labels: [{ name: "blocked" }] },
  ])
    expect(() => ready({ ...issue, ...change }, job)).toThrow();
  const args = launchArgs(job, "tree");
  expect(args[args.indexOf("--model") + 1]).toBe(sol);
  expect(args[args.indexOf("--effort") + 1]).toBe("medium");
  expect(() =>
    launchArgs(
      {
        ...job,
        role: "expert",
        model: astra,
        category: "data-integrity",
        reason: "Critical risk of data loss",
      },
      "tree",
    ),
  ).toThrow();
});
