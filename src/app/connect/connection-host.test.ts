import { expect, it } from "vitest";
import { createConnection, parseEndpoint } from "./connection";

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
