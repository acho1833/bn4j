import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeGraph, emptyGraph } from "../model";
import { representativeQuery } from "../model/fixture";
import { resolveSelection } from "./selection";

const graph = Effect.runSync(decodeGraph(representativeQuery));

describe("inspector identity", () => {
  it("resolves shared IDs by kind and preserves merged exact properties", () => {
    const node = resolveSelection(graph, { kind: "node", id: "001" });
    const edge = resolveSelection(graph, { kind: "relationship", id: "001" });
    expect(node?.entity.properties).toEqual({
      active: true,
      count: "9007199254740993",
      name: "Ada",
    });
    expect(edge?.entity.properties).toEqual({});
    expect(
      resolveSelection(graph, { kind: "node", id: "1" })?.entity.properties,
    ).toEqual({ name: "Grace" });
    expect(resolveSelection(graph, { kind: "node", id: "01" })).toBeNull();
  });
  it("keeps parallel edges and self-loops distinct", () => {
    const edge = resolveSelection(graph, {
      kind: "relationship",
      id: "parallel",
    });
    expect(edge?.entity).toMatchObject({
      source: "001",
      target: "1",
      properties: { since: 2020 },
    });
    expect(
      resolveSelection(graph, { kind: "relationship", id: "loop" })?.entity,
    ).toMatchObject({ source: "001", target: "001", type: "SELF" });
  });
  it("handles cleared, stale and empty selections", () => {
    expect(resolveSelection(graph, null)).toBeNull();
    expect(
      resolveSelection(emptyGraph, { kind: "node", id: "001" }),
    ).toBeNull();
    expect(
      resolveSelection(graph, { kind: "relationship", id: "missing" }),
    ).toBeNull();
  });
});
