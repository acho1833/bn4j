import { writeFile } from "node:fs/promises";
import { Effect } from "effect";
import { generateWorkload } from "./generate.ts";

// Keep stdout machine-readable; diagnostics and generation-only metrics use stderr.
const [size, seed, output, ...extra] = process.argv.slice(2);
if (!size || !seed || extra.length > 0) {
  console.error(
    "Usage: node benchmarks/fixtures/cli.ts <node-count> <uint32-seed> [output.json]",
  );
  process.exitCode = 1;
} else {
  const memoryBefore = process.memoryUsage();
  const started = performance.now();
  const program = generateWorkload({
    nodeCount: Number(size),
    seed: Number(seed),
  }).pipe(
    Effect.flatMap((workload) => {
      const generationMs = performance.now() - started;
      const memoryAfter = process.memoryUsage();
      console.error(
        JSON.stringify({
          ...workload.metadata,
          generationMs,
          heapUsedBeforeBytes: memoryBefore.heapUsed,
          heapUsedAfterBytes: memoryAfter.heapUsed,
          heapUsedDeltaBytes: memoryAfter.heapUsed - memoryBefore.heapUsed,
          rssBeforeBytes: memoryBefore.rss,
          rssAfterBytes: memoryAfter.rss,
        }),
      );
      const json = JSON.stringify(workload);
      return output
        ? Effect.tryPromise({
            try: () => writeFile(output, json, { flag: "wx" }),
            catch: (cause) =>
              new Error("Could not create fixture output", { cause }),
          })
        : Effect.sync(() => {
            process.stdout.write(`${json}\n`);
          });
    }),
  );
  await Effect.runPromise(program).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
