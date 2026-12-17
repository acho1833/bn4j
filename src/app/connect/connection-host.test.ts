import { expect, it } from "vitest";
import { createConnection, parseEndpoint } from "./connection";

it("enforces the DNS label length boundary before connecting (seed 7175152)", async () => {
  const outcomes = [];
  for (const length of [63, 64]) {
    const endpoint = `neo4j+s://${"a".repeat(length)}.example:7687`;
    let calls = 0;
    const controller = createConnection(async () => {
      calls++;
      return { status: "unavailable" };
    });
    const parsed = parseEndpoint(endpoint);
    await controller.submit(endpoint, "fixture-user", "fixture-secret");
    const state = controller.getState();
    outcomes.push({
      length,
      parserMatches: parsed === (length === 63 ? endpoint : null),
      calls,
      status: state.status,
      focus: state.focus,
      messageMatches:
        state.message ===
        (length === 63
          ? "Could not connect. Check the URL, TLS scheme and server availability, then enter your password again."
          : "Enter a Bolt or Neo4j URL with a host and optional port. Remove embedded credentials, paths and query text."),
      safe: ![endpoint, "fixture-user", "fixture-secret"].some((input) =>
        state.message.includes(input),
      ),
    });
  }
  expect(outcomes).toEqual([
    {
      length: 63,
      parserMatches: true,
      calls: 1,
      status: "failed",
      focus: "password",
      messageMatches: true,
      safe: true,
    },
    {
      length: 64,
      parserMatches: true,
      calls: 0,
      status: "invalid",
      focus: "endpoint",
      messageMatches: true,
      safe: true,
    },
  ]);
});

it("rejects malformed host labels before connecting", async () => {
  const outcomes = [];
  for (const endpoint of [
    "bolt://graph..example",
    "neo4j+s://graph.-example:7687",
    "bolt+ssc://graph-.example",
  ]) {
    let calls = 0;
    const controller = createConnection(async () => {
      calls++;
      return { status: "connected" };
    });
    const parsed = parseEndpoint(endpoint);
    await controller.submit(endpoint, "fixture-user", "fixture-secret");
    const state = controller.getState();
    outcomes.push({
      rejected: parsed === null,
      calls,
      status: state.status,
      focus: state.focus,
      safe: ![endpoint, "fixture-user", "fixture-secret"].some((input) =>
        state.message.includes(input),
      ),
    });
  }
  const invalid = {
    rejected: true,
    calls: 0,
    status: "invalid",
    focus: "endpoint",
    safe: true,
  };
  expect(outcomes).toEqual([invalid, invalid, invalid]);
});

it("retains interior hyphens, explicit ports, TLS and IPv6", () => {
  for (const endpoint of [
    "neo4j+s://my-graph.example:7687",
    "bolt+ssc://[::1]:7687",
    "bolt://localhost:80",
  ]) {
    expect(parseEndpoint(endpoint)).toBe(endpoint);
  }
});
