import { expect, it } from "vitest";
import { validateState } from "../../server/workspaces/state";
import { sampleState } from "./client";
import { decodeState } from "./model";

const base = sampleState({
  nodes: [
    { id: "a", labels: [], properties: {} },
    { id: "b", labels: [], properties: {} },
  ],
  relationships: [
    { id: "r", source: "a", target: "b", type: "KNOWS", properties: {} },
  ],
});
it("keeps old v1 state and legacy filters intact with server/client parity", () => {
  for (const state of [
    base,
    { ...base, filters: { ...base.filters, hiddenNodeIds: ["a"] } },
    { ...base, exploreProjection: {} },
    {
      ...base,
      exploreProjection: {
        sourceId: "a",
        direction: "incoming",
        relationshipType: "KNOWS",
      },
      selection: { kind: "node", id: "b" },
    },
  ]) {
    expect(decodeState(state)).toEqual(state);
    expect(validateState(state)).toEqual(state);
  }
});
it.each([
  { exploreProjection: { sourceId: "missing" } },
  { exploreProjection: { sourceId: "x".repeat(1025) } },
  { exploreProjection: { relationshipType: "x".repeat(257) } },
  { exploreProjection: { relationshipType: "missing" } },
  { exploreProjection: { direction: "sideways" } },
  { exploreProjection: { secret: "unsupported" } },
  { exploreProjection: null },
  { sourceMode: "user-snapshot", exploreProjection: {} },
  { sourceMode: "empty", snapshot: null, exploreProjection: {} },
  {
    filters: { ...base.filters, nodeLabels: ["Person"] },
    exploreProjection: {},
  },
  {
    lastSuccessfulRead: { operation: "graphPage", limit: 25 },
    exploreProjection: {},
  },
  { selection: { kind: "node", id: "missing" }, exploreProjection: {} },
])("rejects unsupported projection on both boundaries: %j", (change) => {
  for (const decode of [decodeState, validateState])
    expect(() => decode({ ...base, ...change })).toThrow();
});
