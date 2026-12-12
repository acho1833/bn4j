import { expect, it } from "vitest";
import { validateState } from "../../server/workspaces/state";
import { sampleState } from "./client";
import { decodeState } from "./model";

const base = sampleState({ nodes: [], relationships: [] });
it("round-trips optional device save time with server/client parity", () => {
  for (const decode of [decodeState, validateState]) {
    expect(decode(base)).not.toHaveProperty("savedAt");
    for (const savedAt of [0, 1_800_000_000_000, 8_640_000_000_000_000])
      expect(decode({ ...base, savedAt })).toEqual({ ...base, savedAt });
  }
});
it.each([-1, 0.5, 8_640_000_000_000_001, Infinity, NaN, "today", null, {}])(
  "rejects invalid device save time %j on both boundaries",
  (savedAt) => {
    for (const decode of [decodeState, validateState])
      expect(() => decode({ ...base, savedAt })).toThrow();
  },
);
