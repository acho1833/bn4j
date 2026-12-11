import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["benchmarks/fixtures/cli.ts", ...args], {
    encoding: "utf8",
    timeout: 10000,
  });

it("emits repeatable JSON on stdout and separate generation metrics on stderr", () => {
  const result = cli("100", "42");
  expect(result.status).toBe(0);
  const workload = JSON.parse(result.stdout);
  const metrics = JSON.parse(result.stderr);
  expect(workload.graph.nodes).toHaveLength(100);
  expect(metrics.nodeCount).toBe(100);
  expect(metrics.generationMs).toBeGreaterThan(0);
  expect(metrics.heapUsedAfterBytes).toBeGreaterThan(0);
  expect(metrics.rssAfterBytes).toBeGreaterThan(0);
  expect(cli("100", "42").stdout).toBe(result.stdout);
});

it("rejects invalid input without emitting a dataset", () => {
  for (const args of [[], ["101", "42"], ["100", "-1"], ["100", "NaN"]]) {
    const result = cli(...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }
});

it("creates output on demand and refuses to overwrite existing data", () => {
  const directory = mkdtempSync(join(tmpdir(), "bn4j-fixture-"));
  const output = join(directory, "fixture.json");
  try {
    const created = cli("100", "0", output);
    expect(created.status).toBe(0);
    expect(created.stdout).toBe("");
    expect(JSON.parse(readFileSync(output, "utf8")).metadata.seed).toBe(0);
    writeFileSync(output, "preserve existing content");
    expect(cli("100", "42", output).status).toBe(1);
    expect(readFileSync(output, "utf8")).toBe("preserve existing content");
  } finally {
    rmSync(directory, { recursive: true });
  }
});
