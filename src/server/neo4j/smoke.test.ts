import process from "node:process";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { createReader, DISPOSABLE_ENDPOINT } from "./index";

it.skipIf(!process.env.BN4J_NEO4J_ENV_FILE)(
  "reads isolated Community without writing",
  async () => {
    const file = process.env.BN4J_NEO4J_ENV_FILE;
    if (!file) throw new Error("Missing local environment file");
    process.loadEnvFile(file);
    const read = createReader({
      NEO4J_URI: DISPOSABLE_ENDPOINT,
      NEO4J_USERNAME: "neo4j",
      NEO4J_PASSWORD: process.env.NEO4J_PASSWORD,
    });
    const page = await Effect.runPromise(
      read({ operation: "graphPage", limit: 1 }),
    );
    expect(page.recordCount).toBeLessThanOrEqual(1);
    expect(typeof page.hasMore).toBe("boolean");
    expect(page.graph.nodes.length).toBeLessThanOrEqual(2);
    expect(page.graph.relationships.length).toBeLessThanOrEqual(1);
  },
);
