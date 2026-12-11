import { execFileSync } from "node:child_process";
import type { Job } from "./state.ts";
export function github(...args: string[]) {
  return execFileSync(
    "C:/Program Files/Git/bin/bash.exe",
    ["flow/github.sh", "issue", ...args],
    { encoding: "utf8", timeout: 90000 },
  ).trim();
}
export function ready(
  i: {
    state: string;
    number: number;
    body: string;
    labels: { name: string }[];
  },
  j: Job,
) {
  const labels = i.labels.map((l) => l.name);
  const acceptance = i.body
    ?.split(/^## Acceptance criteria\s*$/im)[1]
    ?.split(/^## /m)[0];
  if (
    i.number !== j.issue ||
    i.state !== "OPEN" ||
    !labels.includes("ready") ||
    labels.some((l) => ["in-progress", "blocked", "review"].includes(l)) ||
    acceptance?.trim() !== j.criteria.trim() ||
    !/[a-z0-9]/i.test(j.criteria)
  )
    throw Error("Need open ready issue with matching acceptance criteria");
}
export function claim(j: Job, tree: string) {
  const n = String(j.issue);
  ready(JSON.parse(github("view", n, "--json", "state,number,body,labels")), j);
  github("edit", n, "--remove-label", "ready", "--add-label", "in-progress");
  github(
    "comment",
    n,
    "--body",
    `Owner: ${j.role} in ${tree}. Target size: ${j.size}.`,
  );
}
