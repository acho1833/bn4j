import { Effect } from "effect";
import { generateFinanceWorkload } from "./generate.ts";

const [seed, mode, ...extra] = process.argv.slice(2);
if (
  !seed ||
  !/^\d+$/.test(seed) ||
  (mode !== undefined && mode !== "--json") ||
  extra.length
) {
  console.error(
    "Usage: node benchmarks/fixtures/finance/cli.ts <uint32-seed> [--json]",
  );
  process.exitCode = 1;
} else {
  const before = process.memoryUsage();
  const started = performance.now();
  const result = Effect.runSyncExit(
    generateFinanceWorkload({ seed: Number(seed) }),
  );
  if (result._tag === "Failure") {
    console.error("Invalid seed: expected an unsigned 32-bit integer.");
    process.exitCode = 1;
  } else {
    const generationMs = performance.now() - started;
    const after = process.memoryUsage();
    console.error(
      JSON.stringify({
        generationMs,
        heapUsedBeforeBytes: before.heapUsed,
        heapUsedAfterBytes: after.heapUsed,
        heapUsedDeltaBytes: after.heapUsed - before.heapUsed,
        rssBeforeBytes: before.rss,
        rssAfterBytes: after.rss,
      }),
    );
    console.log(
      JSON.stringify(mode === "--json" ? result.value : result.value.metadata),
    );
  }
}
