import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { cpus, platform, release, totalmem } from "node:os";
import { chromium } from "@playwright/test";
import { Effect } from "effect";
import { resources } from "../../flow/resources.ts";
import { generateWorkload } from "../fixtures/generate.ts";
import type { run } from "./browser.ts";
import { HEIGHT, WIDTH } from "./scene.ts";

class BenchmarkError extends Error {
  readonly _tag = "BenchmarkError";
}
const modules = new Map([
  ["/browser.ts", new URL("./browser.ts", import.meta.url)],
  ["/scene.ts", new URL("./scene.ts", import.meta.url)],
  [
    "/src/graph/geometry/index.ts",
    new URL("../../src/graph/geometry/index.ts", import.meta.url),
  ],
]);
type BrowserRun = Awaited<ReturnType<typeof run>>;
declare global {
  interface Window {
    benchmark: { run: typeof run };
  }
}
async function compare() {
  const initialPressure = await resources();
  if (initialPressure.held)
    throw new BenchmarkError(
      `Resource hold: ${JSON.stringify(initialPressure)}`,
    );
  const graph = Effect.runSync(generateWorkload({ nodeCount: 100, seed: 42 }));
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>BN4J renderer comparison</title></head><body style="margin:0"><script type="module">import * as benchmark from "/browser.ts";window.benchmark=benchmark;</script></body></html>',
      );
      return;
    }
    const source = modules.get(url.pathname);
    if (!source) {
      response.statusCode = 404;
      response.end();
      return;
    }
    readFile(source, "utf8")
      .then((text) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(stripTypeScriptTypes(text));
      })
      .catch(() => {
        response.statusCode = 500;
        response.end("Module read failed");
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new BenchmarkError("No server port");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const cdp = await browser.newBrowserCDPSession();
    const gpu = await cdp.send("SystemInfo.getInfo");
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.waitForFunction(() => Boolean(window.benchmark));
    const runs: Omit<BrowserRun, "pixels">[] = [],
      loads = [initialPressure];
    let reference: number[] | undefined;
    const equivalence: {
      run: number;
      meanAbsoluteChannelDifference: number;
      fractionPixelsOver32: number;
    }[] = [];
    for (let repeat = 0; repeat < 3; repeat++) {
      for (const kind of (repeat % 2 === 0
        ? ["canvas", "webgl2"]
        : ["webgl2", "canvas"]) as ("canvas" | "webgl2")[]) {
        const load = await resources();
        loads.push(load);
        if (load.held)
          throw new BenchmarkError(
            `Resource hold before ${kind}: ${JSON.stringify(load)}`,
          );
        const result = await page.evaluate(
          async ({ graph, kind }) => window.benchmark.run(graph, kind),
          { graph: graph.graph, kind },
        );
        const { pixels, ...metrics } = result;
        runs.push(metrics);
        if (!reference) reference = pixels;
        let sum = 0,
          over = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          let max = 0;
          for (let c = 0; c < 3; c++) {
            const delta = Math.abs(pixels[i + c] - reference[i + c]);
            sum += delta;
            max = Math.max(max, delta);
          }
          if (max > 32) over++;
        }
        equivalence.push({
          run: runs.length,
          meanAbsoluteChannelDifference: sum / (WIDTH * HEIGHT * 3),
          fractionPixelsOver32: over / (WIDTH * HEIGHT),
        });
        await page.screenshot({
          path: `benchmarks/render/local-${kind}-${repeat}.png`,
        });
      }
    }
    // Reject gross raster divergence; antialiasing at shared triangle edges can differ.
    if (equivalence.some((e) => e.fractionPixelsOver32 > 0.03))
      throw new BenchmarkError("Equivalent-output raster check failed");
    const report = {
      version: 1,
      at: new Date().toISOString(),
      hardware: {
        os: `${platform()} ${release()}`,
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        memoryBytes: totalmem(),
        gpu,
      },
      browser: {
        version: browser.version(),
        channel: "chrome",
        headless: true,
      },
      viewport: { width: WIDTH, height: HEIGHT, dpr: 1 },
      workload: graph.metadata,
      detail:
        "16-triangle nodes, directed 1px edges, 16-segment loops, parallel offsets, no labels or culling",
      protocol: {
        repeats: 3,
        warmupFrames: 30,
        measuredFrames: 120,
        selectionSamples: 20,
        order: "AB BA AB",
        firstUseful:
          "before context creation through second RAF after first draw; excludes module/workload download",
        selection:
          "CPU node hit-test + full scene recolor submission through next RAF; synthetic direct call, not input dispatch or photon latency",
        frame:
          "RAF intervals including common CPU geometry and backend submission; no GPU finish",
        unavailable: [
          "physical display presentation latency",
          "GPU execution time",
          "Canvas acceleration attribution",
          "cold browser startup time",
          "peak GPU memory",
        ],
      },
      loads,
      equivalence,
      runs,
    };
    await writeFile(
      "benchmarks/render/local-results.json",
      JSON.stringify(report, null, 2),
    );
    console.log(
      JSON.stringify(
        {
          ...report,
          hardware: { ...report.hardware, gpu: gpu.gpu },
          runs: runs.map(
            ({ frameMs, submissionMs, selectionMs, ...summary }) => ({
              ...summary,
              samples: {
                frame: frameMs.length,
                submission: submissionMs.length,
                selection: selectionMs.length,
              },
            }),
          ),
        },
        null,
        2,
      ),
    );
  } finally {
    await browser?.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
await Effect.runPromise(
  Effect.tryPromise({
    try: compare,
    catch: (error) =>
      error instanceof BenchmarkError
        ? error
        : new BenchmarkError(String(error)),
  }),
);
